/**
 * A thousand Codex agents on boat in one Inbox, under one coordinator, through the real launch engine and Codex wake,
 * on the fake boat with its in-memory Codex (tests/helpers/fake-boat.ts `codex`). What it guards is what an agent on
 * boat costs as their number grows:
 *
 * - an idle agent costs no request, no timer and no work in the Inbox's sweeps;
 * - a working one costs the same whether it is one of 10 or of 1,000 (requests a minute, its share of a sweep);
 * - starts never wait behind a number someone picked, only behind boat's own 429;
 * - after each storm (all finishing at once, a reply to each at once, every connection dropping, boat answering 429,
 *   an Inbox restart in the middle) every agent is back, no message is lost or doubled, and no machine is left the
 *   Inbox doesn't know of.
 *
 * `BOAT_SCALE=10,100,1000 bun test packages/server/inbox-launch-boat-scale.test.ts` prints the whole table
 * (boat-reports/boat-scale.md); without it, the guard runs at 1,000.
 *
 * Time on boat's side runs 60 times faster here (`wait`): its minute is a second.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { fakeBoat, FAKE_BOAT_KEY } from "../../tests/helpers/fake-boat";
import { installFakeCodexLaunch } from "../../tests/helpers/fake-codex-launch";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { boatFleet, type BoatFleet } from "./inbox-boat-fleet";
import { boatStreams, type BoatStreams } from "./inbox-boat-streams";
import { createInboxCodexWake } from "./inbox-codex-wake";
import { createInboxCoordinators } from "./inbox-coordinators";
import { createInboxLaunch } from "./inbox-launch";
import { createLaunchBoat } from "./inbox-launch-boat";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const SCALE = 60;
const wait = (ms: number) => Bun.sleep(Math.max(1, ms / SCALE));

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
  if (process.env.BOAT_DEBUG) console.log(new Date().toISOString(), "until", what);
  for (const end = Date.now() + ms; ; await Bun.sleep(25)) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

/** Every timer made from here on and still alive, by where it was made. */
function timerCount() {
  const live = new Map<unknown, string>();
  const real = { setTimeout, setInterval, clearTimeout, clearInterval };
  const where = () => (new Error().stack ?? "").split("\n").slice(3, 4).join("").trim().replace(/^at /, "").replace(/.*\/(packages|tests)\//, "$1/");
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
    const t: unknown = real.setTimeout((...b: unknown[]) => (live.delete(t), fn(...b)), ms, ...a);
    live.set(t, where());
    return t;
  }) as typeof setTimeout;
  globalThis.setInterval = ((fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
    const t = real.setInterval(fn, ms, ...a);
    live.set(t, `${where()} (interval)`);
    return t;
  }) as typeof setInterval;
  globalThis.clearTimeout = ((t: Parameters<typeof clearTimeout>[0]) => (live.delete(t), real.clearTimeout(t))) as typeof clearTimeout;
  globalThis.clearInterval = ((t: Parameters<typeof clearInterval>[0]) => (live.delete(t), real.clearInterval(t))) as typeof clearInterval;
  cleanup.push(() => void Object.assign(globalThis, real));
  return {
    count: () => live.size,
    /** The places with the most timers alive. */
    top: () => [...[...live.values()].reduce((m, w) => m.set(w, (m.get(w) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]).slice(0, 4),
  };
}

/** The longest the event loop was held, from now until `stop`. */
function loopWatch() {
  let worst = 0;
  let last = performance.now();
  const t = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last - 10);
    last = now;
  }, 10);
  return {
    reset: () => ((worst = 0), (last = performance.now())),
    worst: () => Math.round(worst),
    stop: () => clearInterval(t),
  };
}

async function heapMb(): Promise<number> {
  Bun.gc(true);
  return Math.round(process.memoryUsage().heapUsed / 1e6);
}

/** One Inbox with `n` Codex launches on the fake boat, all started together under one coordinator. */
async function inbox(n: number, delay?: (method: string, path: string) => number) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "launch-boat-scale-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const [home, dataDir, folder] = ["home", "data", "project"].map((name) => join(root, name)) as [string, string, string];
  for (const dir of [join(home, ".codex"), dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, ".codex", "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  cleanup.push(() => void (before === undefined ? delete process.env.PLANNOTATOR_DATA_DIR : (process.env.PLANNOTATOR_DATA_DIR = before)));
  // Only for this computer's checks before a start: no agent runs here.
  const local = installFakeCodexLaunch(join(root, "fake"));
  const path = `${local.bin}:/usr/bin:/bin`;
  const boat = await fakeBoat({ path, codex: {}, delay });
  cleanup.push(boat.stop);
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "project", root: folder });
  const coordinators = createInboxCoordinators(dataDir);
  const coordinator = coordinators.make({ thread_id: "msg_coordinator_chat", name: "Fleet" });

  let changes = 0;
  const engine = () => {
    const streams: BoatStreams = boatStreams(FAKE_BOAT_KEY, { origin: boat.origin });
    const fleet: BoatFleet = boatFleet(FAKE_BOAT_KEY, boat.fetch, { wait, journal: join(dataDir, "boat-fleet.json") });
    const launch = createInboxLaunch({
      store,
      live: { runStateOf: () => null },
      dataDir,
      serverSession: "srv",
      homeDir: home,
      platform: process.platform,
      loginEnv: async () => ({ HOME: home, PATH: path, CODEX_HOME: join(home, ".codex") }),
      ownEnv: () => ({ HOME: home, PATH: path }),
      installDirs: [],
      displayFolder: (p) => p,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status = 200) => Response.json(body, { status }),
      onChange: () => void changes++,
      log: () => {},
      selfCommand: ["plannotator"],
      boat: (launchDir) => createLaunchBoat({ calls: { key: FAKE_BOAT_KEY, fetch: boat.fetch, streams, wait }, fleet, launchDir, home: (id) => boat.machines.get(id)!.home }),
    });
    const wake = createInboxCodexWake({
      store,
      environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: path } }),
      commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: "" }),
      deliver: (session, text, item) => launch.deliver("codex", session, text, item),
      launched: (session) => launch.launched("codex", session),
      extraClis: [],
      log: () => {},
    });
    // The Inbox's delivery watch: one look a second at every launch, as inbox.ts runs it, and the Codex wake with it.
    const look = () => (launch.sweep(true), void wake.sweep());
    const watch = setInterval(look, 1_000);
    const stop = () => (clearInterval(watch), wake.stop(), launch.stop(), streams.close(), fleet.close());
    return { launch, wake, streams, fleet, look, stop };
  };
  let now = engine();
  cleanup.push(() => now.stop());

  const loop = loopWatch();
  cleanup.push(loop.stop);
  const target = now.launch.target({ launch: { agent: "codex", project_id: project.id } })!;
  const threads: { id: string; sentAt: number }[] = [];
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    const words = `Task ${i}.`;
    const prepared = await now.launch.prepare(target, { name: `Task ${i}`, body: words, resolveProject: async () => project });
    const first = store.startPersonThread({ project_id: project.id, body: words, to: prepared.to, idempotency_key: `task-${i}`, thread_name: `Task ${i}`, launch: { ...prepared.launch, boat: true } }).message;
    coordinators.add(coordinator.id, { thread_id: first.id, how: "started", from_message_id: null });
    threads.push({ id: first.id, sentAt: 0 });
  }
  const prepareMs = performance.now() - t0;
  // Send, all together.
  if (process.env.BOAT_PROFILE) require("bun:jsc").startSamplingProfiler();
  loop.reset();
  for (const t of threads) {
    t.sentAt = performance.now();
    now.launch.begin(store.message(t.id)!);
  }
  const turnsOf = (text: string) => boat.codex.turns().filter((t) => t.text.includes(text));
  return {
    n,
    store,
    boat,
    threads,
    loop,
    prepareMs,
    changes: () => changes,
    engine: () => now,
    restart() {
      now.stop();
      now = engine();
    },
    turnsOf,
    /** The launch's machine on boat, as the launch keeps it. */
    machines: () => new Set(readdirSync(join(dataDir, "inbox", "launch")).flatMap((id) => {
      try {
        return [(JSON.parse(readFileSync(join(dataDir, "inbox", "launch", id, "boat.json"), "utf8")) as { machine: string }).machine];
      } catch {
        return [];
      }
    })),
    runs: async () => Promise.all(threads.map((t) => now.launch.runOf(t.id))),
    /** A reply to every thread in `which`, at once; each must reach its agent once. */
    replyAll(words: string, which = threads) {
      for (const [i, t] of which.entries()) store.sendReply(t.id, { idempotency_key: `${words}-${i}`, words: `${words} ${i}.` });
      now.look();
    },
  };
}

type Inbox = Awaited<ReturnType<typeof inbox>>;

/** Requests boat gets in `ms` while nothing changes, as a minute's worth. */
async function perMinute(t: Inbox, ms: number): Promise<number> {
  const from = t.boat.calls.length;
  await Bun.sleep(ms);
  return Math.round(((t.boat.calls.length - from) * 60_000) / ms);
}

const ms = (start: number) => Math.round(performance.now() - start);
const pct = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0);
};

/** Every reply in `words` reached its agent exactly once. */
function eachOnce(t: Inbox, words: string, which = t.threads): { lost: number; doubled: number } {
  const counts = new Map<string, number>();
  for (const turn of t.boat.codex.turns()) {
    const found = new RegExp(`${words} (\\d+)\\.`, "g");
    for (const m of turn.text.matchAll(found)) counts.set(m[1]!, (counts.get(m[1]!) ?? 0) + 1);
  }
  let lost = 0;
  let doubled = 0;
  for (let i = 0; i < which.length; i++) {
    const c = counts.get(String(i)) ?? 0;
    if (c === 0) lost++;
    if (c > 1) doubled++;
  }
  return { lost, doubled };
}

const allIdle = async (t: Inbox) => (await t.runs()).every((run) => run === null);

/** The whole measurement at `n`: what the report's table holds. */
async function measure(n: number, timers: ReturnType<typeof timerCount>) {
  const out: Record<string, unknown> = { n };
  const heap0 = await heapMb();
  // boat's own time to answer: a create a second, any other call 50 ms.
  const t = await inbox(n, (method, path) => (method === "POST" && path === "/sandboxes" ? 1_000 : 50));
  out.prepare_ms = Math.round(t.prepareMs);
  // Send to the turn running, all started together.
  await until(`${n} turns running`, () => t.boat.codex.working() === n, 120_000);
  const started = t.threads.map((th, i) => (t.turnsOf(`Task ${i}.`)[0]?.at ?? 0) - (performance.timeOrigin + th.sentAt));
  out.send_to_turn_p50_ms = pct(started, 50);
  out.send_to_turn_max_ms = pct(started, 100);
  out.loop_blocked_start_ms = t.loop.worst();
  out.calls_to_start_all = t.boat.calls.length;
  // `BOAT_PROFILE=1 BOAT_ONLY=start`: where the starts spend their time (JSC's sampling profiler).
  if (process.env.BOAT_PROFILE) {
    // The functions most often on top of the stack while they started.
    type Frame = { name: string; sourceURL?: string; line?: number };
    const { traces } = require("bun:jsc").samplingProfilerStackTraces() as { traces: { frames: Frame[] }[] };
    const self = new Map<string, number>();
    const total = new Map<string, number>();
    const where = (f: Frame) => `${f.name} ${(f.sourceURL ?? "").replace(/.*\/(packages|tests|node_modules)\//, "$1/")}:${f.line ?? 0}`;
    for (const { frames } of traces) {
      if (frames[0]) self.set(where(frames[0]), (self.get(where(frames[0])) ?? 0) + 1);
      for (const f of new Set(frames.map(where))) total.set(f, (total.get(f) ?? 0) + 1);
    }
    console.log(traces.length, "samples; self:");
    for (const [f, c] of [...self].sort((x, y) => y[1] - x[1]).slice(0, 20)) console.log(" ", c, f);
    console.log("total:");
    for (const [f, c] of [...total].sort((x, y) => y[1] - x[1]).slice(0, 40)) console.log(" ", c, f);
  }
  if (process.env.BOAT_ONLY === "start") return out;

  // All working.
  await Bun.sleep(1_500);
  out.heap_mb_working = (await heapMb()) - heap0;
  out.rss_mb_working = Math.round(process.memoryUsage().rss / 1e6);
  if (process.env.BOAT_HEAP) {
    const { objectTypeCounts } = require("bun:jsc").heapStats() as { objectTypeCounts: Record<string, number> };
    const stats = require("bun:jsc").heapStats();
    console.log(JSON.stringify({ heapSize: stats.heapSize, extra: stats.extraMemorySize, objects: stats.objectCount, mem: process.memoryUsage() }));
    console.log(JSON.stringify(Object.entries(objectTypeCounts).sort((a, b) => b[1] - a[1]).slice(0, 12)));
  }
  out.connections_working = t.boat.connections();
  out.streams_working = t.boat.openStreams();
  t.loop.reset();
  out.requests_min_working = await perMinute(t, 5_000);
  out.loop_blocked_working_ms = t.loop.worst();
  out.timers_working = timers.count();
  const list = performance.now();
  t.engine().launch.agents();
  const decorate = t.engine().launch.rowDecorator();
  for (const th of t.threads) decorate({ thread_id: th.id } as never);
  out.list_read_ms = ms(list);
  const one = performance.now();
  await t.engine().launch.runOf(t.threads[0]!.id);
  t.store.threadMessageIds(t.threads[0]!.id).map((id) => t.store.message(id));
  out.thread_read_ms = ms(one);
  const sweep = performance.now();
  t.engine().launch.sweep(true);
  await t.engine().wake.sweep();
  out.sweep_ms = ms(sweep);

  // All finishing at once.
  t.loop.reset();
  const finish = performance.now();
  t.boat.codex.finish();
  await until("all idle", () => allIdle(t), 120_000);
  await until("all left to sleep", () => [...t.boat.machines.values()].every((m) => m.ttlSeconds === 600), 120_000);
  out.all_finish_ms = ms(finish);
  out.loop_blocked_finish_ms = t.loop.worst();

  // All idle.
  await Bun.sleep(1_000);
  out.heap_mb_idle = (await heapMb()) - heap0;
  out.rss_mb_idle = Math.round(process.memoryUsage().rss / 1e6);
  out.connections_idle = t.boat.connections();
  out.streams_idle = t.boat.openStreams();
  t.loop.reset();
  out.requests_min_idle = await perMinute(t, 5_000);
  out.loop_blocked_idle_ms = t.loop.worst();
  out.timers_idle = timers.count();
  out.timers_idle_top = timers.top();

  // 100 (a tenth at 10 and 100) work, the rest idle.
  const some = t.threads.slice(0, Math.min(100, Math.ceil(n / 10)));
  t.replyAll("Some", some);
  await until("some working", () => t.boat.codex.working() === some.length, 120_000);
  await Bun.sleep(1_000);
  out.requests_min_some = await perMinute(t, 5_000);
  out.timers_some = timers.count();
  t.boat.codex.finish();
  await until("all idle again", () => allIdle(t), 120_000);

  // A reply to each, at once.
  t.loop.reset();
  const replies = performance.now();
  t.replyAll("Again");
  await until("every reply taken", () => eachOnce(t, "Again").lost === 0, 120_000);
  out.replies_all_ms = ms(replies);
  out.loop_blocked_replies_ms = t.loop.worst();
  out.replies_all = eachOnce(t, "Again");

  // Every connection drops while all work; then all finish.
  t.boat.drop();
  await Bun.sleep(500);
  t.boat.codex.finish();
  const dropped = performance.now();
  if (process.env.BOAT_DEBUG) {
    const iv = setInterval(async () => {
      const states = (await t.runs()).reduce((m, r) => m.set(`${r?.state ?? null}${r?.cause ? `:${r.cause.slice(0, 40)}` : ""}`, (m.get(`${r?.state ?? null}`) ?? 0) + 1), new Map<string, number>());
      console.log("drop", ms(dropped), JSON.stringify([...states]), "working", t.boat.codex.working(), "streams", t.boat.openStreams());
    }, 2_000);
    cleanup.push(() => clearInterval(iv));
    void until("drop debug end", () => allIdle(t), 120_000).then(() => clearInterval(iv), () => clearInterval(iv));
  }
  await until("all idle after the drop", () => allIdle(t), 120_000);
  out.drop_back_ms = ms(dropped);

  // boat answers 429 for a minute while a reply goes to each.
  const busy = performance.now();
  t.boat.busy(60_000 / SCALE, 60);
  t.replyAll("Busy");
  await until("every reply through the 429s", () => eachOnce(t, "Busy").lost === 0, 120_000);
  out.busy_back_ms = ms(busy);
  out.busy = eachOnce(t, "Busy");

  // The Inbox restarts with all of them working.
  t.restart();
  t.boat.codex.finish();
  const restarted = performance.now();
  await until("all read again after the restart", async () => (await t.runs()).every((run) => run === null || run.state === "stopped"), 120_000);
  t.replyAll("After");
  await until("every reply after the restart", () => eachOnce(t, "After").lost === 0, 120_000);
  out.restart_back_ms = ms(restarted);
  out.after_restart = eachOnce(t, "After");
  const known = t.machines();
  out.machines_unknown = [...t.boat.machines.keys()].filter((id) => !known.has(id)).length;
  out.machines = t.boat.machines.size;
  return out;
}

const asked = process.env.BOAT_SCALE;

test.skipIf(!asked)("the table: 10, 100 and 1,000 on boat", async () => {
  const timers = timerCount();
  for (const n of asked!.split(",").map(Number)) {
    const row = await measure(n, timers);
    console.log(JSON.stringify(row));
    for (const undo of cleanup.splice(1).reverse()) await undo();
  }
}, 1_800_000);


/**
 * The guard, at 1,000: starts that wait only on boat, replies that go side by side, an idle fleet that costs nothing,
 * and every reply once after the connections drop and after a restart, with no machine the Inbox doesn't know of.
 */
test.skipIf(!!asked)("1,000 agents on boat: what one costs does not grow with the others", async () => {
  const timers = timerCount();
  const n = 1_000;
  // boat takes a second to answer a create and 50 ms for anything else.
  const t = await inbox(n, (method, path) => (method === "POST" && path === "/sandboxes" ? 1_000 : 50));
  // Eight at a time, a thousand creates of a second each took two minutes; side by side they take seconds.
  const sent = performance.now();
  await until("every turn running", () => t.boat.codex.working() === n, 60_000);
  expect(performance.now() - sent).toBeLessThan(20_000);
  expect(t.boat.connections()).toBeLessThanOrEqual(Math.ceil(n / 100) + 1);

  t.boat.codex.finish();
  await until("all idle", () => allIdle(t), 60_000);
  await until("all left to sleep", () => [...t.boat.machines.values()].every((m) => m.ttlSeconds === 600), 60_000);
  // Idle: no request, and the timers are the Inbox's few, not one an agent.
  await Bun.sleep(500);
  expect(await perMinute(t, 3_000)).toBe(0);
  // Named by where they were made, so a failure says whose they are.
  if (timers.count() >= 10) throw new Error(`${timers.count()} timers alive while all are idle: ${JSON.stringify(timers.top())}`);

  // A reply to each at once: one after another at 50 ms a call they took minutes.
  const replies = performance.now();
  t.replyAll("Again");
  await until("every reply taken", () => eachOnce(t, "Again").lost === 0, 60_000);
  expect(performance.now() - replies).toBeLessThan(20_000);
  expect(eachOnce(t, "Again")).toEqual({ lost: 0, doubled: 0 });

  // Every connection drops while all work.
  t.boat.drop();
  await Bun.sleep(300);
  t.boat.codex.finish();
  await until("all idle after the drop", () => allIdle(t), 60_000);

  // The Inbox restarts; each reply after it goes once, to the machine the launch keeps.
  t.restart();
  await until("read again after the restart", async () => (await t.runs()).every((run) => run === null || run.state === "stopped"), 120_000);
  t.replyAll("After");
  await until("every reply after the restart", () => eachOnce(t, "After").lost === 0, 60_000);
  expect(eachOnce(t, "After")).toEqual({ lost: 0, doubled: 0 });
  const known = t.machines();
  expect(t.boat.machines.size).toBe(n);
  expect([...t.boat.machines.keys()].filter((id) => !known.has(id))).toEqual([]);
}, 600_000);
