/**
 * An agy CLI conversation with no hand-over stays open while an agy has it on its screen, and a reply goes to that agy
 * only. The stand-in agys hold real presence locks, read by the real `lsof` or `/proc`; every fake server answers
 * "found" for every stored conversation, as the real one does (agy 1.6.1).
 */
import { afterEach, expect, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createAntigravityHandovers, type OwnPidState } from "./inbox-antigravity-handovers";
import { antigravityOpenAdmit, createAntigravityOpen, type AntigravityOpen, type AntigravityOpenRead } from "./inbox-antigravity-open";
import { createInboxAntigravityWake, type InboxAntigravityWake } from "./inbox-antigravity-wake";
import { createInboxLiveSessions } from "./inbox-sessions";
import { createFakeAgy } from "../../tests/helpers/fake-agy";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const A = "2cb0b3d5-163d-4a94-a19b-5b564a906739";
const B = "6640fa39-c263-49df-b314-312ed85b242f";
const STRANGER = "0f6c1d2e-3b4a-4c5d-8e9f-a0b1c2d3e4f5";
const HOUR = 60 * 60_000;
const token = (port: number) => `cli-token-${port}-0123456789`;

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop();
});

function world(over: { read?: AntigravityOpenRead; readTimeoutMs?: number; alive?: (pid: number) => OwnPidState } = {}, prefix?: string) {
  const fake = createFakeAgy(prefix);
  stops.push(() => fake.remove());
  const store = InboxStore.open(join(fake.root, "data", "inbox"));
  const linksDir = join(store.dir, "antigravity", "links");
  const clock = { t: Date.now() };
  const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { PATH: "/usr/bin:/bin", HOME: fake.home } });
  const wrote = (session: string) =>
    store.sendMessage({ project_id: store.ensureProject({ name: "ledger", root: "/work/ledger" }).id, body: "The worker is ready.", author: { kind: "agent", host: "antigravity", session }, idempotency_key: `w-${session}` }).message;
  const agy = async (port: number, open: string[]): Promise<ChildProcess> => {
    const child = fake.startCli(open);
    stops.push(() => child.kill("SIGKILL"));
    await new Promise((resolve) => child.once("spawn", resolve));
    fake.server(`localhost:${port}`, { up: true, token: token(port), product: "cli", conversations: [A, B, STRANGER] });
    fake.cliServer(port, token(port), child.pid!);
    return child;
  };
  const handOver = (session: string, port: number, pid: number) => {
    mkdirSync(linksDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(linksDir, `${session}.json`), JSON.stringify({ conversation: session, address: `localhost:${port}`, token: token(port), at: new Date().toISOString(), pid }), { mode: 0o600 });
  };
  const start = () => {
    let wake: InboxAntigravityWake;
    let open: AntigravityOpen;
    const live = createInboxLiveSessions({
      store,
      serverSession: "srv",
      resolveRoot: async (path) => path,
      now: () => clock.t,
      wakeOnlyStatus: (session) => wake.status(session),
      wakeOnlyHeld: (session) => open.holds(session) || handovers.holds(session),
    });
    open = createAntigravityOpen({
      dataDir: () => join(fake.home, ".gemini", "antigravity-cli"),
      any: () => wake.knowsAny(),
      knows: (session) => wake.knows(session),
      admit: (session) => antigravityOpenAdmit({ wake, live, wrote: () => ({ root: "/work/ledger", at: clock.t }) })(session),
      gone: (session) => {
        if (!handovers.holds(session)) wake.ended(session);
      },
      start: false,
      now: () => clock.t,
      ...over,
    });
    wake = createInboxAntigravityWake({
      store,
      environment,
      sendTimeoutMs: 10_000,
      now: () => clock.t,
      commandOf: (item) => ({ type: "reply", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/#thread" }),
      log: () => {},
      appClients: [],
      open,
    });
    const handovers = createAntigravityHandovers({ linksDir, admit: async () => true, gone: (session) => void (open.holds(session) || wake.ended(session)), openAt: open.at, start: false });
    stops.push(() => (open.stop(), handovers.stop(), wake.stop()));
    return { wake, open, handovers, listed: () => live.allLive().map((entry) => entry.session) };
  };
  let replies = 0;
  const reply = (to: { id: string }, words = "Ship it.") => store.sendReply(to.id, { words, idempotency_key: `r-${++replies}` }).reply!;
  return { fake, store, clock, wrote, agy, handOver, start, reply };
}

const exit = async (child: ChildProcess) => {
  child.kill("SIGKILL");
  if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => child.once("exit", resolve));
};

test("no hand-over: open past an hour, a reply goes once to the agy that has it open, and it ends when that agy exits", async () => {
  const w = world();
  const message = w.wrote(A);
  await w.agy(41001, [B]);
  const mine = await w.agy(41002, [A]);
  const run = w.start();
  await run.open.look();
  w.clock.t += HOUR + 60_000;
  await run.open.look();
  // Two more conversations its servers also "find": one the Inbox never heard of, one it did not hear from.
  expect(run.listed()).toEqual([A]);
  expect(run.wake.linkNeeded(A)).toBe(false);

  // A hand-over beside it is no second way in.
  w.handOver(A, 41002, mine.pid!);
  const answer = w.reply(message);
  await run.wake.sweep();
  await run.wake.sweep();
  expect(w.fake.sends().map((call) => call.address)).toEqual(["localhost:41002"]);
  expect(w.store.message(answer.id)!.delivery).toMatchObject({ session: A });

  await exit(mine);
  await run.handovers.look();
  await run.open.look();
  expect(run.listed()).toEqual([]);
  expect(run.wake.status(A)).toBe("dead");
});

test("stored but open nowhere: not listed and nothing sent, though every server finds it, even with a hand-over from an agy that switched away", async () => {
  const w = world();
  const message = w.wrote(A);
  const switched = await w.agy(41001, [B]);
  w.handOver(A, 41001, switched.pid!);
  const run = w.start();
  await run.open.look();
  w.reply(message);
  await run.wake.sweep();
  expect(run.listed()).toEqual([]);
  expect(run.handovers.holds(A)).toBe(false);
  expect(w.fake.sends()).toEqual([]);
});

test("switched away and back in one agy: ended, then open again with the waiting reply sent", async () => {
  let shown = A;
  const w = world({ read: async (pids) => new Map(pids.map((pid) => [pid, new Set([shown])])) });
  const message = w.wrote(A);
  await w.agy(41001, []);
  const run = w.start();
  await run.open.look();
  expect(run.listed()).toEqual([A]);
  shown = B;
  await run.open.look();
  expect(run.listed()).toEqual([]);
  w.reply(message);
  await run.wake.sweep();
  expect(w.fake.sends()).toEqual([]);
  shown = A;
  await run.open.look();
  await run.wake.sweep();
  expect(run.listed()).toEqual([A]);
  expect(w.fake.sends()).toHaveLength(1);
});

test("a read that cannot say keeps an open conversation and sends nothing on a guess; its agy exiting still ends it", async () => {
  let can = true;
  const w = world({ read: async (pids) => (can ? new Map(pids.map((pid) => [pid, new Set([A])])) : null) });
  const message = w.wrote(A);
  const agy = await w.agy(41001, []);
  const run = w.start();
  await run.open.look();
  can = false;
  w.clock.t += HOUR + 60_000;
  await run.open.look();
  expect(run.listed()).toEqual([A]);
  w.reply(message);
  await run.wake.sweep();
  expect(w.fake.sends()).toEqual([]);
  await exit(agy);
  await run.open.look();
  expect(run.listed()).toEqual([]);
});

test("another program at a reused pid, another user's process, or a server file others can read holds nothing", async () => {
  const states = new Map<number, OwnPidState>();
  const w = world({ alive: (pid) => states.get(pid) ?? "alive" });
  w.wrote(A);
  w.fake.cliServer(41001, token(41001), process.pid);
  const run = w.start();
  await run.open.look();
  expect(run.open.holds(A)).toBe(false);

  const agy = await w.agy(41002, [A]);
  states.set(agy.pid!, "unknown");
  await run.open.look();
  expect(run.open.holds(A)).toBe(false);

  states.clear();
  w.fake.cliServer(41002, token(41002), agy.pid!, 0o644);
  await run.open.look();
  expect(run.open.holds(A)).toBe(false);
  w.fake.cliServer(41002, token(41002), agy.pid!);
  await run.open.look();
  expect(run.open.holds(A)).toBe(true);
});

test("nothing is read while no agy conversation is known", async () => {
  let reads = 0;
  const w = world({ read: async () => (reads++, null) });
  await w.agy(41001, [A]);
  const run = w.start();
  await run.open.look();
  expect(reads).toBe(0);
  w.wrote(A);
  await run.open.look();
  expect(reads).toBe(1);
});

test("a conversation that called the Inbox between two looks ends with its agy, and a late call from it does not keep it open", async () => {
  const w = world();
  const agy = await w.agy(41001, [A]);
  const run = w.start();
  // New to the Inbox: its call finds it through the agy, and no look listed it yet.
  run.wake.noteToolCall(A, undefined);
  expect(await run.wake.wakes("antigravity", A, undefined)).toBe(true);
  expect(run.wake.status(A)).toBe("alive");
  await exit(agy);
  await run.open.look();
  expect(run.wake.status(A)).toBe("dead");

  run.wake.noteToolCall(A, undefined);
  await run.open.look();
  expect(run.wake.status(A)).toBe("dead");
});

test("a reply that met a failed read goes at the next look that can read, not after its backoff", async () => {
  let can = true;
  const w = world({ read: async (pids) => (can ? new Map(pids.map((pid) => [pid, new Set([A])])) : null) });
  const message = w.wrote(A);
  await w.agy(41001, []);
  const run = w.start();
  await run.open.look();
  can = false;
  await run.open.look();
  w.reply(message);
  await run.wake.sweep();
  expect(w.fake.sends()).toEqual([]);
  can = true;
  await run.open.look();
  await run.wake.sweep();
  expect(w.fake.sends()).toHaveLength(1);
});

test("switched away while the agy is being asked: the reply does not go to the conversation just left", async () => {
  let shown = A;
  let asked = 0;
  const w = world({
    read: async (pids) => {
      const now = shown;
      // The person switches right after this read.
      if (++asked === 1) shown = B;
      return new Map(pids.map((pid) => [pid, new Set([now])]));
    },
  });
  const message = w.wrote(A);
  await w.agy(41001, []);
  const run = w.start();
  w.reply(message);
  await run.wake.sweep();
  expect(asked).toBeGreaterThan(0);
  expect(w.fake.sends()).toEqual([]);
  shown = A;
  await run.open.look();
  await run.wake.sweep();
  expect(w.fake.sends()).toHaveLength(1);
});

test("a read that never settles does not stop a reply to an App conversation", async () => {
  const w = world({ read: () => new Promise(() => {}), readTimeoutMs: 50 });
  const APP = "9d3f5a70-1b2c-4d3e-8f4a-5b6c7d8e9f01";
  const message = w.wrote(APP);
  await w.agy(41001, []);
  w.fake.server("localhost:42001", { up: true, token: token(42001), product: "app", conversations: [APP] });
  w.fake.hub("app", 42001, token(42001));
  const run = w.start();
  w.reply(message);
  await Promise.race([run.open.look().then(() => run.wake.sweep()), Bun.sleep(8_000)]);
  expect(w.fake.sends().map((call) => call.address)).toEqual(["localhost:42001"]);
});

test("a home folder with non-ASCII letters, and an older server file left at a reused pid", async () => {
  const w = world({}, "plannotator-agy-josé-日本-");
  w.wrote(A);
  const agy = await w.agy(41002, [A]);
  // The daemon folder is read in no set order: one stale file sorts before the real one, one after.
  for (const port of [41001, 41003]) {
    w.fake.cliServer(port, token(port), agy.pid!);
    utimesSync(join(w.fake.home, ".gemini", "antigravity-cli", "daemon", `cli_${port}.json`), new Date(1_000), new Date(1_000));
  }
  const run = w.start();
  await run.open.look();
  expect(run.open.holds(A)).toBe(true);
  expect(await run.open.serverOf(A)).toMatchObject({ address: "localhost:41002" });
});

/** The words each send carried, in the order they went. */
const sentWords = (w: ReturnType<typeof world>) => w.fake.sends().map((call) => /reply-[\w]+/.exec(call.args[2]!)![0]);

test("a reply still backing off is not passed, and hidden, by a later one in its thread", async () => {
  let can = false;
  const w = world({ read: async (pids) => (can ? new Map(pids.map((pid) => [pid, new Set([A])])) : null) });
  const message = w.wrote(A);
  await w.agy(41001, []);
  const run = w.start();
  w.reply(message, "reply-first");
  await run.wake.sweep();
  can = true;
  w.clock.t += 2_000;
  w.reply(message, "reply-second");
  await run.wake.sweep();
  // Not one alone: both wait for the first one's turn.
  expect(sentWords(w)).toEqual([]);
  w.clock.t += 30_000;
  await run.wake.sweep();
  expect(sentWords(w)).toEqual(["reply-first", "reply-second"]);
});

test("two replies in one sweep, the first one's second read fails: the later one does not go alone", async () => {
  let reads = 0;
  const w = world({ read: async (pids) => (++reads === 2 ? null : new Map(pids.map((pid) => [pid, new Set([A])]))) });
  const message = w.wrote(A);
  await w.agy(41001, []);
  const run = w.start();
  w.reply(message, "reply-first");
  w.reply(message, "reply-second");
  await run.wake.sweep();
  expect(reads).toBe(2);
  expect(sentWords(w)).toEqual([]);
  w.clock.t += 31_000;
  await run.wake.sweep();
  expect(sentWords(w)).toEqual(["reply-first", "reply-second"]);
});

test("reads that fail at random: every reply arrives once and in order", async () => {
  for (const seed of [1, 2, 3, 4]) {
    let state = seed;
    const chance = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
    let failing = true;
    const w = world({ read: async (pids) => (failing && chance() < 0.4 ? null : new Map(pids.map((pid) => [pid, new Set([A])]))) });
    const message = w.wrote(A);
    await w.agy(41001, []);
    const run = w.start();
    const wanted: string[] = [];
    for (let i = 0; i < 12; i++) {
      for (let n = chance() < 0.3 ? 2 : 1; n > 0; n--) {
        wanted.push(`reply-${wanted.length}`);
        w.reply(message, wanted.at(-1)!);
      }
      await (chance() < 0.5 ? run.wake.sweep() : run.open.look());
      w.clock.t += chance() * 40_000;
    }
    failing = false;
    // Past the slowest look and the longest backoff.
    w.clock.t += 700_000;
    await run.open.look();
    await run.wake.sweep();
    await run.wake.sweep();
    expect({ seed, sent: sentWords(w) }).toEqual({ seed, sent: wanted });
  }
}, 120_000);
