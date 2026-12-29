/**
 * An agy CLI conversation listed from its hand-over alone (inbox-antigravity-handovers.ts), with the real wake
 * (inbox-antigravity-wake.ts) against the fake agent API (tests/helpers/fake-agy.ts) and the real live sessions
 * (inbox-sessions.ts), a store in a temp folder. The agy process is a `sleep` started under the name `agy`, as `ps`
 * shows the real one. No Inbox server; the real agy is never run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { pruneAntigravityLinks } from "@plannotator/shared/inbox/antigravity-links";
import { agyHandoverFields } from "@plannotator/shared/inbox/debug-log";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxAntigravityWake, type InboxAntigravityWake } from "./inbox-antigravity-wake";
import {
  antigravityHandoverAdmit,
  antigravityHandoverStart,
  createAntigravityHandovers,
  etimeMs,
  psProcesses,
  readAntigravityHandover,
  type AgyProcessesRead,
  type AntigravityHandovers,
  type OwnPidState,
} from "./inbox-antigravity-handovers";
import { createInboxLiveSessions } from "./inbox-sessions";
import { createFakeAgy, type FakeAgy } from "../../tests/helpers/fake-agy";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const CONVERSATION = "2cb0b3d5-163d-4a94-a19b-5b564a906739";
const OTHER = "6640fa39-c263-49df-b314-312ed85b242f";
const TOKEN = "cli-token-0123456789abcdef";
const ADDRESS = "localhost:57941";
const PLACE = { kind: "rex", session: "session:11111111-2222-4333-8444-555555555555", block: "block:66666666-7777-4888-9999-000000000000" };
/** A pid no process has (above the largest pid macOS and Linux hand out). */
const GONE_PID = 2 ** 22 + 12345;
const HOUR = 60 * 60_000;

const fakes: FakeAgy[] = [];
const stops: (() => void)[] = [];
const children: ChildProcess[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const fake of fakes.splice(0)) fake.remove();
});

/** A process `ps` shows as `agy` (a `sleep` started with that argv[0]). */
async function startAgy(dir: string): Promise<ChildProcess> {
  const child = spawn("sleep", ["120"], { argv0: join(dir, "agy"), stdio: "ignore" });
  children.push(child);
  await new Promise((resolve) => child.once("spawn", resolve));
  return child;
}

const exited = (child: ChildProcess) => new Promise((resolve) => (child.exitCode !== null || child.signalCode !== null ? resolve(null) : child.once("exit", resolve)));

function world() {
  const fake = createFakeAgy();
  fakes.push(fake);
  const store = InboxStore.open(join(fake.root, "data", "inbox"));
  const linksDir = join(store.dir, "antigravity", "links");
  const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { PATH: "/usr/bin:/bin", HOME: fake.home } });
  const logs: string[] = [];
  /** The hand-overs' debug-log lines (`agy_handover`). */
  const notes: Record<string, unknown>[] = [];
  const clock = { t: Date.now() };
  fake.server(ADDRESS, { up: true, token: TOKEN, product: "cli", conversations: [CONVERSATION] });

  const link = (fields: Record<string, unknown>, id = CONVERSATION, mode = 0o600) => {
    mkdirSync(linksDir, { recursive: true, mode: 0o700 });
    chmodSync(linksDir, 0o700);
    const path = join(linksDir, `${id}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify({ conversation: id, address: ADDRESS, token: TOKEN, at: new Date().toISOString(), ...fields }), { mode });
    chmodSync(`${path}.tmp`, mode);
    renameSync(`${path}.tmp`, path);
  };

  /** One Inbox run: its wake, its live sessions and its hand-overs (as inbox.ts wires them). */
  const inbox = (over: { uid?: number | null; skip?: (conversation: string) => boolean; readProcesses?: AgyProcessesRead; alive?: (pid: number) => OwnPidState; clocked?: boolean } = {}) => {
    let handovers: AntigravityHandovers | null = null;
    const wake: InboxAntigravityWake = createInboxAntigravityWake({
      store,
      environment,
      commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/#thread" }),
      log: (line) => logs.push(line),
      appClients: [],
      waitCheckMs: 50,
      ...(over.clocked ? { now: () => clock.t } : {}),
      linkRefused: () => void handovers?.look(),
    });
    const live = createInboxLiveSessions({
      store,
      serverSession: "srv",
      resolveRoot: async (path) => path,
      now: () => clock.t,
      wakeOnlyStatus: (session) => wake.status(session),
      wakeOnlyHeld: (session) => handovers?.holds(session) ?? false,
    });
    handovers = createAntigravityHandovers({
      linksDir,
      admit: antigravityHandoverAdmit({ wake, live }),
      gone: (conversation) => wake.ended(conversation),
      note: (fields) => notes.push(fields),
      start: false,
      ...(over.clocked ? { now: () => clock.t } : {}),
      ...(over.uid !== undefined ? { uid: over.uid } : {}),
      ...(over.skip ? { skip: over.skip } : {}),
      ...(over.readProcesses ? { readProcesses: over.readProcesses } : {}),
      ...(over.alive ? { alive: over.alive } : {}),
    });
    const h = handovers;
    stops.push(() => {
      h.stop();
      wake.stop();
    });
    const listed = () => live.allLive().map((entry) => entry.session);
    return { wake, live, handovers: h, listed };
  };
  return { fake, store, linksDir, link, inbox, logs, notes, clock };
}

describe("a hand-over lists its conversation before any Inbox call", () => {
  test("listed and addressable at once, in its folder and Rex pane; a message to it goes in through agentapi; never its token", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    expect(run.listed()).toEqual([]);
    w.link({ pid: agy.pid, cwd: "/work/ledger", place: PLACE });
    await run.handovers.notice(CONVERSATION);
    expect(run.listed()).toEqual([CONVERSATION]);
    const [entry] = run.live.allLive();
    expect(entry).toMatchObject({ session: CONVERSATION, host: "antigravity", root: "/work/ledger", polls: false });
    expect(run.live.placeOf(CONVERSATION)).toEqual(PLACE as never);
    expect(run.live.composeTarget({ host: "antigravity", session: CONVERSATION })).toEqual({ host: "antigravity", session: CONVERSATION, root: "/work/ledger" });
    // No tool call was made: only the lookup the wake makes before it lists anything.
    expect(w.fake.calls().map((call) => call.args[0])).toEqual(["get-conversation-metadata"]);

    // The person's New message to it is delivered by the existing agentapi path.
    const project = w.store.ensureProject({ name: "ledger", root: "/work/ledger" });
    const started = w.store.startPersonThread({ project_id: project.id, body: "Ship the worker today?", to: { host: "antigravity", session: CONVERSATION }, idempotency_key: "m1" });
    const sentId = started.message.id;
    await run.wake.sweep();
    const sends = w.fake.sends();
    expect(sends).toHaveLength(1);
    expect(sends[0]!.tokenOk).toBe(true);
    expect(sends[0]!.args.slice(0, 2)).toEqual(["send-message", CONVERSATION]);
    expect(w.store.message(sentId)!.delivery).toMatchObject({ host: "antigravity", session: CONVERSATION });

    // The token is in nothing the list, the agents section or a log line says.
    const said = JSON.stringify([run.live.allLive(), run.live.agentSessions(0), run.live.connectionOf(CONVERSATION), run.live.placeOf(CONVERSATION), w.logs]);
    expect(said).not.toContain(TOKEN);
  });

  test("an hour and more with no call: still listed while its agy runs; dropped once it exits", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid, cwd: "/work/ledger" });
    await run.handovers.look();
    expect(run.listed()).toEqual([CONVERSATION]);
    w.clock.t += HOUR + 60_000;
    await run.handovers.look();
    expect(run.listed()).toEqual([CONVERSATION]);

    agy.kill("SIGKILL");
    await exited(agy);
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
    expect(run.wake.status(CONVERSATION)).toBe("dead");
  });

  test("dropped at once when its agy exits within the hour (the wake says it ended)", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid });
    await run.handovers.look();
    expect(run.listed()).toEqual([CONVERSATION]);
    agy.kill("SIGKILL");
    await exited(agy);
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
  });

  test("an Inbox restart lists it again from its file while its agy runs", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const first = w.inbox();
    w.link({ pid: agy.pid, cwd: "/work/ledger" });
    await first.handovers.look();
    expect(first.listed()).toEqual([CONVERSATION]);
    stops.splice(0).forEach((stop) => stop());

    const second = w.inbox();
    expect(second.listed()).toEqual([]);
    await second.handovers.look();
    expect(second.listed()).toEqual([CONVERSATION]);
    expect(second.live.allLive()[0]!.root).toBe("/work/ledger");
  });

  test("the file removed: dropped", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid });
    await run.handovers.look();
    expect(run.listed()).toEqual([CONVERSATION]);
    renameSync(join(w.linksDir, `${CONVERSATION}.json`), join(w.fake.root, "moved-away.json"));
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
  });

  test("an older command's file (no folder, no pane) still lists it", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid });
    await run.handovers.look();
    expect(run.live.allLive()).toMatchObject([{ session: CONVERSATION, host: "antigravity", root: null }]);
    expect(run.live.placeOf(CONVERSATION)).toBeNull();
  });
});

describe("nothing is listed that the Inbox cannot deliver to, or that is not this user's agy", () => {
  test("no hand-over: an agy conversation stays unlisted", async () => {
    const w = world();
    const run = w.inbox();
    await run.handovers.look();
    await run.handovers.notice(CONVERSATION);
    expect(run.listed()).toEqual([]);
    expect(w.fake.calls()).toHaveLength(0);
  });

  test("a stale hand-over (its agy gone) never comes back, at a look or a restart", async () => {
    const w = world();
    w.link({ pid: GONE_PID });
    const run = w.inbox();
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
    stops.splice(0).forEach((stop) => stop());
    const again = w.inbox();
    await again.handovers.look();
    expect(again.listed()).toEqual([]);
    expect(w.fake.calls()).toHaveLength(0);
  });

  test("a pid that is not agy (here this test's own process) is refused", async () => {
    const w = world();
    const run = w.inbox();
    w.link({ pid: process.pid });
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
    expect(w.fake.calls()).toHaveLength(0);
  });

  test("a reused pid (an agy that started after the hand-over was written) is refused", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid, at: new Date(Date.now() - 10 * 60_000).toISOString() });
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
  });

  test("a file others can read, or owned by another user, is refused", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid }, CONVERSATION, 0o644);
    await run.handovers.look();
    expect(run.listed()).toEqual([]);

    w.link({ pid: agy.pid });
    const otherUser = w.inbox({ uid: (process.getuid?.() ?? 0) + 1 });
    await otherUser.handovers.look();
    expect(otherUser.listed()).toEqual([]);
    expect(w.fake.calls()).toHaveLength(0);
  });

  test("a hand-over for a conversation no server holds, or with a token the server refuses, is not listed", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid }, OTHER);
    w.link({ pid: agy.pid, token: "wrong-token-0123456789" });
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
  });

  test("a file that is not a hand-over (a bad address, a name not its conversation) is refused before anything is asked", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid, address: "example.com:443" });
    await run.handovers.look();
    w.link({ pid: agy.pid, conversation: OTHER });
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
    expect(w.fake.calls()).toHaveLength(0);
  });
});

describe("the checks", () => {
  test("ps's elapsed time is read in all its forms", () => {
    expect(etimeMs("00:07")).toBe(7_000);
    expect(etimeMs("12:34")).toBe((12 * 60 + 34) * 1000);
    expect(etimeMs("01:02:03")).toBe((3600 + 120 + 3) * 1000);
    expect(etimeMs("2-01:02:03")).toBe((2 * 86400 + 3600 + 120 + 3) * 1000);
    expect(etimeMs("soon")).toBeNull();
  });

  test("agy by the real ps, one run for several pids: a running agy written after it started is; a later start or another command is not", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const seen = await psProcesses([agy.pid!, process.pid]);
    expect(seen).not.toBeNull();
    const now = Date.now();
    expect(antigravityHandoverStart({ writtenAt: now }, seen!.get(agy.pid!), now, now)).not.toBeNull();
    expect(antigravityHandoverStart({ writtenAt: now - 60_000 }, seen!.get(agy.pid!), now, now)).toBeNull();
    expect(antigravityHandoverStart({ writtenAt: now }, seen!.get(process.pid), now, now)).toBeNull();
    expect(antigravityHandoverStart({ writtenAt: now }, undefined, now, now)).toBeNull();
  });

  test("a symlink in the folder (not a plain file) is refused, though what it points at reads as a hand-over", async () => {
    const w = world();
    w.link({ pid: GONE_PID });
    expect(readAntigravityHandover(w.linksDir, `${CONVERSATION}.json`)).toMatchObject({ conversation: CONVERSATION, pid: GONE_PID });
    const elsewhere = join(w.fake.root, "elsewhere.json");
    renameSync(join(w.linksDir, `${CONVERSATION}.json`), elsewhere);
    symlinkSync(elsewhere, join(w.linksDir, `${CONVERSATION}.json`));
    expect(readAntigravityHandover(w.linksDir, `${CONVERSATION}.json`)).toBeNull();
  });

  test("a folder others can write is refused; the same file in a private folder lists", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid });
    chmodSync(w.linksDir, 0o777);
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
    expect(w.fake.calls()).toHaveLength(0);
    chmodSync(w.linksDir, 0o700);
    await run.handovers.notice(CONVERSATION);
    expect(run.listed()).toEqual([CONVERSATION]);
  });

  test("a hand-over with no pid is not listed from its file (its first Inbox call lists it, as before)", async () => {
    const w = world();
    const run = w.inbox();
    w.link({});
    await run.handovers.look();
    await run.handovers.notice(CONVERSATION);
    expect(run.listed()).toEqual([]);
    expect(w.fake.calls()).toHaveLength(0);
  });
});

/** A stand-in `ps`: each pid as `agy`, started `elapsedMs` ago (or as `say` says); every run recorded. */
function fakePs(say: (pid: number) => { elapsedMs: number; command: string } | undefined = () => ({ elapsedMs: 60_000, command: "/usr/local/bin/agy" })) {
  const runs: number[][] = [];
  let failing = false;
  const read: AgyProcessesRead = async (pids) => {
    runs.push([...pids]);
    if (failing) return null;
    const seen = new Map<number, { elapsedMs: number; command: string }>();
    for (const pid of pids) {
      const one = say(pid);
      if (one) seen.set(pid, one);
    }
    return seen;
  };
  return { read, runs, fail: (on: boolean) => void (failing = on) };
}

describe("ps: batched, asynchronous, and never a tight loop", () => {
  test("50 hand-overs: one ps run per look names every pid", async () => {
    const w = world();
    const ps = fakePs();
    const admitted: string[] = [];
    const handovers = createAntigravityHandovers({ linksDir: w.linksDir, admit: async (one) => (admitted.push(one.conversation), true), gone: () => {}, start: false, alive: () => "alive", readProcesses: ps.read });
    stops.push(() => handovers.stop());
    const ids = Array.from({ length: 50 }, (_, i) => `2cb0b3d5-163d-4a94-a19b-${String(i).padStart(12, "0")}`);
    ids.forEach((id, i) => w.link({ pid: 100_000 + i }, id));
    await handovers.look();
    expect(ps.runs).toHaveLength(1);
    expect(ps.runs[0]).toHaveLength(50);
    expect(admitted).toHaveLength(50);
    expect(ids.every((id) => handovers.holds(id))).toBe(true);
    // The next look re-checks all 50 listed agy in one run, and reads no file again.
    await handovers.look();
    expect(ps.runs).toHaveLength(2);
    expect(ps.runs[1]).toHaveLength(50);
    expect(admitted).toHaveLength(50);
  });

  test("the Inbox hears ps late (it was blocked for seconds): a running agy stays listed, one listed during the wait too, and a restarted one is still dropped", async () => {
    const w = world();
    const agyStartedAt = w.clock.t - 60_000;
    let restartedAt: number | null = null;
    let lateMs = 0;
    const gone: string[] = [];
    const handovers = createAntigravityHandovers({
      linksDir: w.linksDir,
      admit: async () => true,
      gone: (conversation) => gone.push(conversation),
      start: false,
      now: () => w.clock.t,
      alive: () => "alive",
      // `ps` counts as it is asked; its answer is heard `lateMs` later.
      readProcesses: async (pids) => {
        const seen = new Map(pids.map((pid) => [pid, { elapsedMs: w.clock.t - (restartedAt ?? agyStartedAt), command: "agy" }]));
        w.clock.t += lateMs;
        return seen;
      },
    });
    stops.push(() => handovers.stop());
    w.link({ pid: 100_000 });
    lateMs = 24_000;
    await handovers.look();
    expect(handovers.holds(CONVERSATION)).toBe(true);
    for (const late of [0, 7_000, 24_000, 0, 90_000]) {
      lateMs = late;
      w.clock.t += 10_000;
      await handovers.look();
      expect(handovers.holds(CONVERSATION)).toBe(true);
    }
    expect(gone).toEqual([]);
    lateMs = 0;
    restartedAt = w.clock.t;
    w.clock.t += 10_000;
    await handovers.look();
    expect(handovers.holds(CONVERSATION)).toBe(false);
    expect(gone).toEqual([CONVERSATION]);
  });

  test("a pid reused after it was listed (another start time, or no longer agy) drops its conversation at the next look", async () => {
    const w = world();
    let restarted = false;
    let renamed = false;
    const ps = fakePs((pid) => (pid === 100_001 && renamed ? { elapsedMs: 60_000, command: "/usr/bin/python3 x.py" } : { elapsedMs: pid === 100_000 && restarted ? 1_000 : 60_000, command: "agy --resume" }));
    const ended: string[] = [];
    const handovers = createAntigravityHandovers({ linksDir: w.linksDir, admit: async () => true, gone: (one) => ended.push(one), start: false, alive: () => "alive", readProcesses: ps.read });
    stops.push(() => handovers.stop());
    w.link({ pid: 100_000 });
    w.link({ pid: 100_001 }, OTHER);
    await handovers.look();
    expect(handovers.holds(CONVERSATION) && handovers.holds(OTHER)).toBe(true);
    restarted = true;
    renamed = true;
    await handovers.look();
    expect(handovers.holds(CONVERSATION)).toBe(false);
    expect(handovers.holds(OTHER)).toBe(false);
    expect(ended.sort()).toEqual([CONVERSATION, OTHER].sort());
  });

  test("ps could not say: nothing listed on a guess, asked again later; after three in a row, only on the slow schedule", async () => {
    const w = world();
    // Started an hour before the test clock (which moves on here), so before the hand-over was written.
    const ps = fakePs(() => ({ elapsedMs: HOUR, command: "agy" }));
    ps.fail(true);
    const handovers = createAntigravityHandovers({ linksDir: w.linksDir, admit: async () => true, gone: () => {}, start: false, alive: () => "alive", readProcesses: ps.read, now: () => w.clock.t, retryMs: 60_000, slowMs: 300_000 });
    stops.push(() => handovers.stop());
    w.link({ pid: 100_000 });
    await handovers.look();
    expect(handovers.holds(CONVERSATION)).toBe(false);
    expect(ps.runs).toHaveLength(1);
    await handovers.look();
    expect(ps.runs).toHaveLength(1);
    for (const expected of [2, 3]) {
      w.clock.t += 61_000;
      await handovers.look();
      expect(ps.runs).toHaveLength(expected);
    }
    // Three unknowns: a forced look and the minute retry run no ps until the slow wait is over.
    await handovers.notice(CONVERSATION);
    w.clock.t += 61_000;
    await handovers.look();
    expect(ps.runs).toHaveLength(3);
    ps.fail(false);
    w.clock.t += 300_000;
    await handovers.look();
    expect(ps.runs).toHaveLength(4);
    expect(handovers.holds(CONVERSATION)).toBe(true);
  });
});

describe("a failed admit changes nothing in the wake", () => {
  test("a conversation the wake ended stays ended when its hand-over's server does not have it; a later hand-over it has revives it", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    run.wake.ended(OTHER);
    expect(run.wake.status(OTHER)).toBe("dead");
    w.link({ pid: agy.pid }, OTHER);
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
    expect(run.wake.status(OTHER)).toBe("dead");

    w.fake.server(ADDRESS, { up: true, token: TOKEN, product: "cli", conversations: [CONVERSATION, OTHER] });
    w.link({ pid: agy.pid, cwd: "/work/fern-api" }, OTHER);
    await run.handovers.notice(OTHER);
    expect(run.listed()).toEqual([OTHER]);
    expect(run.wake.status(OTHER)).toBe("alive");
  });

  test("a waiting reply's backoff stands: a failed admit neither clears it nor sweeps", async () => {
    const w = world();
    // An agent API that answers nothing the wake knows: "not reached", so the reply's send backs off 30 s.
    const home = join(w.fake.root, "mute-home");
    const bin = join(home, ".gemini", "antigravity-cli", "bin");
    mkdirSync(bin, { recursive: true });
    const asked = join(w.fake.root, "mute-calls.log");
    writeFileSync(join(bin, "agentapi"), `#!/bin/sh\necho "$1" >> '${asked}'\nexit 3\n`);
    chmodSync(join(bin, "agentapi"), 0o755);
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { PATH: "/usr/bin:/bin", HOME: home } });
    const wake = createInboxAntigravityWake({ store: w.store, environment, commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/#thread" }), log: () => {}, appClients: [], waitCheckMs: 50 });
    stops.push(() => wake.stop());
    const live = createInboxLiveSessions({ store: w.store, serverSession: "srv", resolveRoot: async (path) => path });
    const project = w.store.ensureProject({ name: "ledger", root: "/work/ledger" });
    const question = w.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "antigravity", session: OTHER, name: "Antigravity" }, body: "Ship it?", wakes: true }).message;
    w.store.sendReply(question.id, { words: "Yes.", idempotency_key: "k1" });
    w.link({ pid: process.pid }, OTHER);
    await wake.sweep();
    const calls = () => (existsSync(asked) ? readFileSync(asked, "utf8").split("\n").filter(Boolean).length : 0);
    expect(calls()).toBe(1);

    const admit = antigravityHandoverAdmit({ wake, live });
    // Not listed; why (for the debug log): its server gave no answer the wake knows.
    expect(await admit(readAntigravityHandover(w.linksDir, `${OTHER}.json`)!)).toBe("unreachable");
    await wake.sweep();
    expect(calls()).toBe(1);
    expect(live.allLive()).toEqual([]);
  });
});

describe("what a hand-over says replaces what the last one said", () => {
  test("a new hand-over with no Rex pane leaves no pane", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid, cwd: "/work/ledger", place: PLACE });
    await run.handovers.look();
    expect(run.live.placeOf(CONVERSATION)).toEqual(PLACE as never);
    w.link({ pid: agy.pid, cwd: "/work/ledger" });
    await run.handovers.notice(CONVERSATION);
    expect(run.listed()).toEqual([CONVERSATION]);
    expect(run.live.placeOf(CONVERSATION)).toBeNull();
  });
});

const THIRD = "9a7c1e52-0b3d-4f6e-8a21-7d4c5b6e9f10";
const fileOf = (w: ReturnType<typeof world>, id: string) => join(w.linksDir, `${id}.json`);

describe("a gone agy's hand-over file is removed, and only then", () => {
  test("its agy exits after it was listed: the file is removed at the next look; a stale one is removed at a restart's first look", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: agy.pid });
    await run.handovers.look();
    expect(run.listed()).toEqual([CONVERSATION]);
    agy.kill("SIGKILL");
    await exited(agy);
    await run.handovers.look();
    expect(run.listed()).toEqual([]);
    expect(existsSync(fileOf(w, CONVERSATION))).toBe(false);
    expect(w.notes).toEqual([{ conv: CONVERSATION, why: "pid_dead", removed: true }]);

    w.link({ pid: GONE_PID }, OTHER);
    const restarted = w.inbox();
    await restarted.handovers.look();
    expect(existsSync(fileOf(w, OTHER))).toBe(false);
  });

  test("a file the checked reader refuses is left alone though its pid is gone: loose modes, another owner, a symlink and what it points at", async () => {
    const w = world();
    w.link({ pid: GONE_PID }, CONVERSATION, 0o644);
    w.link({ pid: GONE_PID }, THIRD);
    const elsewhere = join(w.fake.root, "elsewhere.json");
    renameSync(fileOf(w, THIRD), elsewhere);
    symlinkSync(elsewhere, fileOf(w, THIRD));
    // The hand-overs' look and the wake's own prune (its pass) both leave them.
    const run = w.inbox();
    await run.handovers.look();
    await run.wake.sweep();
    expect(existsSync(fileOf(w, CONVERSATION))).toBe(true);
    expect(lstatSync(fileOf(w, THIRD)).isSymbolicLink()).toBe(true);
    expect(existsSync(elsewhere)).toBe(true);
    expect(w.notes).toContainEqual({ conv: CONVERSATION, why: "owner_mode" });
    expect(w.notes).toContainEqual({ conv: THIRD, why: "link" });

    // Another user's (an injected uid: the file is this test's own, so only the hand-overs look here).
    w.link({ pid: GONE_PID }, OTHER);
    const handovers = createAntigravityHandovers({ linksDir: w.linksDir, admit: async () => true, gone: () => {}, start: false, uid: (process.getuid?.() ?? 0) + 1 });
    stops.push(() => handovers.stop());
    await handovers.look();
    expect(existsSync(fileOf(w, OTHER))).toBe(true);
  });

  test("Windows (nothing listed from files there): nothing is removed", async () => {
    const w = world();
    w.link({ pid: GONE_PID });
    const handovers = createAntigravityHandovers({ linksDir: w.linksDir, admit: async () => true, gone: () => {}, start: false, platform: "win32", alive: () => "gone" });
    stops.push(() => handovers.stop());
    await handovers.look();
    expect(existsSync(fileOf(w, CONVERSATION))).toBe(true);
  });

  test("a timeout is not gone: a ps that cannot say, or a lookup that does not answer, removes nothing", async () => {
    const w = world();
    const ps = fakePs();
    ps.fail(true);
    const notes: Record<string, unknown>[] = [];
    const handovers = createAntigravityHandovers({ linksDir: w.linksDir, admit: async () => "unreachable", gone: () => {}, start: false, alive: () => "alive", readProcesses: ps.read, note: (fields) => notes.push(fields) });
    stops.push(() => handovers.stop());
    w.link({ pid: 100_000 });
    await handovers.look();
    expect(existsSync(fileOf(w, CONVERSATION))).toBe(true);
    ps.fail(false);
    await handovers.notice(CONVERSATION);
    await handovers.notice(CONVERSATION);
    expect(existsSync(fileOf(w, CONVERSATION))).toBe(true);
    expect(notes).toEqual([{ conv: CONVERSATION, why: "unreachable" }]);
  });

  test("a pid running another command: removed; an agy started after the file (a reused pid, or a clock set forward): kept, then removed once that pid stops", async () => {
    const w = world();
    let laterAgyRuns = true;
    const ps = fakePs((pid) => (pid === 100_000 ? { elapsedMs: 60_000, command: "/usr/bin/python3 x.py" } : { elapsedMs: 1_000, command: "agy" }));
    const notes: Record<string, unknown>[] = [];
    const handovers = createAntigravityHandovers({
      linksDir: w.linksDir,
      admit: async () => true,
      gone: () => {},
      start: false,
      now: () => w.clock.t,
      retryMs: 60_000,
      alive: (pid) => (pid === 100_000 || laterAgyRuns ? "alive" : "gone"),
      readProcesses: ps.read,
      note: (fields) => notes.push(fields),
    });
    stops.push(() => handovers.stop());
    w.link({ pid: 100_000 });
    w.link({ pid: 100_001, at: new Date(Date.now() - 10 * 60_000).toISOString() }, OTHER);
    await handovers.look();
    expect(existsSync(fileOf(w, CONVERSATION))).toBe(false);
    expect(existsSync(fileOf(w, OTHER))).toBe(true);
    expect(notes).toHaveLength(2);
    expect(notes).toContainEqual({ conv: CONVERSATION, why: "not_agy", removed: true });
    expect(notes).toContainEqual({ conv: OTHER, why: "started_later" });
    // Looked at again each minute, said once.
    w.clock.t += 61_000;
    await handovers.look();
    expect(existsSync(fileOf(w, OTHER))).toBe(true);
    expect(notes).toHaveLength(2);
    laterAgyRuns = false;
    w.clock.t += 61_000;
    await handovers.look();
    expect(existsSync(fileOf(w, OTHER))).toBe(false);
    expect(notes[2]).toEqual({ conv: OTHER, why: "pid_dead", removed: true });
  });

  test("a new hand-over written as its old agy exits is kept, and lists the conversation", async () => {
    const w = world();
    const old = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({ pid: old.pid });
    await run.handovers.look();
    expect(run.listed()).toEqual([CONVERSATION]);
    const next = await startAgy(w.fake.root);
    old.kill("SIGKILL");
    await exited(old);
    w.link({ pid: next.pid });
    await run.handovers.look();
    expect(existsSync(fileOf(w, CONVERSATION))).toBe(true);
    expect(run.listed()).toEqual([CONVERSATION]);
  });

  test("signal 0 refused with EPERM (a sandbox, another user's process): not listed, the file kept, said once; only ESRCH removes it", async () => {
    const w = world();
    // The real signal-0 check, with process.kill answering for two made-up pids (restored below).
    const answer = new Map<number, string | null>([[100_000, null], [100_001, "EPERM"]]);
    const realKill = process.kill;
    process.kill = ((pid: number, signal?: string | number) => {
      if (signal === 0 && answer.has(pid)) {
        const code = answer.get(pid);
        if (code) throw Object.assign(new Error(code), { code });
        return true;
      }
      return realKill.call(process, pid, signal);
    }) as typeof process.kill;
    try {
      const notes: Record<string, unknown>[] = [];
      const handovers = createAntigravityHandovers({ linksDir: w.linksDir, admit: async () => true, gone: () => {}, start: false, now: () => w.clock.t, retryMs: 60_000, readProcesses: fakePs().read, note: (fields) => notes.push(fields) });
      stops.push(() => handovers.stop());
      w.link({ pid: 100_000 });
      w.link({ pid: 100_001 }, OTHER);
      await handovers.look();
      expect(handovers.holds(CONVERSATION)).toBe(true);
      expect(handovers.holds(OTHER)).toBe(false);
      // The listed one's signal 0 is refused too: dropped, its file kept.
      answer.set(100_000, "EPERM");
      for (let i = 0; i < 3; i++) {
        w.clock.t += 61_000;
        await handovers.look();
      }
      expect(handovers.holds(CONVERSATION)).toBe(false);
      expect(existsSync(fileOf(w, CONVERSATION)) && existsSync(fileOf(w, OTHER))).toBe(true);
      expect(notes.sort((a, b) => String(a.conv).localeCompare(String(b.conv)))).toEqual([
        { conv: CONVERSATION, why: "pid_unknown" },
        { conv: OTHER, why: "pid_unknown" },
      ]);
      answer.set(100_000, "ESRCH");
      answer.set(100_001, "ESRCH");
      w.clock.t += 61_000;
      await handovers.look();
      expect(existsSync(fileOf(w, CONVERSATION)) || existsSync(fileOf(w, OTHER))).toBe(false);
      expect(notes.slice(2)).toContainEqual({ conv: OTHER, why: "pid_dead", removed: true });
      expect(notes.slice(2)).toContainEqual({ conv: CONVERSATION, why: "pid_dead", removed: true });
    } finally {
      process.kill = realKill;
    }
  });

  test("a ps line that may be cut short (one word, not agy) is not another command: kept and said as pid_unknown", async () => {
    const w = world();
    let cut = false;
    const ps = fakePs((pid) => (pid === 100_001 || cut ? { elapsedMs: 60_000, command: "/opt/tools/antigravity-cli/releases/2026.12/bi" } : { elapsedMs: 60_000, command: "/opt/tools/agy" }));
    const notes: Record<string, unknown>[] = [];
    const handovers = createAntigravityHandovers({ linksDir: w.linksDir, admit: async () => true, gone: () => {}, start: false, alive: () => "alive", readProcesses: ps.read, note: (fields) => notes.push(fields) });
    stops.push(() => handovers.stop());
    w.link({ pid: 100_000 });
    w.link({ pid: 100_001 }, OTHER);
    await handovers.look();
    expect(handovers.holds(CONVERSATION)).toBe(true);
    expect(handovers.holds(OTHER)).toBe(false);
    cut = true;
    await handovers.look();
    expect(handovers.holds(CONVERSATION)).toBe(false);
    expect(existsSync(fileOf(w, CONVERSATION)) && existsSync(fileOf(w, OTHER))).toBe(true);
    expect(notes).toContainEqual({ conv: OTHER, why: "pid_unknown" });
    expect(notes).toContainEqual({ conv: CONVERSATION, why: "pid_unknown" });
  });

  test("a new hand-over that lands as a gone agy's file is being removed is kept; nothing stays at the private name", async () => {
    const w = world();
    const handovers = createAntigravityHandovers({
      linksDir: w.linksDir,
      admit: async () => true,
      gone: () => {},
      start: false,
      alive: (pid) => (pid === GONE_PID ? "gone" : "alive"),
      readProcesses: fakePs().read,
      removing: () => w.link({ pid: 100_000 }),
    });
    stops.push(() => handovers.stop());
    w.link({ pid: GONE_PID });
    await handovers.look();
    expect(JSON.parse(readFileSync(fileOf(w, CONVERSATION), "utf8")).pid).toBe(100_000);
    expect(readdirSync(w.linksDir)).toEqual([`${CONVERSATION}.json`]);
    await handovers.notice(CONVERSATION);
    expect(handovers.holds(CONVERSATION)).toBe(true);
  });

  test("a file left at the private name by a stop mid-removal is removed at a later look; not a link, nor a file others may read", async () => {
    const w = world();
    w.link({}, THIRD);
    const leftover = join(w.linksDir, `.gone-${CONVERSATION}`);
    writeFileSync(leftover, "{}", { mode: 0o600 });
    const loose = join(w.linksDir, `.gone-${OTHER}`);
    writeFileSync(loose, "{}", { mode: 0o644 });
    chmodSync(loose, 0o644);
    const elsewhere = join(w.fake.root, "kept.json");
    writeFileSync(elsewhere, "{}", { mode: 0o600 });
    const linked = join(w.linksDir, `.gone-${THIRD}`);
    symlinkSync(elsewhere, linked);
    const run = w.inbox();
    await run.handovers.look();
    expect(existsSync(leftover)).toBe(false);
    expect(existsSync(loose)).toBe(true);
    expect(lstatSync(linked).isSymbolicLink()).toBe(true);
    expect(existsSync(elsewhere)).toBe(true);
  });

  test("the wake's prune: a folder put at a hand-over's name while it looks is left alone, and the pass does not throw", async () => {
    const w = world();
    // A loopback port nothing listens on: a hand-over with no pid is gone when its port refuses (an asynchronous check).
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    await new Promise((resolve) => server.close(resolve));
    w.link({ address: `127.0.0.1:${port}` });
    w.link({ address: `127.0.0.1:${port}` }, OTHER);
    // The first file is read and its port being tried when this returns: both names become folders meanwhile.
    const pass = pruneAntigravityLinks(w.linksDir);
    for (const id of [CONVERSATION, OTHER]) {
      renameSync(fileOf(w, id), join(w.fake.root, `${id}-moved.json`));
      mkdirSync(fileOf(w, id));
    }
    expect(await pass).toEqual([]);
    expect(lstatSync(fileOf(w, CONVERSATION)).isDirectory() && lstatSync(fileOf(w, OTHER)).isDirectory()).toBe(true);
  });
});

describe("why a hand-over is not listed: one debug-log line per file per reason", () => {
  test("no pid, a conversation its server does not have, a refused token: each said once; never the token, address or a path", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const run = w.inbox();
    w.link({}, THIRD);
    w.link({ pid: agy.pid }, OTHER);
    w.link({ pid: agy.pid, token: "wrong-token-0123456789" });
    for (let i = 0; i < 3; i++) {
      await run.handovers.notice(THIRD);
      await run.handovers.notice(OTHER);
      await run.handovers.notice(CONVERSATION);
    }
    expect(run.listed()).toEqual([]);
    const byConversation = Object.fromEntries(w.notes.map((note) => [note.conv as string, note.why]));
    expect(byConversation).toEqual({ [THIRD]: "no_pid", [OTHER]: "absent", [CONVERSATION]: "refused" });
    expect(w.notes).toHaveLength(3);
    const said = JSON.stringify(w.notes);
    for (const secret of [TOKEN, "wrong-token-0123456789", ADDRESS, w.linksDir, w.fake.root]) expect(said).not.toContain(secret);
  });

  test("the line holds only a conversation id's shape and a fixed word: anything else is `*` or `other`", () => {
    expect(agyHandoverFields(CONVERSATION, "pid_dead", true)).toEqual({ conv: CONVERSATION, why: "pid_dead", removed: true });
    expect(agyHandoverFields("/home/ada/links/x.json", "token=abc")).toEqual({ conv: "*", why: "other" });
  });

  test("no agentapi client (no agy found): said as no_client", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const home = join(w.fake.root, "home-without-agy");
    mkdirSync(home, { recursive: true });
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: { PATH: join(w.fake.root, "no-bin"), HOME: home } });
    const wake = createInboxAntigravityWake({ store: w.store, environment, commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/#thread" }), log: () => {}, appClients: [], waitCheckMs: 50 });
    const live = createInboxLiveSessions({ store: w.store, serverSession: "srv", resolveRoot: async (path) => path });
    const notes: Record<string, unknown>[] = [];
    const handovers = createAntigravityHandovers({ linksDir: w.linksDir, admit: antigravityHandoverAdmit({ wake, live }), gone: (one) => wake.ended(one), start: false, note: (fields) => notes.push(fields) });
    stops.push(() => {
      handovers.stop();
      wake.stop();
    });
    w.link({ pid: agy.pid });
    await handovers.look();
    expect(live.allLive()).toEqual([]);
    expect(notes).toEqual([{ conv: CONVERSATION, why: "no_client" }]);
    expect(existsSync(fileOf(w, CONVERSATION))).toBe(true);
  });
});

test("a conversation the Inbox started itself is never looked up from a hand-over", async () => {
  const w = world();
  const agy = await startAgy(w.fake.root);
  const run = w.inbox({ skip: (conversation) => conversation === CONVERSATION });
  w.link({ pid: agy.pid });
  await run.handovers.look();
  await run.handovers.notice(CONVERSATION);
  await run.handovers.look();
  expect(run.listed()).toEqual([]);
  expect(w.fake.calls()).toHaveLength(0);
});
