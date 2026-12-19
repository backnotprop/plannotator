/**
 * The agent wakes' retry timer (inbox-wake-retry-clock.ts) when an item's retry has come due and the item still cannot
 * go: a launched Codex agent whose host leaves it to a `codex queue` this machine lacks, a Vibe turn still being handed
 * over, an Antigravity App that was closed, a Qwen Code session that was closed. What this catches: the wake sweeping
 * every 10 ms for as long as the item waits (a core kept busy for hours), and a backed-off timer making the item late
 * once it can go.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createFakeAgy, type FakeAgy } from "../../tests/helpers/fake-agy";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxAntigravityWake } from "./inbox-antigravity-wake";
import { createInboxCodexWake } from "./inbox-codex-wake";
import type { LaunchDelivery } from "./inbox-launch-host";
import { ensureQwenTrust } from "./inbox-qwen-trust";
import { createInboxQwenWake } from "./inbox-qwen-wake";
import { createInboxVibeWake } from "./inbox-vibe-wake";
import { createWakeRetryClock, WAKE_STUCK_LOOK_MS } from "./inbox-wake-retry-clock";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).reverse()) undo();
});
const until = async (what: string, ok: () => boolean, ms = 3_000) => {
  for (const end = Date.now() + ms; !ok(); await Bun.sleep(5)) if (Date.now() > end) throw new Error(`timed out: ${what}`);
};
const commandOf = (item: InboxMessage) => ({ type: "message" as const, id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: null, body: item.body, url: "http://127.0.0.1/" });
/** Every sweep reads what waits once: counting those reads counts sweeps. */
const countSweeps = (store: InboxStore) => {
  const read = store.pendingRepliesFor.bind(store);
  const counted = { n: 0 };
  store.pendingRepliesFor = (...args: Parameters<InboxStore["pendingRepliesFor"]>) => {
    counted.n++;
    return read(...args);
  };
  return counted;
};
/** Sweeps in half a second of real time while the item cannot go (the wake's clock stands still). */
const sweepsWhileStuck = async (counted: { n: number }) => {
  const before = counted.n;
  await Bun.sleep(500);
  return counted.n - before;
};
/** What Qwen writes in a session record on Linux, so the wake takes this process's record as live. */
function identity(): { procStart: string | null; pidNs: number | null } {
  if (process.platform !== "linux") return { procStart: null, pidNs: null };
  const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  const stat = readFileSync(`/proc/${process.pid}/stat`, "utf8");
  const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  const link = Bun.spawnSync(["readlink", "/proc/self/ns/pid"]).stdout.toString().trim();
  return { procStart: `${boot}:${ticks}`, pidNs: Number(/^pid:\[(\d+)\]$/.exec(link)?.[1]) };
}
const scratch = (prefix: string) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
};

test("the clock: a due entry gets one more look, then one every 15 s, so it neither spins nor waits minutes", () => {
  let clock = 0;
  const delay = createWakeRetryClock(() => clock);
  const entry = { at: 0 };
  expect(delay([])).toBeNull();
  expect(delay([[{}, 5_000]])).toBe(5_010);
  expect(delay([[entry, entry.at]])).toBe(10);
  expect(delay([[entry, entry.at]])).toBe(WAKE_STUCK_LOOK_MS + 10);
  // Asked again before that wait is over (another sweep ran): the wait stands.
  clock = 1_000;
  expect(delay([[entry, entry.at]])).toBe(WAKE_STUCK_LOOK_MS - 990);
  // However long it stays stuck, the wait never grows.
  for (let n = 1; n <= 50; n++) {
    clock = n * WAKE_STUCK_LOOK_MS;
    expect(delay([[entry, entry.at]])).toBe(WAKE_STUCK_LOOK_MS + 10);
  }
  // A fresh item's own time still comes first.
  expect(delay([[entry, entry.at], [{}, clock + 2_000]])).toBe(2_010);
  // A new time for the item (a try that failed again) starts over.
  expect(delay([[{ at: clock }, clock]])).toBe(10);
});

test("Codex: a launched agent's retry its host leaves to a codex queue this machine lacks does not sweep in a loop, and goes at once when the host takes it", async () => {
  const root = scratch("codex-spin-");
  const store = InboxStore.open(join(root, "data"));
  const sweeps = countSweeps(store);
  const project = store.ensureProject({ name: "ledger", root });
  const session = crypto.randomUUID();
  let clock = Date.now();
  let answer: LaunchDelivery = { failed: "its machine is waking" };
  let tries = 0;
  const wake = createInboxCodexWake({
    store,
    environment: createAgentEnvironmentFor({ platform: "linux", homeDir: root, env: { HOME: root, PATH: "/usr/bin:/bin" } }),
    commandOf,
    deliver: async () => {
      tries++;
      return answer;
    },
    launched: () => true,
    extraClis: [],
    now: () => clock,
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const item = store.startPersonThread({ project_id: project.id, body: "Ship it.", to: { host: "codex", session }, idempotency_key: "k", thread_name: "t" }).message;
  await until("the first try", () => tries === 1);
  answer = "queue";
  clock += 31_000;
  await wake.sweep();
  await until("the retry", () => tries >= 2);
  expect(await sweepsWhileStuck(sweeps)).toBeLessThanOrEqual(3);
  expect(tries).toBeLessThanOrEqual(4);
  answer = "delivered";
  await wake.sweep();
  await until("delivered at once", () => !!store.message(item.id)!.delivery, 200);
});

test("Vibe: a retry still being handed over does not sweep in a loop, and is delivered as soon as the host takes it", async () => {
  const root = scratch("vibe-spin-");
  const store = InboxStore.open(root);
  const sweeps = countSweeps(store);
  const project = store.ensureProject({ name: "p", root });
  const session = "7c2d9e10-4b3a-4f6e-8d21-0a1b2c3d4e5f";
  let clock = Date.now();
  let answer: LaunchDelivery = { failed: "its machine is waking" };
  let tries = 0;
  let gate: Promise<void> = Promise.resolve();
  const wake = createInboxVibeWake({
    store,
    commandOf,
    deliver: async (_session, compose) => {
      tries++;
      await gate;
      if (!compose()) return "hold";
      return answer;
    },
    launched: () => new Set([session]),
    now: () => clock,
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const item = store.startPersonThread({ project_id: project.id, body: "Tidy the readme.", to: { host: "mistral-vibe", session }, idempotency_key: "k" }).message;
  await until("the first try", () => tries === 1);
  let free!: () => void;
  gate = new Promise((done) => (free = done));
  answer = "delivered";
  clock += 31_000;
  await wake.sweep();
  await until("the retry", () => tries === 2);
  expect(await sweepsWhileStuck(sweeps)).toBeLessThanOrEqual(3);
  free();
  await until("delivered at once", () => !!store.message(item.id)!.delivery, 200);
});

test("Antigravity: a retry while the App is closed does not sweep in a loop, and goes at once when a sweep finds the App again", async () => {
  const fake: FakeAgy = createFakeAgy();
  cleanup.push(() => fake.remove());
  const conversation = "6640fa39-c263-49df-b314-312ed85b242f";
  const token = "app-token-0123456789abcdef";
  const store = InboxStore.open(join(fake.root, "data", "inbox"));
  const sweeps = countSweeps(store);
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "antigravity", session: conversation, name: "Antigravity" }, body: "Ship the worker today?", wakes: true }).message;
  let clock = Date.now();
  const wake = createInboxAntigravityWake({
    store,
    environment: createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { PATH: "/usr/bin:/bin", HOME: fake.home } }),
    commandOf,
    log: () => {},
    appClients: [],
    waitCheckMs: 60_000,
    now: () => clock,
  });
  cleanup.push(() => wake.stop());
  // The App's server does not answer: the reply is tried again later.
  fake.server("localhost:57930", { up: false, token, product: "app", conversations: [conversation] });
  fake.hub("app", 57930, token);
  const reply = store.sendReply(asked.id, { words: "Yes.", idempotency_key: "k1" }).reply!;
  await wake.sweep();
  expect(fake.sends()).toHaveLength(0);
  // Then the App is closed (its hub file names a process that is gone) and the retry comes due.
  fake.hub("app", 57930, token, 2 ** 22 + 12345);
  clock += 31_000;
  await wake.sweep();
  expect(await sweepsWhileStuck(sweeps)).toBeLessThanOrEqual(3);
  fake.server("localhost:57930", { up: true, token, product: "app", conversations: [conversation] });
  fake.hub("app", 57930, token);
  await wake.sweep();
  expect(store.message(reply.id)!.delivery).toMatchObject({ host: "antigravity", session: conversation });
});

test("Qwen: a retry for a session that was closed does not sweep in a loop, and goes at once when a sweep finds it running again", async () => {
  if (process.platform === "win32") return;
  const fake: FakeAgents = createFakeAgents("qwen-spin-");
  cleanup.push(() => fake.remove());
  fake.install("qwen");
  const dataDir = join(fake.root, "data");
  const environment = createAgentEnvironmentFor({ platform: process.platform, homeDir: fake.home, env: fake.env });
  expect((await ensureQwenTrust(dataDir, environment)).kind).toBe("added");
  const session = "8e016be8-5b48-4c13-ad22-1f5326ae64ac";
  const sessions = join(fake.home, ".qwen", "sessions");
  const ipcPath = join(fake.root, "s.sock");
  const register = () => {
    mkdirSync(sessions, { recursive: true });
    writeFileSync(
      join(sessions, `${process.pid}.json`),
      JSON.stringify({ schemaVersion: 1, pid: process.pid, ...identity(), sessionId: session, cwd: fake.root, name: "ledger", startedAt: Date.now(), qwenVersion: "0.26.2", kind: "tui", ipcPath, ipcToken: "c0ffee".padEnd(64, "0") }),
    );
  };
  const store = InboxStore.open(join(dataDir, "inbox"));
  const sweeps = countSweeps(store);
  const project = store.ensureProject({ name: "ledger", root: fake.root });
  const asked = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "qwen", session, name: "Qwen" }, body: "Ship it?", wakes: true }).message;
  let clock = Date.now();
  const wake = createInboxQwenWake({ store, environment, dataDir, commandOf, now: () => clock, receiptTimeoutMs: 60_000, comebackMs: 60_000, log: () => {} });
  cleanup.push(() => wake.stop());
  // The session's socket is not there: the reply is tried again later.
  register();
  const reply = store.sendReply(asked.id, { words: "Yes.", idempotency_key: "k1" }).reply!;
  await wake.sweep();
  // Then the session is closed, and the retry comes due.
  rmSync(sessions, { recursive: true, force: true });
  clock += 31_000;
  await wake.sweep();
  expect(await sweepsWhileStuck(sweeps)).toBeLessThanOrEqual(3);
  const frames: string[] = [];
  const listening: Server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => frames.push(chunk));
    socket.on("end", () => socket.end());
  });
  cleanup.push(() => listening.close());
  await new Promise<void>((done) => listening.listen(ipcPath, () => done()));
  register();
  await wake.sweep();
  await until("sent at once", () => frames.join("").includes(reply.id), 1_000);
});
