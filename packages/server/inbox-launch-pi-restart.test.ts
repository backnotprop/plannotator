/**
 * An Inbox restart (or update, or crash) during a turn of Pi or Oh My Pi: `pi --mode rpc` runs on the Inbox's stdio, so
 * the restart ends it mid-turn. The next Inbox reopens the session by itself and tells it to go on, once, as for every
 * ACP agent (inbox-launch-acp-restart.test.ts): the cut turn's own words are never sent again, an ended turn is not run
 * again, a session the person stopped or opened in Terminal stays theirs, a pickup is never picked up again by itself,
 * a failed pickup is not tried again by a later start, the session never reopens while the process the record names
 * still runs, and Windows keeps the reply. Against the fake `pi` and `omp` (tests/helpers/fake-pi, fake-omp), never
 * the real ones; the real launch engine; a small bridge stands in for the Inbox's. No Inbox server is started.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeOmp } from "../../tests/helpers/fake-omp";
import { installFakePi, type FakePiConfig } from "../../tests/helpers/fake-pi";
import { stubBridge } from "../../tests/helpers/stub-bridge";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { createInboxLaunch } from "./inbox-launch";
import "../../tests/helpers/real-process-timeout";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
});

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(25);
  }
}

type Agent = "pi" | "oh-my-pi";
const AGENTS: Agent[] = ["pi", "oh-my-pi"];

function setup(agent: Agent, options: { full?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-pi-restart-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const dataDir = join(root, "data");
  const folder = join(root, "harbor");
  for (const dir of [home, bin, dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true, ...(options.full ? { fullPermissions: true } : {}) } }));
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  cleanup.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
  });
  const base: FakePiConfig = { workMs: 200 };
  const pi = installFakePi({ bin, state: join(root, "fake-pi"), home, config: base });
  const omp = agent === "oh-my-pi" ? installFakeOmp({ bin, state: join(root, "fake-omp"), home, config: base }) : null;
  const fake = omp ?? pi;
  cleanup.push(() => void pi.stopAll());
  if (omp) cleanup.push(() => void omp.stopAll());
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const bridge = stubBridge(dataDir, store);
  cleanup.push(() => bridge.stop());
  const path = `${bin}:/usr/bin:/bin`;
  const clock = { ahead: 0 };

  /** One Inbox run: the launch engine, on the same data dir as the runs before it. */
  const inbox = (platform: NodeJS.Platform = process.platform) => {
    const launch = createInboxLaunch({
      store,
      live: { runStateOf: (session) => bridge.runStateOf(session) },
      dataDir,
      serverSession: "srv",
      homeDir: home,
      platform,
      loginEnv: async () => ({ HOME: home, PATH: path, PLANNOTATOR_TEST_SANDBOX: "1" }),
      ownEnv: () => ({ HOME: home, PATH: path }),
      installDirs: [],
      displayFolder: (p) => p,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status = 200) => Response.json(body, { status }),
      onChange: () => {},
      log: () => {},
      selfCommand: ["plannotator"],
      now: () => Date.now() + clock.ahead,
    });
    let down = false;
    /** The Inbox exits (a restart or an update): its agents end with it. */
    const exit = async () => {
      if (down) return;
      down = true;
      await launch.stop();
      for (const start of fake.starts()) await until("the agent ended with the Inbox", () => !fake.alive(start.pid));
    };
    cleanup.push(() => exit());
    const press = (launchId: string, action: "stop" | "open") => {
      const at = `/api/inbox/launch/${launchId}/${action}`;
      return launch.route(new Request(`http://127.0.0.1${at}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), at, "local").then((response) => response!.status);
    };
    /** The person's reply, driven in as the Inbox's sweeps would; resolves once the agent took it. */
    const reply = async (rootId: string, words: string) => {
      const id = store.sendReply(rootId, { words, idempotency_key: words }).reply!.id;
      await until(`"${words}" went in`, () => {
        clock.ahead += 31_000;
        launch.sweep(true);
        return fake.delivered().includes(id);
      }, 20_000);
      return id;
    };
    return { launch, exit, press, reply };
  };

  const first = inbox();
  const recordOf = (launchId: string) => join(store.dir, "launch", launchId, "acp-turn.json");
  /** A new session that answered its first turn (Oh My Pi keeps a session only from its first answer on). */
  const send = async (body: string) => {
    const target = first.launch.target({ launch: { agent, project_id: project.id } })!;
    const prepared = await first.launch.prepare(target, { name: body, body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: body, launch: prepared.launch }).message;
    first.launch.begin(message);
    const ref = await until("the session", () => store.message(message.id)!.launch!.session_ref);
    await until("its first turn", () => fake.delivered().includes(message.id));
    await Bun.sleep(600);
    return { root: message, ref, launchId: message.launch!.id, record: recordOf(message.launch!.id) };
  };
  /** A turn of it that runs until the process ends. */
  const cut = async (one: Awaited<ReturnType<typeof send>>, words: string) => {
    fake.configure({ ...base, hold: true });
    await first.reply(one.root.id, words);
    await until("the turn's record", () => existsSync(one.record));
  };
  const turnsOf = (ref: string) => fake.turns().filter((turn) => turn.sessionId === ref).map((turn) => turn.text);
  const goOns = (ref: string) => turnsOf(ref).filter((text) => text === RESTART_WORDS).length;
  const sent = (words: string) => fake.turns().filter((turn) => turn.text.includes(words)).length;
  /** The processes started on the session after its first. */
  const resumesOf = (ref: string) => fake.starts().filter((start) => start.argv.includes(ref)).length - (agent === "pi" ? 1 : 0);
  const pidOf = (words: string) => fake.turns().find((turn) => turn.text.includes(words))!.pid;
  /** A process the record names that still runs (as the last Inbox's agent would, had it not ended yet). */
  const linger = (one: { record: string }) => {
    const left = JSON.parse(readFileSync(one.record, "utf8"));
    const startedAt = Date.now();
    const old = Bun.spawn(["sleep", "60"], { stdout: "ignore", stderr: "ignore" });
    cleanup.push(() => old.kill("SIGKILL")); // inbox-guard: own child (a sleep)
    writeFileSync(one.record, JSON.stringify({ ...left, pid: old.pid, startedAt }));
    const gone = { at: 0 };
    void old.exited.then(() => (gone.at = Date.now()));
    return { old, gone };
  };
  return { bin, store, fake, first, inbox, send, cut, turnsOf, goOns, sent, resumesOf, pidOf, linger, clock, set: (config: FakePiConfig) => fake.configure({ ...base, ...config }) };
}

describe("an Inbox restart during a Pi turn", () => {
  for (const agent of AGENTS) {
    test(`${agent}: the cut turn goes on in the next Inbox, once, before a reply that waited; an ended turn and a stopped session start nothing`, async () => {
      const t = setup(agent);
      const done = await t.send("Short job.");
      const one = await t.send("Cut job.");
      const stopped = await t.send("Stopped job.");
      await t.cut(one, "Cut SLOW work.");
      await t.cut(stopped, "Stopped SLOW work.");
      expect(existsSync(done.record)).toBe(false);
      expect(await t.first.press(stopped.launchId, "stop")).toBe(200);

      await t.first.exit();
      t.set({});
      const waiting = t.store.sendReply(one.root.id, { words: "Also check the docs.", idempotency_key: "docs" }).reply!.id;
      const second = t.inbox();
      await until("the cut session went on, then the reply", () => t.fake.delivered().includes(waiting), 20_000);
      const order = t.turnsOf(one.ref);
      expect(order.indexOf(RESTART_WORDS)).toBeGreaterThanOrEqual(0);
      expect(order.indexOf(RESTART_WORDS)).toBeLessThan(order.indexOf("Also check the docs."));
      expect(t.resumesOf(one.ref)).toBe(1);
      expect(t.sent("Cut SLOW work.")).toBe(1);
      await Bun.sleep(800);
      expect([t.goOns(one.ref), t.sent("Also check the docs.")]).toEqual([1, 1]);
      for (const other of [done, stopped]) {
        expect(t.resumesOf(other.ref)).toBe(0);
        expect(t.goOns(other.ref)).toBe(0);
      }

      const starts = t.fake.starts().length;
      await second.exit();
      t.inbox();
      await Bun.sleep(1_000);
      expect(t.fake.starts()).toHaveLength(starts);
      expect(t.goOns(one.ref)).toBe(1);
    }, 60_000);

    test(`${agent}: a crash (no close): the turn goes on once, though the process that ran it is gone`, async () => {
      const t = setup(agent);
      const one = await t.send("Cut job.");
      await t.cut(one, "Cut SLOW work.");
      const left = readFileSync(one.record, "utf8");
      const pid = t.pidOf("Cut SLOW work.");
      process.kill(pid, "SIGKILL"); // inbox-guard: own child (the fake pi)
      await until("the agent died", () => !t.fake.alive(pid));
      await t.first.exit();
      writeFileSync(one.record, left);
      t.set({});
      const second = t.inbox();
      await until("it went on", () => t.goOns(one.ref) === 1);
      await Bun.sleep(500);
      await second.exit();
      t.inbox();
      await Bun.sleep(1_000);
      expect([t.resumesOf(one.ref), t.goOns(one.ref)]).toEqual([1, 1]);
    }, 60_000);

    test(`${agent}: two restarts in a row and a crash loop: the pickup's own turn, cut again, is not picked up by itself; the person's reply continues it`, async () => {
      const t = setup(agent);
      const one = await t.send("Cut job.");
      await t.cut(one, "Cut SLOW work.");
      await t.first.exit();
      // The pickup's turn runs long, and that Inbox goes too.
      t.set({ hold: true });
      const second = t.inbox();
      await until("it went on", () => t.goOns(one.ref) === 1);
      await until("the pickup's turn on record", () => existsSync(join(t.store.dir, "launch", one.launchId, "acp-turn.json")));
      await second.exit();
      t.set({});
      const third = t.inbox();
      await Bun.sleep(1_500);
      expect([t.resumesOf(one.ref), t.goOns(one.ref)]).toEqual([1, 1]);
      await third.reply(one.root.id, "Carry on.");
      expect([t.resumesOf(one.ref), t.goOns(one.ref), t.sent("Carry on.")]).toEqual([2, 1, 1]);
    }, 60_000);
  }

  test("a failed pickup is not tried again by a later start; the person's reply in that run still continues it, after the go-on", async () => {
    const t = setup("pi");
    const one = await t.send("Cut job.");
    await t.cut(one, "Cut SLOW work.");
    await t.first.exit();
    t.set({});
    t.fake.setInstalled(false);
    const second = t.inbox();
    await Bun.sleep(1_500);
    expect([t.resumesOf(one.ref), t.goOns(one.ref)]).toEqual([0, 0]);
    t.fake.setInstalled(true);
    await second.reply(one.root.id, "Carry on.");
    const order = t.turnsOf(one.ref);
    expect(order.indexOf(RESTART_WORDS)).toBeGreaterThanOrEqual(0);
    expect(order.indexOf(RESTART_WORDS)).toBeLessThan(order.indexOf("Carry on."));
    await Bun.sleep(800);
    await second.exit();
    t.inbox();
    await Bun.sleep(1_500);
    expect([t.resumesOf(one.ref), t.goOns(one.ref)]).toEqual([1, 1]);
  }, 60_000);

  test("the pickup waits for the process the record names to end, and ends one that does not, before the session reopens", async () => {
    const t = setup("pi");
    const one = await t.send("Cut job.");
    await t.cut(one, "Cut SLOW work.");
    await t.first.exit();
    const { old, gone } = t.linger(one);
    t.set({});
    t.inbox();
    await until("it went on", () => t.goOns(one.ref) === 1, 15_000);
    expect(old.signalCode).toBe("SIGTERM");
    const reopened = t.fake.starts().filter((start) => start.argv.includes(one.ref)).at(-1)!;
    expect(gone.at).toBeGreaterThan(0);
    expect(reopened.at).toBeGreaterThanOrEqual(gone.at);
  }, 60_000);

  test("Open in Terminal and Stop during \"Starting … again\": nothing reopens, nothing is said, now or after a restart (while another cut one goes on)", async () => {
    const t = setup("pi");
    const opened = await t.send("Opened job.");
    const stopped = await t.send("Stopped job.");
    const other = await t.send("Other job.");
    for (const one of [opened, stopped, other]) await t.cut(one, `${one.root.body} SLOW work.`);
    await t.first.exit();
    for (const one of [opened, stopped]) t.linger(one);
    t.set({});
    const second = t.inbox();
    await Bun.sleep(300);
    expect(await second.press(opened.launchId, "open")).toBe(200);
    expect(await second.press(stopped.launchId, "stop")).toBe(200);
    await until("the other one went on", () => t.goOns(other.ref) === 1, 15_000);
    await Bun.sleep(2_500);
    for (const one of [opened, stopped]) expect([t.resumesOf(one.ref), t.goOns(one.ref)]).toEqual([0, 0]);
    await second.exit();
    t.inbox();
    await Bun.sleep(1_500);
    for (const one of [opened, stopped]) expect([t.resumesOf(one.ref), t.goOns(one.ref)]).toEqual([0, 0]);
  }, 60_000);

  test("Oh My Pi: the saved permission mode is kept: the pickup reopens the session with the flags it started with", async () => {
    const t = setup("oh-my-pi", { full: true });
    const one = await t.send("Cut job.");
    expect(t.store.message(one.root.id)!.launch!.full_permissions).toBe(true);
    await t.cut(one, "Cut SLOW work.");
    await t.first.exit();
    t.set({});
    t.inbox();
    await until("it went on", () => t.goOns(one.ref) === 1, 15_000);
    const flags = (argv: string[]) => argv.filter((arg) => arg === "--approval-mode" || arg === "yolo");
    const [start, again] = [t.fake.starts()[0]!, t.fake.starts().filter((s) => s.argv.includes(one.ref)).at(-1)!];
    expect(flags(start.argv)).toEqual(["--approval-mode", "yolo"]);
    expect(flags(again.argv)).toEqual(flags(start.argv));
  }, 60_000);

  test("Windows: no pickup (the old process cannot be waited for); the person's reply continues it, and no later start picks it up", async () => {
    const t = setup("pi");
    const one = await t.send("Cut job.");
    await t.cut(one, "Cut SLOW work.");
    const starts = t.fake.starts().length;
    await t.first.exit();
    t.set({});
    const second = t.inbox("win32");
    await Bun.sleep(1_500);
    expect([t.fake.starts().length, t.goOns(one.ref)]).toEqual([starts, 0]);
    expect((await second.launch.runOf(one.root.id))?.state).not.toBe("failed");
    await second.exit();
    t.inbox();
    await Bun.sleep(1_500);
    expect([t.fake.starts().length, t.goOns(one.ref)]).toEqual([starts, 0]);
  }, 60_000);
});

describe("a Pi pickup, with Pi's own start order", () => {
  for (const agent of AGENTS) {
    test(`${agent}: the extension's first poll wins: the waiting reply and the go-on each go in once`, async () => {
      const t = setup(agent);
      const one = await t.send("Cut job.");
      await t.cut(one, "Cut SLOW work.");
      await t.first.exit();
      t.set({ pollFirst: true });
      const waiting = t.store.sendReply(one.root.id, { words: "Also check the docs.", idempotency_key: "docs" }).reply!.id;
      const second = t.inbox();
      await until("the reply and the go-on went in", () => t.fake.delivered().includes(waiting) && t.goOns(one.ref) === 1, 20_000);
      const order = t.turnsOf(one.ref);
      expect(order.indexOf("Also check the docs.")).toBeGreaterThanOrEqual(0);
      expect(order.indexOf("Also check the docs.")).toBeLessThan(order.indexOf(RESTART_WORDS));
      await Bun.sleep(800);
      expect([t.goOns(one.ref), t.sent("Also check the docs."), t.resumesOf(one.ref)]).toEqual([1, 1, 1]);
      t.set({});
      await second.exit();
      t.inbox();
      await Bun.sleep(1_000);
      expect([t.goOns(one.ref), t.resumesOf(one.ref)]).toEqual([1, 1]);
    }, 60_000);
  }

  test("Oh My Pi: Open in Terminal while the pickup's process starts, and the Terminal then fails: the session reopens, with no go-on", async () => {
    const t = setup("oh-my-pi", { full: true });
    writeFileSync(join(t.bin, "osascript"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(t.bin, "osascript"), 0o755);
    const one = await t.send("Cut job.");
    await t.cut(one, "Cut SLOW work.");
    await t.first.exit();
    // Its first start (with its full-permissions flag) ends 1.5 s in, unanswered: started again without the flag.
    t.set({ refuseArgs: ["--approval-mode"], refuseMs: 1_500 });
    const before = t.fake.starts().length;
    const second = t.inbox();
    await until("the pickup's first start", () => t.fake.starts().length > before);
    // Terminal did not open: the route answers with that error.
    expect(await second.press(one.launchId, "open").catch((error: unknown) => String(error))).toContain("Terminal did not open");
    t.set({});
    await until("it reopened without the flag", () => t.fake.starts().slice(before).some((start) => !start.argv.includes("--approval-mode")), 15_000);
    await Bun.sleep(1_000);
    expect(t.goOns(one.ref)).toBe(0);
    await second.reply(one.root.id, "Carry on.");
    expect([t.goOns(one.ref), t.sent("Carry on.")]).toEqual([0, 1]);
  }, 60_000);
});
