/**
 * An agy CLI conversation listed from its hand-over alone (inbox-antigravity-handovers.ts), with the real wake
 * (inbox-antigravity-wake.ts) against the fake agent API (tests/helpers/fake-agy.ts) and the real live sessions
 * (inbox-sessions.ts), a store in a temp folder. The agy process is a `sleep` started under the name `agy`, as `ps`
 * shows the real one. No Inbox server; the real agy is never run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxAntigravityWake, type InboxAntigravityWake } from "./inbox-antigravity-wake";
import { antigravityHandoverAdmit, antigravityHandoverAgy, createAntigravityHandovers, etimeMs, readAntigravityHandover, type AntigravityHandovers } from "./inbox-antigravity-handovers";
import { createInboxLiveSessions } from "./inbox-sessions";
import { createFakeAgy, type FakeAgy } from "../../tests/helpers/fake-agy";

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
  const inbox = (over: { uid?: number | null } = {}) => {
    let handovers: AntigravityHandovers | null = null;
    const wake: InboxAntigravityWake = createInboxAntigravityWake({ store, environment, commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/#thread" }), log: (line) => logs.push(line), appClients: [], waitCheckMs: 50 });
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
      start: false,
      ...(over.uid !== undefined ? { uid: over.uid } : {}),
    });
    const h = handovers;
    stops.push(() => {
      h.stop();
      wake.stop();
    });
    const listed = () => live.allLive().map((entry) => entry.session);
    return { wake, live, handovers: h, listed };
  };
  return { fake, store, linksDir, link, inbox, logs, clock };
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

  test("agy by the real ps: a running agy written after it started is; a later start, another command or a dead pid is not", async () => {
    const w = world();
    const agy = await startAgy(w.fake.root);
    const now = Date.now();
    expect(antigravityHandoverAgy({ pid: agy.pid!, writtenAt: now })).toBe("yes");
    expect(antigravityHandoverAgy({ pid: agy.pid!, writtenAt: now - 60_000 })).toBe("no");
    expect(antigravityHandoverAgy({ pid: process.pid, writtenAt: now })).toBe("no");
    expect(antigravityHandoverAgy({ pid: GONE_PID, writtenAt: now })).toBe("no");
    // `ps` could not say: asked again later, never listed on a guess.
    expect(antigravityHandoverAgy({ pid: agy.pid!, writtenAt: now }, { read: () => null })).toBe("unknown");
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
});
