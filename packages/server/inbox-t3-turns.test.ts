/**
 * A T3 Code thread's turn, read from T3's own state (inbox-t3-turns.ts), as the Agents list and a launch in T3 Code show
 * it. A fake T3 home in a temp folder (its runs table as T3 0.1.x has it, a runtime file naming this process); no T3,
 * no `t3` command and no Inbox server run.
 */
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import type { InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { inboxAgentsGroup, type InboxAgentsEvidence } from "./inbox-agents-list";
import type { LaunchHostContext } from "./inbox-launch-host";
import { createT3LaunchHost } from "./inbox-launch-t3";
import { createInboxLiveSessions } from "./inbox-sessions";
import { createT3CodexThreads, createT3Turns, t3SessionBusyOf, t3TurnsOf } from "./inbox-t3-turns";

const RUNNING = "thread:project:aa:01";
const IDLE = "thread:project:aa:02";
const ASKING = "thread:project:aa:03";
const FAILED = "thread:project:aa:04";
const QUEUED = "thread:project:aa:05";
const UNKNOWN = "thread:project:aa:06";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A T3 home whose runs table holds `runs` (thread, ordinal, status), its server running (this process) unless `down`. */
function t3Home(runs: [string, number, string][], options: { down?: boolean; schema?: "other" | "no_requests"; pending?: string[] } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-turns-")));
  roots.push(home);
  mkdirSync(join(home, "userdata"), { recursive: true });
  if (!options.down) writeFileSync(join(home, "userdata", "server-runtime.json"), JSON.stringify({ version: 1, pid: process.pid, startedAt: "2026-12-01T00:00:00.000Z" }));
  const path = join(home, "userdata", "statev2.sqlite");
  const db = new Database(path);
  db.run(
    options.schema === "other"
      ? "CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread TEXT, state TEXT)"
      : "CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, provider TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, payload_json TEXT NOT NULL)",
  );
  const insert = (thread: string, ordinal: number, status: string) =>
    db.run("INSERT INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) VALUES (?, ?, ?, 'claudeAgent', ?, '2026-12-01T00:00:00Z', '{}')", [`${thread}#${ordinal}`, thread, ordinal, status]);
  if (options.schema !== "other") for (const [thread, ordinal, status] of runs) insert(thread, ordinal, status);
  if (options.schema === undefined) {
    db.run("CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, node_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL)");
    // One answered long ago on every thread: only a pending one counts.
    for (const [thread] of runs) db.run("INSERT OR IGNORE INTO orchestration_v2_projection_runtime_requests VALUES (?, ?, 'n', 'approval', 'resolved', '2026-12-01T00:00:00Z', '{}')", [`${thread}#old`, thread]);
    for (const thread of options.pending ?? []) db.run("INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?, ?, 'n', 'user-input', 'pending', '2026-12-01T00:00:00Z', '{}')", [`${thread}#ask`, thread]);
  }
  db.close();
  return { home, path, set: (thread: string, ordinal: number, status: string) => {
    const open = new Database(path);
    open.run("INSERT OR REPLACE INTO orchestration_v2_projection_runs (run_id, thread_id, ordinal, provider, status, requested_at, payload_json) VALUES (?, ?, ?, 'claudeAgent', ?, '2026-12-01T00:00:00Z', '{}')", [`${thread}#${ordinal}`, thread, ordinal, status]);
    open.close();
  } };
}

const WORLD: [string, number, string][] = [
  [RUNNING, 1, "completed"],
  [RUNNING, 2, "running"],
  [IDLE, 1, "completed"],
  [ASKING, 1, "waiting"],
  [FAILED, 1, "failed"],
  [QUEUED, 1, "completed"],
  [QUEUED, 2, "queued"],
];

describe("T3's runs say whether a thread works", () => {
  test("running, idle, waiting on the person, a failed run, a queued run alone and an unknown thread", () => {
    const { path } = t3Home(WORLD);
    const turns = t3TurnsOf(path, [RUNNING, IDLE, ASKING, FAILED, QUEUED, UNKNOWN])!;
    expect(turns.get(RUNNING)).toBe(true);
    expect(turns.get(IDLE)).toBe(false);
    // Waiting on the person in T3: not working, and never called idle.
    expect(turns.get(ASKING)).toBeNull();
    expect(turns.get(FAILED)).toBe(false);
    expect(turns.get(QUEUED)).toBeNull();
    expect(turns.has(UNKNOWN)).toBe(false);
  });

  test("a database it cannot read, or of another shape, says nothing", () => {
    expect(t3TurnsOf(join(tmpdir(), "plannotator-no-such-t3", "statev2.sqlite"), [RUNNING])).toBeNull();
    expect(t3TurnsOf(t3Home([], { schema: "other" }).path, [RUNNING])).toBeNull();
    // No requests table: a question could hide behind a running run, so nothing is said.
    expect(t3TurnsOf(t3Home(WORLD, { schema: "no_requests" }).path, [RUNNING])).toBeNull();
  });

  test("a question or approval waiting on the person while the run still says running: never working", () => {
    const { path } = t3Home(WORLD, { pending: [RUNNING] });
    const turns = t3TurnsOf(path, [RUNNING, IDLE])!;
    expect(turns.get(RUNNING)).toBeNull();
    expect(turns.get(IDLE)).toBe(false);
  });
});

describe("the reader", () => {
  test("one read serves every thread asked about; the files unchanged, none at all; a change is read", () => {
    const world = t3Home(WORLD);
    const clock = { t: 1_000_000 };
    const reads: string[][] = [];
    const turns = createT3Turns({ home: () => world.home, now: () => clock.t, read: (db, threads) => (reads.push([...threads]), t3TurnsOf(db, threads)) });
    expect(turns.busyOf(RUNNING)).toBe(true);
    expect(turns.busyOf(IDLE)).toBe(false);
    clock.t += 5_000;
    expect(turns.busyOf(RUNNING)).toBe(true);
    expect(turns.busyOf(IDLE)).toBe(false);
    // Both threads in one read now, and nothing read again while T3 wrote nothing.
    expect(reads.at(-1)!.sort()).toEqual([IDLE, RUNNING].sort());
    const count = reads.length;
    clock.t += 5_000;
    expect(turns.busyOf(IDLE)).toBe(false);
    expect(reads.length).toBe(count);
    world.set(IDLE, 2, "running");
    clock.t += 5_000;
    expect(turns.busyOf(IDLE)).toBe(true);
    expect(reads.length).toBe(count + 1);
  });

  test("T3 not running here, or a read that fails: null, as without the reader", () => {
    const down = t3Home(WORLD, { down: true });
    let reads = 0;
    expect(createT3Turns({ home: () => down.home, read: () => (reads++, new Map([[RUNNING, true]])) }).busyOf(RUNNING)).toBeNull();
    expect(reads).toBe(0);
    expect(createT3Turns({ home: () => null }).busyOf(RUNNING)).toBeNull();
    const up = t3Home(WORLD);
    const clock = { t: 0 };
    let fail = true;
    const turns = createT3Turns({ home: () => up.home, now: () => clock.t, read: (db, threads) => (fail ? null : t3TurnsOf(db, threads)) });
    expect(turns.busyOf(RUNNING)).toBeNull();
    fail = false;
    clock.t += 5_000;
    // Tried again though the files did not change.
    expect(turns.busyOf(RUNNING)).toBe(true);
  });
});

describe("where the Inbox shows it", () => {
  function liveWith(busy: { value: boolean | null }) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-turns-live-")));
    roots.push(root);
    const asked: string[] = [];
    const live = createInboxLiveSessions({
      store: InboxStore.open(join(root, "data")),
      serverSession: "srv",
      resolveRoot: async (path) => path,
      wakeOnlyStatus: (session) => (session === RUNNING ? "alive" : null),
      wakeOnlyBusy: (session, host) => (asked.push(`${host}:${session}`), busy.value),
    });
    return { live, asked };
  }
  const evidenceOf = (live: ReturnType<typeof liveWith>["live"]): InboxAgentsEvidence => ({
    sessions: live.agentSessions(0),
    launches: [],
    waits: [],
    archived: new Set(),
    projectOf: () => ({ id: "prj_ledger", name: "ledger" }),
    projectById: (id) => ({ id, name: "ledger" }),
    lastHeardOf: () => null,
    continuedBy: () => null,
    continuesOf: () => [],
    labels: true,
  });

  test("a T3 thread the Inbox wakes shows working, then not; the Agents signature moves once per change", async () => {
    const busy = { value: null as boolean | null };
    const { live } = liveWith(busy);
    await live.seenWakeOnly(RUNNING, "t3", "/work/ledger");
    const agentOf = () => inboxAgentsGroup(evidenceOf(live)).agents.find((a) => a.session === RUNNING)!;
    expect(agentOf()).toMatchObject({ state: "idle", turns_unknown: true });
    const seen = [live.agentsSignature(0)];
    const moved = () => {
      const next = live.agentsSignature(0);
      const changed = next !== seen.at(-1);
      seen.push(next);
      return changed;
    };
    busy.value = true;
    expect(moved()).toBe(true);
    expect(moved()).toBe(false);
    expect(agentOf()).toMatchObject({ state: "working", status_mark: { state: "working" } });
    expect(agentOf().turns_unknown).toBeUndefined();
    busy.value = false;
    expect(moved()).toBe(true);
    expect(moved()).toBe(false);
    expect(agentOf().state).toBe("idle");
    expect(agentOf().turns_unknown).toBeUndefined();
    expect(live.runStateOf(RUNNING)?.busy).toBe(false);
  });

  test("its Claude's mod polling as the thread wins: T3's state is not asked", async () => {
    const busy = { value: true as boolean | null };
    const { live, asked } = liveWith(busy);
    (await live.pollStarted(RUNNING, "t3", { project_path: "/work/ledger", busy: false }))();
    expect(live.agentSessions(0).find((s) => s.session === RUNNING)?.busy).toBe(false);
    expect(live.runStateOf(RUNNING)?.busy).toBe(false);
    expect(asked).toEqual([]);
  });

  test("a launch in T3 Code shows working from its T3 thread, whatever agent runs there; the mod's word wins", () => {
    const said = { busy: null as boolean | null };
    const threads: string[] = [];
    const host = createT3LaunchHost({
      platform: "darwin",
      bridge: { runStateOf: (session: string) => (session === "codex-session" ? null : { busy: said.busy, busySince: null, polls: 3 }) },
      t3BusyOf: (thread: string) => (threads.push(thread), thread === RUNNING ? true : null),
    } as unknown as LaunchHostContext);
    const launch = { session_ref: RUNNING } as InboxLaunchRecord;
    expect(host.live("codex-session", launch)).toMatchObject({ busy: true });
    expect(host.live(RUNNING)).toMatchObject({ busy: true, polls: 3 });
    expect(host.live("codex-session", { session_ref: IDLE } as InboxLaunchRecord)).toMatchObject({ busy: null });
    said.busy = false;
    threads.length = 0;
    expect(host.live(RUNNING, launch)).toMatchObject({ busy: false });
    expect(threads).toEqual([]);
  });
});

describe("a Codex thread the person started in T3 Code", () => {
  const CODEX = "019a7c00-0000-7000-8000-0000000000a1";
  const PLAIN = "019a7c00-0000-7000-8000-0000000000b2";

  test("working while its T3 thread has a run at work; otherwise null, never idle; a Codex thread T3 does not run is never looked up", async () => {
    const world = t3Home(WORLD);
    const clock = { t: 1_000_000 };
    const turns = createT3Turns({ home: () => world.home, now: () => clock.t });
    const map: Record<string, string> = { [CODEX]: RUNNING };
    const lookups: string[] = [];
    const codex = createT3CodexThreads({
      ownedByT3: async (thread) => thread === CODEX,
      threadOf: async (thread) => (lookups.push(thread), map[thread] ?? null),
      now: () => clock.t,
    });
    // The first look starts the lookup in the background and says nothing yet.
    expect(t3SessionBusyOf(CODEX, "codex", turns, codex)).toBeNull();
    expect(t3SessionBusyOf(PLAIN, "codex", turns, codex)).toBeNull();
    await Bun.sleep(0);
    expect(t3SessionBusyOf(CODEX, "codex", turns, codex)).toBe(true);
    expect(lookups).toEqual([CODEX]);
    // Its T3 thread's newest run is over: not called idle (it may run in a terminal now).
    const idle = createT3CodexThreads({ ownedByT3: async () => true, threadOf: async () => IDLE });
    idle.threadOf(CODEX);
    await Bun.sleep(0);
    expect(t3SessionBusyOf(CODEX, "codex", turns, idle)).toBeNull();
    // A T3 thread's own session still reads both ways; any other host nothing.
    expect(t3SessionBusyOf(IDLE, "t3", turns, codex)).toBe(false);
    expect(t3SessionBusyOf(RUNNING, "pi", turns, codex)).toBeNull();
  });
});
