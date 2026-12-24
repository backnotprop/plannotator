/**
 * Issue #6150 repro + regression tests:
 * Finished and open T3 Code agents in the Inbox sidebar's Agents section.
 * Claude started in T3, Codex started in T3, and Claude/Codex started from the Inbox in T3
 * leave the sidebar once their T3 thread is settled (even before 7 days or Inbox archiving)
 * and stay listed while their T3 thread is open (even after T3 releases an idle process),
 * while replies still reach them.
 */
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_CODEX_HOST, INBOX_T3_HOST, type InboxAgent, type InboxAgentsGroup, type InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { inboxAgentsEndedSince, inboxAgentsGroup, type InboxAgentLaunch, type InboxAgentsEvidence } from "./inbox-agents-list";
import { codexReachable, t3Reachable } from "./inbox-codex-reachable";
import { createInboxLaunch } from "./inbox-launch";
import { INBOX_SESSION_LIVE_MS } from "@plannotator/shared/inbox/connection";
import { createInboxLiveSessions } from "./inbox-sessions";
import { createT3CodexThreads, createT3ThreadStates, createT3Turns, t3AgentListed, t3SessionBusyOf, t3ThreadStatesOf, t3WarmSessions } from "./inbox-t3-turns";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const DAY = 24 * 60 * 60_000;
const CLAUDE_OPEN = "thread:project:aa:open";
const CLAUDE_SETTLED = "thread:project:aa:settled";
const CLAUDE_GRACE = "thread:project:aa:grace";
const CLAUDE_AGED = "thread:project:aa:aged";
const CLAUDE_LAUNCH_SETTLED = "thread:project:aa:launch-settled";
const CLAUDE_LAUNCH_OPEN = "thread:project:aa:launch-open";
const CODEX_LAUNCH_T3_SETTLED = "thread:project:aa:launch-codex-settled";
const CODEX_OPEN = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a01";
const CODEX_SETTLED = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a02";
const CODEX_PLAIN = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a03";
const CODEX_T3_OPEN = "thread:project:aa:codex-open";
const CODEX_T3_SETTLED = "thread:project:aa:codex-settled";
const ARCHIVED_T3 = "thread:project:aa:archived";
const DELETED_T3 = "thread:project:aa:deleted";
const AUTO_SETTLED_T3 = "thread:project:aa:auto-settled";
const PAYLOAD_ARCHIVED_T3 = "thread:project:aa:payload-archived";
const BAD_JSON_T3 = "thread:project:aa:bad-json";

const roots: string[] = [];
const servers: InboxServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Windows may briefly hold a SQLite or server handle during teardown.
    }
  }
});

interface ThreadRow {
  id: string;
  archivedAt?: string | null;
  deletedAt?: string | null;
  settledOverride?: "settled" | "active" | null;
  settledAt?: string | null;
  payloadArchivedAt?: string | null;
  rawPayload?: string;
}

function makeT3Home(rows: ThreadRow[], options: { schema?: "other" | "no_cols"; runs?: [string, number, string][]; running?: boolean } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-sidebar-")));
  roots.push(home);
  const dir = join(home, "userdata");
  mkdirSync(dir, { recursive: true });
  if (options.running) {
    writeFileSync(join(dir, "server-runtime.json"), JSON.stringify({ version: 1, pid: process.pid, startedAt: "2026-12-01T00:00:00.000Z" }));
  }
  const dbPath = join(dir, "statev2.sqlite");
  const db = new Database(dbPath);
  if (options.schema === "other") {
    db.run("CREATE TABLE other_table (id TEXT PRIMARY KEY)");
  } else if (options.schema === "no_cols") {
    db.run("CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, title TEXT NOT NULL)");
  } else {
    db.run(
      "CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, default_provider TEXT NOT NULL, runtime_mode TEXT NOT NULL, interaction_mode TEXT NOT NULL, active_provider_thread_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT, payload_json TEXT NOT NULL)",
    );
    const put = (row: ThreadRow) => {
      const payload = row.rawPayload ?? JSON.stringify({
        id: row.id,
        settledOverride: row.settledOverride ?? null,
        settledAt: row.settledAt ?? null,
        archivedAt: row.payloadArchivedAt ?? row.archivedAt ?? null,
      });
      db.query(
        "INSERT OR REPLACE INTO orchestration_v2_projection_threads VALUES (?, 'p', 't', 'claudeAgent', 'auto', 'default', NULL, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', ?, ?, ?)",
      ).run(row.id, row.archivedAt ?? null, row.deletedAt ?? null, payload);
    };
    for (const row of rows) put(row);
    if (options.runs) {
      db.run("CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, provider TEXT NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, payload_json TEXT NOT NULL)");
      db.run("CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, node_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL)");
      for (const [thread, ordinal, status] of options.runs) {
        db.run("INSERT OR REPLACE INTO orchestration_v2_projection_runs VALUES (?, ?, ?, 'codex', ?, '2026-12-22T00:00:00Z', '{}')", [`${thread}#${ordinal}`, thread, ordinal, status]);
      }
    }
  }
  db.close();
  return {
    home,
    dbPath,
    update(row: ThreadRow) {
      const open = new Database(dbPath);
      const payload = row.rawPayload ?? JSON.stringify({
        id: row.id,
        settledOverride: row.settledOverride ?? null,
        settledAt: row.settledAt ?? null,
        archivedAt: row.payloadArchivedAt ?? row.archivedAt ?? null,
      });
      open
        .query(
          "INSERT OR REPLACE INTO orchestration_v2_projection_threads VALUES (?, 'p', 't', 'claudeAgent', 'auto', 'default', NULL, '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', ?, ?, ?)",
        )
        .run(row.id, row.archivedAt ?? null, row.deletedAt ?? null, payload);
      open.close();
    },
    setRun(thread: string, ordinal: number, status: string) {
      const open = new Database(dbPath);
      open.run("INSERT OR REPLACE INTO orchestration_v2_projection_runs VALUES (?, ?, ?, 'codex', ?, '2026-12-22T00:00:00Z', '{}')", [`${thread}#${ordinal}`, thread, ordinal, status]);
      open.close();
    },
  };
}

describe("t3ThreadStatesOf and createT3ThreadStates", () => {
  test("classifies open, settled, auto-settled, unsettled override, archived, deleted, and invalid JSON rows", () => {
    const t3 = makeT3Home([
      { id: CLAUDE_OPEN },
      { id: CLAUDE_SETTLED, settledOverride: "settled", settledAt: "2026-12-20T00:00:00.000Z" },
      { id: AUTO_SETTLED_T3, settledOverride: null, settledAt: "2026-12-19T00:00:00.000Z" },
      { id: CLAUDE_GRACE, settledOverride: "active", settledAt: "2026-12-19T00:00:00.000Z" },
      { id: ARCHIVED_T3, archivedAt: "2026-12-20T00:00:00.000Z" },
      { id: PAYLOAD_ARCHIVED_T3, payloadArchivedAt: "2026-12-20T00:00:00.000Z" },
      { id: DELETED_T3, deletedAt: "2026-12-20T00:00:00.000Z" },
      { id: BAD_JSON_T3, rawPayload: "{not json" },
    ]);
    const states = t3ThreadStatesOf(t3.dbPath, [
      CLAUDE_OPEN,
      CLAUDE_SETTLED,
      AUTO_SETTLED_T3,
      CLAUDE_GRACE,
      ARCHIVED_T3,
      PAYLOAD_ARCHIVED_T3,
      DELETED_T3,
      BAD_JSON_T3,
      "thread:missing",
    ])!;
    expect(states.get(CLAUDE_OPEN)).toBe("open");
    expect(states.get(CLAUDE_SETTLED)).toBe("settled");
    expect(states.get(AUTO_SETTLED_T3)).toBe("settled");
    expect(states.get(CLAUDE_GRACE)).toBe("open");
    expect(states.get(ARCHIVED_T3)).toBe("settled");
    expect(states.get(PAYLOAD_ARCHIVED_T3)).toBe("settled");
    expect(states.get(DELETED_T3)).toBe("settled");
    expect(states.get(BAD_JSON_T3)).toBe("open");
    expect(states.has("thread:missing")).toBe(false);
  });

  test("returns null when the DB is missing or lacks the threads table/columns", () => {
    expect(t3ThreadStatesOf(join(tmpdir(), "plannotator-no-t3-sidebar", "statev2.sqlite"), [CLAUDE_OPEN])).toBeNull();
    expect(t3ThreadStatesOf(makeT3Home([], { schema: "other" }).dbPath, [CLAUDE_OPEN])).toBeNull();
    expect(t3ThreadStatesOf(makeT3Home([], { schema: "no_cols" }).dbPath, [CLAUDE_OPEN])).toBeNull();
    expect(createT3ThreadStates({ home: () => null }).stateOf(CLAUDE_OPEN)).toBeNull();
  });

  test("caches while files are unchanged and refreshes after a write", () => {
    const t3 = makeT3Home([{ id: CLAUDE_OPEN }]);
    const clock = { t: 1_000_000 };
    const reads: string[][] = [];
    const states = createT3ThreadStates({
      home: () => t3.home,
      now: () => clock.t,
      read: (db, threads) => (reads.push([...threads]), t3ThreadStatesOf(db, threads)),
    });
    expect(states.stateOf(CLAUDE_OPEN)).toBe("open");
    const afterFirst = reads.length;
    clock.t += 5_000;
    expect(states.stateOf(CLAUDE_OPEN)).toBe("open");
    expect(reads.length).toBe(afterFirst);
    t3.update({ id: CLAUDE_OPEN, settledOverride: "settled", settledAt: "2026-12-22T00:00:00.000Z" });
    clock.t += 5_000;
    expect(states.stateOf(CLAUDE_OPEN)).toBe("settled");
    expect(reads.length).toBe(afterFirst + 1);
  });

  test("prime reads all threads in one batch, and a transient read failure keeps the last good states", () => {
    const t3 = makeT3Home([
      { id: CLAUDE_OPEN },
      { id: CLAUDE_SETTLED, settledOverride: "settled", settledAt: "2026-12-20T00:00:00.000Z" },
    ]);
    const clock = { t: 1_000_000 };
    const reads: string[][] = [];
    let fail = false;
    const states = createT3ThreadStates({
      home: () => t3.home,
      now: () => clock.t,
      read: (db, threads) => (reads.push([...threads]), fail ? null : t3ThreadStatesOf(db, threads)),
    });
    states.prime([CLAUDE_OPEN, CLAUDE_SETTLED]);
    expect(reads).toHaveLength(1);
    expect(reads[0]!.sort()).toEqual([CLAUDE_OPEN, CLAUDE_SETTLED].sort());
    expect(states.stateOf(CLAUDE_OPEN)).toBe("open");
    expect(states.stateOf(CLAUDE_SETTLED)).toBe("settled");
    const goodStamp = states.cachedStamp();
    expect(goodStamp).not.toBeNull();
    // No extra DB read after priming.
    expect(reads).toHaveLength(1);

    // A transient lock/read error keeps the last good snapshot and clears cachedStamp so recovery retries on the same file stamp.
    fail = true;
    t3.update({ id: CLAUDE_OPEN, settledOverride: "settled", settledAt: "2026-12-22T00:00:00.000Z" });
    clock.t += 5_000;
    expect(states.prime([CLAUDE_OPEN, CLAUDE_SETTLED])).toBe(false);
    expect(states.cachedStamp()).toBeNull();
    expect(states.stateOf(CLAUDE_SETTLED)).toBe("settled");
    expect(states.stateOf(CLAUDE_OPEN)).toBe("open");

    // Once the lock clears, prime retries even with no further DB write and restores the refreshed state and stamp.
    fail = false;
    clock.t += 5_000;
    expect(states.prime([CLAUDE_OPEN, CLAUDE_SETTLED])).toBe(true);
    expect(states.cachedStamp()).not.toBeNull();
    expect(states.stateOf(CLAUDE_OPEN)).toBe("settled");
  });

  test("prime sees a settlement written inside the 2s read cache window", () => {
    const t3 = makeT3Home([{ id: CLAUDE_OPEN }]);
    const clock = { t: 1_000_000 };
    const states = createT3ThreadStates({ home: () => t3.home, now: () => clock.t });
    expect(states.stateOf(CLAUDE_OPEN)).toBe("open");
    t3.update({ id: CLAUDE_OPEN, settledOverride: "settled", settledAt: "2026-12-22T00:00:00.000Z" });
    clock.t += 100;
    expect(states.prime([CLAUDE_OPEN])).toBe(true);
    expect(states.stateOf(CLAUDE_OPEN)).toBe("settled");
  });

  test("t3WarmSessions batches multiple uncached T3 and Codex-in-T3 sessions into one read and throttles lock failures", () => {
    const t3 = makeT3Home([
      { id: CLAUDE_OPEN },
      { id: CLAUDE_SETTLED, settledOverride: "settled", settledAt: "2026-12-20T00:00:00.000Z" },
      { id: CODEX_T3_SETTLED, settledOverride: "settled", settledAt: "2026-12-19T00:00:00.000Z" },
    ]);
    const clock = { t: 1_000_000 };
    const reads: string[][] = [];
    let fail = false;
    const states = createT3ThreadStates({
      home: () => t3.home,
      now: () => clock.t,
      read: (db, threads) => (reads.push([...threads]), fail ? null : t3ThreadStatesOf(db, threads)),
    });
    const codexThreads = { threadOf: (id: string) => (id === CODEX_SETTLED ? CODEX_T3_SETTLED : null) };
    const batch = [
      { session: CLAUDE_OPEN, host: INBOX_T3_HOST },
      { session: CLAUDE_SETTLED, host: INBOX_T3_HOST },
      { session: CODEX_SETTLED, host: INBOX_CODEX_HOST },
      { session: CODEX_PLAIN, host: INBOX_CODEX_HOST },
    ];
    t3WarmSessions(batch, states, codexThreads);
    expect(reads).toHaveLength(1);
    expect(reads[0]!.sort()).toEqual([CLAUDE_OPEN, CLAUDE_SETTLED, CODEX_T3_SETTLED].sort());
    // Per-session stateOf lookups on the same tick hit the cache with zero extra reads.
    expect(states.stateOf(CLAUDE_OPEN)).toBe("open");
    expect(states.stateOf(CLAUDE_SETTLED)).toBe("settled");
    expect(states.stateOf(CODEX_T3_SETTLED)).toBe("settled");
    expect(reads).toHaveLength(1);

    // A transient lock failure backs off for readMs instead of re-reading per session on the same tick.
    fail = true;
    clock.t += 5_000;
    t3.update({ id: CLAUDE_OPEN, settledOverride: "settled", settledAt: "2026-12-22T00:00:00.000Z" });
    t3WarmSessions([...batch, { session: CLAUDE_GRACE, host: INBOX_T3_HOST }], states, codexThreads);
    expect(reads).toHaveLength(2);
    expect(states.stateOf(CLAUDE_GRACE)).toBeNull();
    expect(states.stateOf(CLAUDE_SETTLED)).toBe("settled");
    expect(reads).toHaveLength(2);
  });
});

describe("issue #6150: consistent T3 sidebar lifecycle across Claude, Codex, and launched agents", () => {
  async function harness(rows: ThreadRow[]) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-life-")));
    roots.push(root);
    const t3 = makeT3Home(rows);
    const baseNow = Date.parse("2026-12-22T12:00:00.000Z");
    const clock = { t: baseNow };
    const storeClock = { t: baseNow - 2 * DAY };
    const store = InboxStore.open(join(root, "data"), { now: () => new Date(storeClock.t) });
    const project = store.ensureProject({ name: "harbor", root });
    const t3Author = (session: string): Extract<InboxAuthor, { kind: "agent" }> => ({ kind: "agent", host: INBOX_T3_HOST, session, name: "T3 Code" });
    const codexAuthor = (session: string): Extract<InboxAuthor, { kind: "agent" }> => ({ kind: "agent", host: INBOX_CODEX_HOST, session, name: "Codex" });

    store.sendMessage({ project_id: project.id, author: t3Author(CLAUDE_OPEN), subject: "Claude open", body: "Working", wakes: true });
    store.sendMessage({ project_id: project.id, author: t3Author(CLAUDE_SETTLED), subject: "Claude settled", body: "Done", wakes: true });
    store.sendMessage({ project_id: project.id, author: t3Author(CLAUDE_GRACE), subject: "Claude grace", body: "Done", wakes: true });
    store.sendMessage({ project_id: project.id, author: codexAuthor(CODEX_OPEN), subject: "Codex open", body: "Working", wakes: true });
    store.sendMessage({ project_id: project.id, author: codexAuthor(CODEX_SETTLED), subject: "Codex settled", body: "Done", wakes: true });
    store.sendMessage({ project_id: project.id, author: codexAuthor(CODEX_PLAIN), subject: "Plain codex", body: "Active", wakes: true });
    storeClock.t = baseNow - 9 * DAY;
    store.sendMessage({ project_id: project.id, author: t3Author(CLAUDE_AGED), subject: "Claude aged", body: "Old", wakes: true });

    const codexMap: Record<string, string> = { [CODEX_OPEN]: CODEX_T3_OPEN, [CODEX_SETTLED]: CODEX_T3_SETTLED };
    const codexInT3 = createT3CodexThreads({
      ownedByT3: async (session) => session in codexMap,
      threadOf: async (session) => codexMap[session] ?? null,
      now: () => clock.t,
    });
    // Prime codexInT3 background lookups.
    codexInT3.threadOf(CODEX_OPEN);
    codexInT3.threadOf(CODEX_SETTLED);
    codexInT3.threadOf(CODEX_PLAIN);
    await Bun.sleep(10);

    const t3ThreadStates = createT3ThreadStates({ home: () => t3.home, now: () => clock.t });
    const t3Turns = createT3Turns({ home: () => null, now: () => clock.t });
    const waking = new Set([CLAUDE_OPEN, CLAUDE_SETTLED, CLAUDE_GRACE, CLAUDE_AGED, CODEX_OPEN, CODEX_SETTLED, CODEX_PLAIN]);
    const statusOf = (session: string) => (waking.has(session) ? ("alive" as const) : null);

    const codexReach = codexReachable(
      store,
      { knownCli: () => ({ path: "/x/codex", version: "0.160.0" }), status: statusOf },
      () => clock.t,
    );
    const t3Reach = t3Reachable(
      store,
      { status: statusOf, stateOf: (session) => t3ThreadStates.stateOf(session) },
      () => clock.t,
    );
    const live = createInboxLiveSessions({
      store,
      serverSession: "srv",
      resolveRoot: async (path) => path,
      now: () => clock.t,
      wakeOnlyStatus: statusOf,
      wakeOnlyHeld: (session) => codexReach.holds(session) || t3Reach.holds(session),
      wakeOnlyBusy: (session, host) => t3SessionBusyOf(session, host, t3Turns, codexInT3),
      prepareAgentListed: (entries) => t3WarmSessions(entries, t3ThreadStates, codexInT3),
      agentListed: (session, host, liveNow, busy) => t3AgentListed(session, host, liveNow, busy, t3ThreadStates, codexInT3, (id) => t3Reach.holds(id)),
    });

    // Seed reachable sessions as inbox.ts does at startup (batched prime).
    for (const [session, said] of codexReach.sessions()) await live.seenWakeOnly(session, INBOX_CODEX_HOST, said.root, { at: said.at });
    const t3Sessions = t3Reach.sessions();
    t3ThreadStates.prime([...t3Sessions.keys()]);
    for (const [session, said] of t3Sessions) if (t3ThreadStates.stateOf(session) !== null) await live.seenWakeOnly(session, INBOX_T3_HOST, said.root, { at: said.at });

    const groupOf = (launches: InboxAgentLaunch[] = [], waits: InboxAgentsEvidence["waits"] = []) =>
      inboxAgentsGroup({
        sessions: live.agentSessions(inboxAgentsEndedSince(clock.t)),
        launches,
        waits,
        archived: new Set(),
        projectOf: () => ({ id: project.id, name: "harbor" }),
        projectById: (id) => ({ id, name: "harbor" }),
        lastHeardOf: () => null,
        continuedBy: () => null,
        continuesOf: () => [],
        t3Settled: (thread) => t3ThreadStates.stateOf(thread) === "settled",
        labels: true,
      });
    const sidebarIds = (launches: InboxAgentLaunch[] = [], waits: InboxAgentsEvidence["waits"] = []) =>
      new Set(groupOf(launches, waits).agents.filter((a: InboxAgent) => a.state !== "ended").map((a: InboxAgent) => a.session));

    return { t3, clock, root, store, project, live, codexReach, t3Reach, t3ThreadStates, groupOf, sidebarIds };
  }

  test("settled threads leave sidebar for Claude, Codex, and Inbox-launched Claude; open threads stay after idle release; replies stay connected", async () => {
    const w = await harness([
      { id: CLAUDE_OPEN },
      { id: CLAUDE_SETTLED, settledOverride: "settled", settledAt: "2026-12-20T00:00:00.000Z" },
      { id: CLAUDE_GRACE, settledOverride: "settled", settledAt: "2026-12-22T11:59:00.000Z" },
      { id: CLAUDE_AGED },
      { id: CLAUDE_LAUNCH_SETTLED, settledOverride: "settled", settledAt: "2026-12-20T00:00:00.000Z" },
      { id: CLAUDE_LAUNCH_OPEN },
      { id: CODEX_LAUNCH_T3_SETTLED, settledOverride: "settled", settledAt: "2026-12-20T00:00:00.000Z" },
      { id: CODEX_T3_OPEN },
      { id: CODEX_T3_SETTLED, settledOverride: "settled", settledAt: "2026-12-18T00:00:00.000Z" },
    ]);

    // Simulate Claude mod polling on CLAUDE_GRACE (still idling inside T3's ~2 min grace) and on CLAUDE_OPEN (then stopped).
    (await w.live.pollStarted(CLAUDE_GRACE, INBOX_T3_HOST, { project_path: w.root, busy: false }))();
    (await w.live.pollStarted(CLAUDE_OPEN, INBOX_T3_HOST, { project_path: w.root, busy: false }))();
    w.clock.t += INBOX_SESSION_LIVE_MS + 1_000;
    // Keep CLAUDE_GRACE actively polling while CLAUDE_OPEN's idle process was released.
    (await w.live.pollStarted(CLAUDE_GRACE, INBOX_T3_HOST, { project_path: w.root, busy: false }))();

    const launches: InboxAgentLaunch[] = [
      { launch_id: "lch_settled", session: CLAUDE_LAUNCH_SETTLED, thread_id: "msg_s", host: "claude-code", project_id: w.project.id, started_at: "2026-12-20T00:00:00.000Z", started: true, run: null, scratch: null, t3: true, t3_thread: CLAUDE_LAUNCH_SETTLED },
      { launch_id: "lch_codex_settled", session: CODEX_LAUNCH_T3_SETTLED, thread_id: "msg_cs", host: "codex", project_id: w.project.id, started_at: "2026-12-20T00:00:00.000Z", started: true, run: null, scratch: null, t3: true, t3_thread: CODEX_LAUNCH_T3_SETTLED },
      { launch_id: "lch_open", session: CLAUDE_LAUNCH_OPEN, thread_id: "msg_o", host: "claude-code", project_id: w.project.id, started_at: "2026-12-20T00:00:00.000Z", started: true, run: null, scratch: null, t3: true, t3_thread: CLAUDE_LAUNCH_OPEN },
      { launch_id: "lch_starting", session: "launch:lch_starting", thread_id: "msg_st", host: "claude-code", project_id: w.project.id, started_at: "2026-12-22T12:00:00.000Z", started: false, run: "starting", scratch: null, t3: true, t3_thread: CLAUDE_LAUNCH_SETTLED },
    ];

    const ids = w.sidebarIds(launches);
    // Open T3 threads stay listed (including Claude after its idle process ended).
    expect(ids.has(CLAUDE_OPEN)).toBe(true);
    expect(ids.has(CODEX_OPEN)).toBe(true);
    expect(ids.has(CLAUDE_LAUNCH_OPEN)).toBe(true);
    // Plain non-T3 Codex stays listed.
    expect(ids.has(CODEX_PLAIN)).toBe(true);
    // Starting launch stays visible.
    expect(ids.has("launch:lch_starting")).toBe(true);
    // Settled T3 threads leave the sidebar across Claude (ended and grace), Codex, and Inbox-launched Claude/Codex.
    expect(ids.has(CLAUDE_SETTLED)).toBe(false);
    expect(ids.has(CLAUDE_GRACE)).toBe(false);
    expect(ids.has(CODEX_SETTLED)).toBe(false);
    expect(ids.has(CLAUDE_LAUNCH_SETTLED)).toBe(false);
    expect(ids.has(CODEX_LAUNCH_T3_SETTLED)).toBe(false);
    // Settled launches remain as ended entries in the full Agents list (same as settled non-launched agents).
    const full = w.groupOf(launches).agents;
    expect(full.find((a) => a.id === "lch_settled")).toMatchObject({ state: "ended", live: false });
    expect(full.find((a) => a.id === "lch_codex_settled")).toMatchObject({ state: "ended", live: false });
    // Open T3 Claude quiet for > 7 days ages out just like Codex.
    expect(ids.has(CLAUDE_AGED)).toBe(false);

    // Crucial delivery and compose invariants:
    // 1. Open Claude whose idle process ended is NOT treated as polling (so t3Wake takes over), yet compose, To picker, and tagging still reach it like Codex.
    expect(w.live.pollsNow(INBOX_T3_HOST, CLAUDE_OPEN)).toBe(false);
    expect(w.live.composeTarget({ host: INBOX_T3_HOST, session: CLAUDE_OPEN })).toEqual({ host: INBOX_T3_HOST, session: CLAUDE_OPEN, root: w.root });
    expect(w.live.allLive().find((s) => s.session === CLAUDE_OPEN)).toMatchObject({ host: INBOX_T3_HOST, polls: false, tags: true, sendNow: false });
    expect(w.live.wakesTagged(CLAUDE_OPEN)).toBe(true);
    expect(w.live.tagTargets([{ host: INBOX_T3_HOST, session: CLAUDE_OPEN }])).toEqual([{ host: INBOX_T3_HOST, session: CLAUDE_OPEN, wakes: true }]);
    // 2. Settled Claude whose mod still polls during T3's grace keeps pollsNow true so mod delivery never double-sends.
    expect(w.live.pollsNow(INBOX_T3_HOST, CLAUDE_GRACE)).toBe(true);
    // 3. Settled Codex keeps reachability/compose target intact and wake connections remain alive so replies still reach T3.
    expect(w.codexReach.holds(CODEX_SETTLED)).toBe(true);
    expect(w.live.connectionOf(CODEX_SETTLED)).not.toBeNull();
    expect(w.live.connectionOf(CLAUDE_SETTLED)).not.toBeNull();

    // Settling while a turn is actively running keeps it visible until idle.
    (await w.live.pollStarted(CLAUDE_GRACE, INBOX_T3_HOST, { project_path: w.root, busy: true }))();
    expect(w.sidebarIds(launches).has(CLAUDE_GRACE)).toBe(true);

    // Un-settling in T3 flips agentsSignature (without moving the clock) and restores the threads to the sidebar.
    const before = w.live.agentsSignature(inboxAgentsEndedSince(w.clock.t));
    w.t3.update({ id: CLAUDE_SETTLED, settledOverride: "active", settledAt: null });
    w.t3.update({ id: CODEX_T3_SETTLED, settledOverride: "active", settledAt: null });
    expect(w.t3ThreadStates.prime([CLAUDE_SETTLED, CODEX_T3_SETTLED])).toBe(true);
    expect(w.live.agentsSignature(inboxAgentsEndedSince(w.clock.t))).not.toBe(before);
    const reopened = w.sidebarIds(launches);
    expect(reopened.has(CLAUDE_SETTLED)).toBe(true);
    expect(reopened.has(CODEX_SETTLED)).toBe(true);

    // A settled launch that still owns a thread waiting on the person stays listed as waiting.
    const waiting = w.groupOf(launches, [
      { thread_id: "msg_s", session: CLAUDE_LAUNCH_SETTLED, host: INBOX_T3_HOST, project: { id: w.project.id, name: "harbor" }, at: "2026-12-20T01:00:00.000Z" },
    ]);
    expect(waiting.agents.find((a) => a.session === CLAUDE_LAUNCH_SETTLED)?.state).toBe("waiting");
  });

  test("a Codex thread settled in T3 within the last hour leaves the sidebar at once while staying reachable", async () => {
    const w = await harness([{ id: CODEX_T3_SETTLED, settledOverride: "settled", settledAt: "2026-12-22T11:55:00.000Z" }]);
    await w.live.seenWakeOnly(CODEX_SETTLED, INBOX_CODEX_HOST, w.root);
    expect(w.sidebarIds().has(CODEX_SETTLED)).toBe(false);
    expect(w.codexReach.holds(CODEX_SETTLED)).toBe(true);
    expect(w.live.connectionOf(CODEX_SETTLED)).not.toBeNull();
  });

  test("unknown T3 state (missing DB / older schema) preserves existing behavior", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-unknown-")));
    roots.push(root);
    const t3 = makeT3Home([], { schema: "other" });
    const baseNow = Date.parse("2026-12-22T12:00:00.000Z");
    const store = InboxStore.open(join(root, "data"), { now: () => new Date(baseNow - 2 * DAY) });
    const project = store.ensureProject({ name: "harbor", root });
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host: INBOX_CODEX_HOST, session: CODEX_SETTLED, name: "Codex" }, subject: "s", body: "b", wakes: true });
    const t3ThreadStates = createT3ThreadStates({ home: () => t3.home, now: () => baseNow, readMs: 0 });
    const codexInT3 = createT3CodexThreads({ ownedByT3: async () => true, threadOf: async () => CODEX_T3_SETTLED, now: () => baseNow });
    codexInT3.threadOf(CODEX_SETTLED);
    await Bun.sleep(10);
    expect(t3ThreadStates.stateOf(CODEX_T3_SETTLED)).toBeNull();
    expect(t3AgentListed(CODEX_SETTLED, INBOX_CODEX_HOST, true, null, t3ThreadStates, codexInT3, () => false)).toBeNull();
    const reach = codexReachable(
      store,
      { knownCli: () => ({ path: "/x/codex", version: "0.160.0" }), status: () => "alive" },
      () => baseNow,
    );
    expect(reach.holds(CODEX_SETTLED)).toBe(true);
  });

  test("settled Codex-in-T3 stays visible while T3 reports a running turn, then leaves once the run finishes", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-codex-busy-")));
    roots.push(root);
    const t3 = makeT3Home(
      [{ id: CODEX_T3_SETTLED, settledOverride: "settled", settledAt: "2026-12-22T11:55:00.000Z" }],
      { running: true, runs: [[CODEX_T3_SETTLED, 1, "running"]] },
    );
    const clock = { t: Date.parse("2026-12-22T12:00:00.000Z") };
    const store = InboxStore.open(join(root, "data"), { now: () => new Date(clock.t) });
    const project = store.ensureProject({ name: "harbor", root });
    store.sendMessage({ project_id: project.id, author: { kind: "agent", host: INBOX_CODEX_HOST, session: CODEX_SETTLED, name: "Codex" }, subject: "s", body: "b", wakes: true });
    const codexInT3 = createT3CodexThreads({ ownedByT3: async () => true, threadOf: async () => CODEX_T3_SETTLED, now: () => clock.t });
    codexInT3.threadOf(CODEX_SETTLED);
    await Bun.sleep(10);
    const t3Turns = createT3Turns({ home: () => t3.home, now: () => clock.t });
    const t3ThreadStates = createT3ThreadStates({ home: () => t3.home, now: () => clock.t });
    const codexReach = codexReachable(store, { knownCli: () => ({ path: "/x/codex", version: "0.160.0" }), status: () => "alive" }, () => clock.t);
    const live = createInboxLiveSessions({
      store,
      serverSession: "srv",
      resolveRoot: async (path) => path,
      now: () => clock.t,
      wakeOnlyStatus: () => "alive",
      wakeOnlyHeld: (session) => codexReach.holds(session),
      wakeOnlyBusy: (session, host) => t3SessionBusyOf(session, host, t3Turns, codexInT3),
      prepareAgentListed: (entries) => t3WarmSessions(entries, t3ThreadStates, codexInT3),
      agentListed: (session, host, liveNow, busy) => t3AgentListed(session, host, liveNow, busy, t3ThreadStates, codexInT3, () => false),
    });
    await live.seenWakeOnly(CODEX_SETTLED, INBOX_CODEX_HOST, root);
    expect(live.agentSessions(inboxAgentsEndedSince(clock.t)).find((s) => s.session === CODEX_SETTLED)).toMatchObject({ live: true, busy: true });

    t3.setRun(CODEX_T3_SETTLED, 1, "completed");
    clock.t += 5_000;
    expect(live.agentSessions(inboxAgentsEndedSince(clock.t)).find((s) => s.session === CODEX_SETTLED)).toMatchObject({ live: false, busy: null });
  });

  test("launch.agents() emits t3_thread only for T3 launches with a T3 thread session_ref (Claude and Codex)", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-launch-agents-")));
    roots.push(root);
    const store = InboxStore.open(join(root, "data"));
    const project = store.ensureProject({ name: "harbor", root });
    const startedAt = new Date().toISOString();

    const mk = (key: string, launch: Parameters<InboxStore["startPersonThread"]>[0]["launch"], settledRef?: string) => {
      const msg = store.startPersonThread({
        project_id: project.id,
        body: `Work ${key}`,
        to: { host: launch!.t3 ? INBOX_T3_HOST : launch!.agent, session: `launch:${launch!.id}` },
        idempotency_key: key,
        launch,
      }).message;
      if (settledRef) {
        store.settleLaunch(msg.id, {
          to: { host: launch!.t3 ? INBOX_T3_HOST : launch!.agent, session: settledRef },
          session_ref: settledRef,
          delivered: true,
        });
      }
      return msg;
    };

    mk("k-t3-claude", { id: "lch_t3_claude", agent: "claude-code", folder: root, started_at: startedAt, t3: {} }, CLAUDE_LAUNCH_OPEN);
    mk("k-t3-codex", { id: "lch_t3_codex", agent: "codex", folder: root, started_at: startedAt, t3: {} }, CODEX_LAUNCH_T3_SETTLED);
    mk("k-t3-unstarted", { id: "lch_t3_unstarted", agent: "claude-code", folder: root, started_at: startedAt, t3: {} });
    mk("k-t3-fallback", { id: "lch_t3_fallback", agent: "claude-code", folder: root, started_at: startedAt, t3: { unavailable: true } }, "bg-claude-1");
    mk("k-bg-claude", { id: "lch_bg_claude", agent: "claude-code", folder: root, started_at: startedAt }, "bg-claude-2");

    const live = createInboxLiveSessions({ store, serverSession: "srv", resolveRoot: async (path) => path });
    const launch = createInboxLaunch({
      store,
      dataDir: join(root, "data"),
      serverSession: "srv",
      enabled: () => true,
      live,
      onChange: () => {},
      environment: createAgentEnvironmentFor({ homeDir: root, env: { ...process.env, T3CODE_HOME: join(root, "t3") } }),
    });
    const byId = new Map(launch.agents().map((a) => [a.launch_id, a]));
    expect(byId.get("lch_t3_claude")).toMatchObject({ t3: true, t3_thread: CLAUDE_LAUNCH_OPEN, session: CLAUDE_LAUNCH_OPEN });
    expect(byId.get("lch_t3_codex")).toMatchObject({ t3: true, t3_thread: CODEX_LAUNCH_T3_SETTLED, session: CODEX_LAUNCH_T3_SETTLED });
    expect(byId.get("lch_t3_unstarted")?.t3).toBe(true);
    expect(byId.get("lch_t3_unstarted")?.t3_thread).toBeUndefined();
    expect(byId.get("lch_t3_fallback")?.t3).toBe(false);
    expect(byId.get("lch_t3_fallback")?.t3_thread).toBeUndefined();
    expect(byId.get("lch_bg_claude")?.t3).toBe(false);
    expect(byId.get("lch_bg_claude")?.t3_thread).toBeUndefined();
    launch.stop();
  });

  test("startInboxServer seeds T3 threads at startup, accepts compose to open ones, and emits event: deliveries when a T3 launch settles", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-t3-server-")));
    roots.push(root);
    const projectDir = join(root, "harbor");
    mkdirSync(projectDir, { recursive: true });
    const dataDir = join(root, "data");
    const t3 = makeT3Home([
      { id: CLAUDE_OPEN },
      { id: CLAUDE_SETTLED, settledOverride: "settled", settledAt: "2026-12-20T00:00:00.000Z" },
      { id: CLAUDE_LAUNCH_OPEN },
    ]);

    // Pre-populate store with open + settled T3 threads and an open T3 launch before starting the server.
    const seed = InboxStore.open(dataDir);
    const project = seed.ensureProject({ name: "harbor", root: projectDir });
    seed.sendMessage({ project_id: project.id, author: { kind: "agent", host: INBOX_T3_HOST, session: CLAUDE_OPEN, name: "T3 Code" }, subject: "Open T3", body: "Working", wakes: true });
    seed.sendMessage({ project_id: project.id, author: { kind: "agent", host: INBOX_T3_HOST, session: CLAUDE_SETTLED, name: "T3 Code" }, subject: "Settled T3", body: "Done", wakes: true });
    const launchRoot = seed.startPersonThread({
      project_id: project.id,
      body: "Launched in T3",
      to: { host: INBOX_T3_HOST, session: "launch:lch_srv_open" },
      idempotency_key: "srv-t3-launch",
      launch: { id: "lch_srv_open", agent: "claude-code", folder: projectDir, started_at: new Date().toISOString(), t3: {} },
    }).message;
    seed.settleLaunch(launchRoot.id, { to: { host: INBOX_T3_HOST, session: CLAUDE_LAUNCH_OPEN }, session_ref: CLAUDE_LAUNCH_OPEN, delivered: true });
    // The launched agent answered in its thread, so it is connected and idle (no longer "starting").
    seed.sendMessage({ project_id: project.id, reply_to: launchRoot.id, author: { kind: "agent", host: INBOX_T3_HOST, session: CLAUDE_LAUNCH_OPEN, name: "T3 Code" }, body: "Finished the work.", wakes: true });

    const server = await startInboxServer({
      dataDir,
      binaryPath: null,
      agentEnvironment: createAgentEnvironmentFor({ homeDir: root, env: { ...process.env, T3CODE_HOME: t3.home } }),
    });
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;

    const fetchAgents = async (): Promise<InboxAgent[]> => {
      const res = await fetch(`${base}/api/inbox/threads`);
      expect(res.ok).toBe(true);
      const body = (await res.json()) as { agents: InboxAgentsGroup[] };
      return body.agents[0]?.agents ?? [];
    };

    // Wait for startup IIFE seeding to register CLAUDE_OPEN.
    let agents: InboxAgent[] = [];
    for (let i = 0; i < 40; i++) {
      agents = await fetchAgents();
      if (agents.some((a) => a.session === CLAUDE_OPEN && a.state !== "ended")) break;
      await Bun.sleep(50);
    }
    const sidebar = new Set(agents.filter((a) => a.state !== "ended").map((a) => a.session));
    expect(sidebar.has(CLAUDE_OPEN)).toBe(true);
    expect(sidebar.has(CLAUDE_LAUNCH_OPEN)).toBe(true);
    expect(sidebar.has(CLAUDE_SETTLED)).toBe(false);

    // Composing a New message to the startup-seeded open T3 Claude succeeds.
    const composed = await fetch(`${base}/api/inbox/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        serverSession: server.serverSession,
        to: { host: INBOX_T3_HOST, session: CLAUDE_OPEN },
        body: "Follow-up task for open T3 Claude.",
        idempotency_key: "compose-open-t3",
      }),
    });
    expect(composed.status).toBe(200);
    const composedBody = (await composed.json()) as { message: { to: { host: string; session: string } } };
    expect(composedBody.message.to).toEqual({ host: INBOX_T3_HOST, session: CLAUDE_OPEN });

    // Subscribe to /api/inbox/events, wait for the initial baseline deliveries tick, then settle the T3 launch and confirm deliveryWatch pushes agents: true.
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${base}/api/inbox/events?deliveries=1`, { signal: sseAbort.signal });
    expect(sseRes.ok).toBe(true);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let baselineSeen = false;
    let settledWritten = false;
    let gotAgentsEvent = false;
    const readLoop = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            if (!frame.includes("event: deliveries")) continue;
            if (!settledWritten) {
              baselineSeen = true;
            } else if (frame.includes('"agents":true')) {
              gotAgentsEvent = true;
              sseAbort.abort();
              return;
            }
          }
        }
      } catch {
        // Expected on abort.
      }
    })();

    // Wait for the baseline deliveries tick (capped in case it already settled before SSE attached) before settling the thread.
    for (let i = 0; i < 30 && !baselineSeen; i++) await Bun.sleep(50);
    settledWritten = true;
    t3.update({ id: CLAUDE_LAUNCH_OPEN, settledOverride: "settled", settledAt: new Date().toISOString() });
    for (let i = 0; i < 100 && !gotAgentsEvent; i++) await Bun.sleep(100);
    sseAbort.abort();
    await readLoop;
    expect(gotAgentsEvent).toBe(true);

    const after = await fetchAgents();
    expect(after.find((a) => a.id === "lch_srv_open")).toMatchObject({ state: "ended", live: false });
  });
});
