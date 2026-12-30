/**
 * An Inbox restart (or update, or crash) during a Codex turn: the app-server runs on the Inbox's stdio, so the restart
 * ends it mid-turn. The next Inbox resumes the thread by itself and tells it to go on, once, as for every ACP agent
 * (inbox-launch-acp-restart.test.ts): the cut turn's own words are never sent again, an ended turn is not run again, a
 * thread the person stopped or opened in Terminal stays theirs, a pickup is never picked up again by itself, a failed
 * pickup is not tried again by a later start, the thread is never resumed while the last Inbox's app-server of it still
 * runs (the fake refuses a second writer, as Codex does), and Windows keeps the reply. Against the fake `codex`
 * (tests/helpers/fake-codex-launch.ts), never the real one; the real launch engine and wake. No Inbox server is started.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { pacedLook } from "../../tests/helpers/paced-look";
import { installFakeCodexLaunch, type FakeCodexLaunchState } from "../../tests/helpers/fake-codex-launch";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxCodexWake } from "./inbox-codex-wake";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { createInboxLaunch } from "./inbox-launch";
import { CODEX_STOPPED_NOTE } from "./inbox-launch-codex";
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

const CONFIG = ["[mcp_servers.plannotator-inbox]", 'command = "plannotator"', 'args = ["inbox", "mcp"]', ""].join("\n");

/** `named`: a turn's first line has its thread's name, as the Inbox writes it. */
function setup(options: { full?: boolean; named?: boolean; far?: Parameters<typeof createInboxLaunch>[0]["far"] } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-codex-restart-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  const codexHome = join(home, ".codex");
  for (const dir of [home, dataDir, folder, codexHome]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(codexHome, "config.toml"), CONFIG);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true, ...(options.full ? { fullPermissions: true } : {}) } }));
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  cleanup.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
  });
  const fake = installFakeCodexLaunch(join(root, "fake"), { turnMs: 100 });
  // Terminal "opens"; never the real one.
  writeFileSync(join(fake.bin, "osascript"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(fake.bin, "osascript"), 0o755);
  const path = `${fake.bin}:/usr/bin:/bin`;
  cleanup.push(() => fake.endAll());
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const clock = { ahead: 0 };

  /** One Inbox run: the launch engine and the Codex wake, on the same data dir as the runs before it. */
  const inbox = (platform: NodeJS.Platform = process.platform) => {
    const launch = createInboxLaunch({
      store,
      ...(options.far ? { far: options.far } : {}),
      live: { runStateOf: () => null },
      dataDir,
      serverSession: "srv",
      homeDir: home,
      platform,
      loginEnv: async () => ({ HOME: home, PATH: path, CODEX_HOME: codexHome, PLANNOTATOR_TEST_SANDBOX: "1" }),
      ownEnv: () => ({ HOME: home, PATH: path }),
      installDirs: [],
      displayFolder: (p) => p,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status = 200) => Response.json(body, { status }),
      onChange: () => {},
      log: () => {},
      now: () => Date.now() + clock.ahead,
      onStart: () => setTimeout(() => void wake.sweep(), 0),
      lookAgain: () => void wake.sweep(),
      selfCommand: ["/opt/plannotator"],
    });
    const wake = createInboxCodexWake({
      store,
      environment: createAgentEnvironmentFor({ platform: process.platform, homeDir: home, env: { HOME: home, PATH: path } }),
      commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: (options.named ? store.message(item.thread_id)?.thread_name : item.subject) ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
      deliver: (session, text, item, how) => launch.deliver("codex", session, text, item, how),
      launched: (session) => launch.launched("codex", session),
      extraClis: [],
      log: () => {},
      now: () => Date.now() + clock.ahead,
    });
    let down = false;
    /** The Inbox exits (a restart or an update): its app-servers end with it (`wait`: the test waits for that). */
    const exit = async (wait = true) => {
      if (down) return;
      down = true;
      wake.stop();
      launch.stop();
      if (wait) for (const start of fake.starts()) await until("Codex ended with the Inbox", () => !fake.alive(start.pid));
    };
    cleanup.push(() => exit(false));
    const press = (launchId: string, action: "stop" | "open") => {
      const at = `/api/inbox/launch/${launchId}/${action}`;
      return launch.route(new Request(`http://127.0.0.1${at}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), at, "local").then((response) => response!.status);
    };
    /** The person's reply, driven in as the Inbox's sweeps would (past a start's first minute). */
    const reply = async (rootId: string, words: string) => {
      const id = store.sendReply(rootId, { words, idempotency_key: words }).reply!.id;
      const look = pacedLook(clock, () => (launch.sweep(true), void wake.sweep()));
      await until(`"${words}" went in`, () => {
        look();
        return !!store.message(id)!.delivery && sent(words) > 0;
      });
    };
    return { launch, wake, exit, press, reply };
  };

  const first = inbox();
  const send = async (body: string) => {
    const target = first.launch.target({ launch: { agent: "codex", project_id: project.id } })!;
    const prepared = await first.launch.prepare(target, { name: body, body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: body, launch: prepared.launch }).message;
    first.launch.begin(message);
    const ref = await until("the thread", () => store.message(message.id)!.launch!.session_ref);
    await until("its first turn", () => turnTexts().some((text) => text.includes(body)));
    return { root: message, ref, launchId: message.launch!.id, record: join(store.dir, "launch", message.launch!.id, "acp-turn.json") };
  };
  const textOf = (call: { params: Record<string, any> }) => (call.params.input ?? []).map((i: { text?: string }) => i.text ?? "").join("");
  const turnTexts = () => fake.rpc("turn/start").map(textOf);
  const sent = (words: string) => turnTexts().filter((text) => text.includes(words)).length;
  const resumesOf = (ref: string) => fake.rpc("thread/resume").filter((call) => call.params.threadId === ref);
  const turnsOf = (ref: string) => fake.rpc("turn/start").filter((call) => call.params.threadId === ref).map(textOf);
  const goOns = (ref: string) => turnsOf(ref).filter((text) => text.includes(RESTART_WORDS)).length;
  const pidOf = (words: string) => fake.rpc("turn/start").find((call) => textOf(call).includes(words))!.pid;
  /** How many turns with these words Codex started (handed over and queued is not started). */
  const ran = (words: string) => fake.began().filter((turn) => turn.text.includes(words)).length;
  /** The Inbox's sweeps, until `check` holds. */
  const sweepUntil = (run: ReturnType<typeof inbox>, what: string, check: () => boolean) => {
    const look = pacedLook(clock, () => (run.launch.sweep(true), void run.wake.sweep()));
    return until(what, () => (look(), check()), 20_000);
  };
  return { store, fake, first, inbox, send, sent, ran, sweepUntil, resumesOf, turnsOf, goOns, pidOf, clock, set: (state: FakeCodexLaunchState) => fake.set({ turnMs: 100, ...state }) };
}

test("words from a linked computer start a stopped agent, once; not those written before its Stop, nor those over a day old", async () => {
  const items: InboxMessage[] = [];
  const far = { waiting: (sessions: ReadonlySet<string>) => new Map([...sessions].map((session) => [session, items])), item: (id: string) => items.find((item) => item.id === id) ?? null };
  const t = setup({ far });
  const job = await t.send("Short job.");
  await until("its turn ended", async () => (await t.first.launch.runOf(job.root.id))?.state !== "working");
  const at = (hours: number) => new Date(Date.now() + t.clock.ahead - hours * 3_600_000).toISOString();
  const wake = (n: number, created_at: string) => void items.splice(0, items.length, { ...job.root, id: `msg_01JZ${"0".repeat(21)}${n}`, thread_id: `msg_01JZ${"0".repeat(21)}9`, launch: undefined, body: `Far ${n}`, created_at });
  const looks = async () => {
    for (let i = 0; i < 20; i++) {
      t.first.launch.sweep(true);
      await Bun.sleep(50);
    }
  };
  t.clock.ahead += 120_000;
  const before = at(0.01);
  expect(await t.first.press(job.launchId, "stop")).toBe(200);
  wake(1, before);
  await looks();
  t.clock.ahead += 48 * 3_600_000;
  wake(2, at(25));
  await looks();
  expect(t.resumesOf(job.ref)).toHaveLength(0);
  wake(3, at(1));
  await t.sweepUntil(t.first, "it started again", () => t.resumesOf(job.ref).length === 1);
  await looks();
  expect(t.resumesOf(job.ref)).toHaveLength(1);
}, 40_000);

test("a Stop holds the newest reply that waits, written here, also once older words from a linked computer are taken back; a later one starts it again", async () => {
  const items: InboxMessage[] = [];
  const far = { waiting: (sessions: ReadonlySet<string>) => new Map([...sessions].map((session) => [session, items])), item: (id: string) => items.find((item) => item.id === id) ?? null };
  const t = setup({ far });
  const job = await t.send("Long SLOW job.");
  items.push({ ...job.root, id: `msg_01JZ${"0".repeat(21)}1`, thread_id: `msg_01JZ${"0".repeat(21)}9`, launch: undefined, body: "Far, before the Stop", created_at: new Date(Date.now() - 60_000).toISOString() });
  t.store.sendReply(job.root.id, { words: "Before the Stop.", idempotency_key: "before" });
  expect(await t.first.press(job.launchId, "stop")).toBe(200);
  items.length = 0;
  t.clock.ahead += 120_000;
  for (let i = 0; i < 20; i++) {
    t.first.launch.sweep(true);
    await Bun.sleep(50);
  }
  expect(t.resumesOf(job.ref)).toHaveLength(0);
  t.store.sendReply(job.root.id, { words: "Go on now.", idempotency_key: "after" });
  await t.sweepUntil(t.first, "it started again", () => t.resumesOf(job.ref).length === 1);
}, 40_000);

test("a linked computer's words from before a Stop that get here after it do not keep the person's reply here from starting the agent", async () => {
  const items: InboxMessage[] = [];
  const far = { waiting: (sessions: ReadonlySet<string>) => new Map([...sessions].map((session) => [session, items])), item: (id: string) => items.find((item) => item.id === id) ?? null };
  const t = setup({ far });
  const job = await t.send("Short job.");
  await until("its turn ended", async () => (await t.first.launch.runOf(job.root.id))?.state !== "working");
  const before = new Date(Date.now() - 60_000).toISOString();
  expect(await t.first.press(job.launchId, "stop")).toBe(200);
  items.push({ ...job.root, id: `msg_01JZ${"0".repeat(21)}1`, thread_id: `msg_01JZ${"0".repeat(21)}9`, launch: undefined, body: "Far, before the Stop", created_at: before });
  t.clock.ahead += 120_000;
  t.store.sendReply(job.root.id, { words: "Go on now.", idempotency_key: "after" });
  await t.sweepUntil(t.first, "it started again", () => t.resumesOf(job.ref).length === 1);
}, 40_000);

describe("an Inbox restart during a Codex turn", () => {
  test("the cut turn goes on in the next Inbox, once, before a reply that waited; an ended turn and a stopped thread start nothing", async () => {
    const t = setup();
    const cut = await t.send("Cut SLOW job.");
    const done = await t.send("Short job.");
    const stopped = await t.send("Stopped SLOW job.");
    await until("the short turn ended", async () => (await t.first.launch.runOf(done.root.id))?.state !== "working");
    await until("the cut turn works", async () => (await t.first.launch.runOf(cut.root.id))?.state === "working");
    expect(await t.first.press(stopped.launchId, "stop")).toBe(200);

    await t.first.exit();
    t.store.sendReply(cut.root.id, { words: "Also check the docs.", idempotency_key: "docs" });
    const second = t.inbox();
    await until("the cut thread went on, then the reply", () => t.sent("Also check the docs.") === 1);
    const order = t.turnsOf(cut.ref);
    expect(order.findIndex((text) => text.includes(RESTART_WORDS))).toBeLessThan(order.findIndex((text) => text.includes("Also check the docs.")));
    expect(t.resumesOf(cut.ref)).toHaveLength(1);
    expect(t.sent("Cut SLOW job.")).toBe(1);
    await until("the turns ended", async () => (await second.launch.runOf(cut.root.id))?.state !== "working");
    await Bun.sleep(300);
    expect([t.goOns(cut.ref), t.sent("Also check the docs.")]).toEqual([1, 1]);
    for (const other of [done, stopped]) {
      expect(t.resumesOf(other.ref)).toHaveLength(0);
      expect(t.turnsOf(other.ref)).toHaveLength(1);
    }
    expect(await second.launch.runOf(stopped.root.id)).toMatchObject({ state: "stopped" });
    // The idle thread's line, as before: the reply continues it.
    t.clock.ahead += 120_000;
    expect(await second.launch.runOf(done.root.id)).toMatchObject({ state: "stopped", cause: CODEX_STOPPED_NOTE });

    const starts = t.fake.starts().length;
    await second.exit();
    t.inbox();
    await Bun.sleep(1_000);
    expect(t.fake.starts()).toHaveLength(starts);
    expect(t.goOns(cut.ref)).toBe(1);
  }, 40_000);

  test("a crash (no close): the turn goes on once, though the app-server that ran it is gone", async () => {
    const t = setup();
    const cut = await t.send("Cut SLOW job.");
    const left = await until("the turn's record", () => existsSync(cut.record) && readFileSync(cut.record, "utf8"));
    const pid = t.pidOf("Cut SLOW job.");
    process.kill(pid, "SIGKILL"); // inbox-guard: own child (the fake codex)
    await until("Codex died", () => !t.fake.alive(pid));
    await t.first.exit();
    writeFileSync(cut.record, left);
    const second = t.inbox();
    await until("it went on", () => t.goOns(cut.ref) === 1);
    await until("that turn ended", async () => (await second.launch.runOf(cut.root.id))?.state !== "working");
    await second.exit();
    t.inbox();
    await Bun.sleep(1_000);
    expect([t.resumesOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([1, 1]);
  }, 40_000);

  test("who stopped it, for its cards: nobody after a restart while idle, then or later; a pickup cut again, or Codex dying in a turn, did; the person's Stop is theirs", async () => {
    const t = setup();
    const by = (run: ReturnType<typeof t.inbox>, root: { id: string }) => run.launch.agents().find((agent) => agent.thread_id === root.id)!.stopped;
    const idle = await t.send("Idle job.");
    const cut = await t.send("Cut SLOW job.");
    const mine = await t.send("Mine SLOW job.");
    await t.first.press(mine.launchId, "stop");
    await until("the idle one's turn ended", () => !existsSync(idle.record));
    await t.first.exit();
    t.set({ turnMs: 600_000 });
    const second = t.inbox();
    await until("it went on", () => t.goOns(cut.ref) === 1);
    expect([by(second, idle.root), by(second, mine.root)]).toEqual([null, "you"]);
    t.clock.ahead += 120_000;
    expect([by(second, idle.root), by(second, cut.root)]).toEqual([null, null]);
    await second.exit();
    for (let start = 0; start < 2; start += 1) {
      const next = t.inbox();
      await until("the cut one reads stopped", () => by(next, cut.root) === "other");
      expect([by(next, idle.root), by(next, mine.root)]).toEqual([null, "you"]);
      await next.exit();
    }
    const last = t.inbox();
    await last.reply(idle.root.id, "Another SLOW job.");
    process.kill(t.pidOf("Another SLOW job."), "SIGKILL"); // inbox-guard: own child (the fake codex)
    t.clock.ahead += 120_000;
    await until("the dead one reads stopped", () => by(last, idle.root) === "other");
  }, 60_000);

  test("two restarts in a row and a crash loop: the pickup's own turn, cut again, is not picked up by itself; the person's reply continues it", async () => {
    const t = setup();
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    t.set({ turnMs: 600_000 });
    const second = t.inbox();
    await until("it went on", () => t.goOns(cut.ref) === 1);
    await second.exit();
    t.set({});
    const third = t.inbox();
    await Bun.sleep(1_500);
    expect([t.resumesOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([1, 1]);
    await third.reply(cut.root.id, "Carry on.");
    expect([t.resumesOf(cut.ref).length, t.goOns(cut.ref), t.sent("Carry on.")]).toEqual([2, 1, 1]);
  }, 40_000);

  test("a failed pickup is not tried again by a later start; the person's reply in that run still continues it, after the go-on", async () => {
    const t = setup();
    const a = await t.send("First SLOW job.");
    const b = await t.send("Second SLOW job.");
    await t.first.exit();
    t.set({ heldElsewhere: true });
    const second = t.inbox();
    await until("both pickups failed", () => t.resumesOf(a.ref).length === 1 && t.resumesOf(b.ref).length === 1);
    await Bun.sleep(300);
    t.set({});
    await second.reply(b.root.id, "Carry on.");
    const order = t.turnsOf(b.ref);
    expect(order.findIndex((text) => text.includes(RESTART_WORDS))).toBeLessThan(order.findIndex((text) => text.includes("Carry on.")));
    await until("those turns ended", async () => (await second.launch.runOf(b.root.id))?.state !== "working");
    await second.exit();
    t.inbox();
    await Bun.sleep(1_500);
    expect([t.resumesOf(a.ref).length, t.goOns(a.ref), t.resumesOf(b.ref).length, t.goOns(b.ref)]).toEqual([1, 0, 2, 1]);
  }, 40_000);

  test("the pickup waits for the last Inbox's app-server of the thread to end, and ends one that does not: never an active-writer refusal", async () => {
    const t = setup();
    const ordered = (ref: string, oldPid: number) => {
      const calls = t.fake.calls();
      const gone = calls.findIndex((call) => call.event === "stop" && call.pid === oldPid);
      const resume = calls.map((call) => call.event === "call" && call.method === "thread/resume" && call.params.threadId === ref).lastIndexOf(true);
      return { gone, resume, why: (calls[gone] as { why?: string } | undefined)?.why };
    };
    // Slow to exit: it ends 1.5 s after its stdin closes (a resume before then is refused: one writer per thread).
    const cut = await t.send("Cut SLOW job.");
    const slow = t.pidOf("Cut SLOW job.");
    t.set({ exitMs: 1_500 });
    await t.first.exit(false);
    t.set({ exitMs: 1_500 });
    const second = t.inbox();
    await until("it went on", () => t.goOns(cut.ref) === 1);
    const first = ordered(cut.ref, slow);
    expect(first.gone).toBeGreaterThanOrEqual(0);
    expect(first.resume).toBeGreaterThan(first.gone);
    expect(first.why).toBe("stdin");

    // Never exits by itself: ended as close() ends it, then picked up.
    t.set({});
    await second.reply(cut.root.id, "More SLOW work.");
    const stuck = t.pidOf("More SLOW work.");
    // Codex queues it behind the go-on: cut only once it runs.
    await until("its turn on record", () => existsSync(cut.record) && !JSON.parse(readFileSync(cut.record, "utf8")).goOn);
    t.set({ exitMs: 600_000 });
    await second.exit(false);
    t.inbox();
    await until("it went on again", () => t.goOns(cut.ref) === 2, 15_000);
    const again = ordered(cut.ref, stuck);
    expect(again.resume).toBeGreaterThan(again.gone);
    expect(again.why).toBe("SIGTERM");
    expect(t.resumesOf(cut.ref)).toHaveLength(2);
  }, 40_000);

  test("Open in Terminal and Stop during \"Starting … again\": nothing resumes, nothing is said, now or after a restart (while another cut one goes on)", async () => {
    const t = setup();
    const opened = await t.send("Opened SLOW job.");
    const stopped = await t.send("Stopped SLOW job.");
    const other = await t.send("Other SLOW job.");
    // The last Inbox's app-servers linger, so each pickup waits on its process first.
    t.set({ exitMs: 600_000 });
    await t.first.exit(false);
    const second = t.inbox();
    await Bun.sleep(100);
    expect(await second.press(opened.launchId, "open")).toBe(200);
    expect(await second.press(stopped.launchId, "stop")).toBe(200);
    await until("the other one went on", () => t.goOns(other.ref) === 1, 15_000);
    await Bun.sleep(500);
    for (const one of [opened, stopped]) expect([t.resumesOf(one.ref).length, t.goOns(one.ref)]).toEqual([0, 0]);
    t.set({});
    t.fake.endAll();
    await second.exit(false);
    t.inbox();
    await Bun.sleep(1_500);
    for (const one of [opened, stopped]) expect([t.resumesOf(one.ref).length, t.goOns(one.ref)]).toEqual([0, 0]);
  }, 40_000);

  test("Open in Terminal after a failed pickup: the next reply goes in without the go-on, and no later start resumes it", async () => {
    const t = setup();
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    t.set({ heldElsewhere: true });
    const second = t.inbox();
    await until("the pickup failed", () => t.resumesOf(cut.ref).length === 1);
    await Bun.sleep(300);
    expect(await second.press(cut.launchId, "open")).toBe(200);
    t.set({});
    await second.reply(cut.root.id, "Next step.");
    expect(t.goOns(cut.ref)).toBe(0);
    await until("that turn ended", async () => (await second.launch.runOf(cut.root.id))?.state !== "working");
    await second.exit();
    t.inbox();
    await Bun.sleep(1_500);
    expect([t.resumesOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([2, 0]);
  }, 40_000);

  test("the saved permission mode is kept: the pickup resumes the thread with what it started with", async () => {
    const t = setup({ full: true });
    const cut = await t.send("Cut SLOW job.");
    expect(t.store.message(cut.root.id)!.launch!.full_permissions).toBe(true);
    await t.first.exit();
    t.inbox();
    await until("it went on", () => t.goOns(cut.ref) === 1);
    const pick = (params: Record<string, any>) => ({ approvalPolicy: params.approvalPolicy, sandbox: params.sandbox });
    const start = t.fake.rpc("thread/start").find((call) => call.params.cwd)!.params;
    expect(start.approvalPolicy).toBeDefined();
    expect(pick(t.resumesOf(cut.ref)[0]!.params)).toEqual(pick(start));
  }, 40_000);
});

describe("a reply Codex holds behind a running turn (it is delivered when that turn starts)", () => {
  test("held behind the go-on, then a second restart: not marked delivered before it ran, then run once by the next start", async () => {
    const t = setup();
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    t.set({ turnMs: 600_000 });
    const words = "Also check the docs.";
    const id = t.store.sendReply(cut.root.id, { words, idempotency_key: "docs" }).reply!.id;
    const second = t.inbox();
    await until("go-on and reply handed to Codex", () => t.goOns(cut.ref) === 1 && t.sent(words) === 1, 20_000);
    await Bun.sleep(500);
    expect(t.store.message(id)!.delivery ?? null).toBeNull();
    await second.exit();
    t.set({});
    const third = t.inbox();
    await t.sweepUntil(third, "the reply ran and is delivered", () => !!t.store.message(id)!.delivery && t.ran(words) === 1);
    expect(t.sent(words)).toBeGreaterThan(1);
    await Bun.sleep(500);
    expect([t.ran(words), t.sent(words), t.goOns(cut.ref)]).toEqual([1, 2, 1]);
  }, 60_000);

  test("held behind a running turn when the Inbox exits, with no pickup: delivered once by the next start", async () => {
    const t = setup();
    const one = await t.send("First SLOW job.");
    const words = "Then the tests.";
    const id = t.store.sendReply(one.root.id, { words, idempotency_key: "tests" }).reply!.id;
    await t.sweepUntil(t.first, "handed to Codex", () => t.sent(words) === 1);
    await Bun.sleep(300);
    expect([t.ran(words), t.store.message(id)!.delivery ?? null]).toEqual([0, null]);
    await t.first.exit();
    // As before the pickup existed: no record of the cut turn.
    rmSync(one.record, { force: true });
    const second = t.inbox();
    await t.sweepUntil(second, "the reply ran and is delivered", () => !!t.store.message(id)!.delivery && t.ran(words) === 1);
    await Bun.sleep(500);
    expect([t.ran(words), t.sent(words), t.goOns(one.ref)]).toEqual([1, 2, 0]);
  }, 60_000);

  for (const renamed of [false, true]) test(`held, then started as the Inbox exits before it read that start${renamed ? ", and the thread renamed since" : ""}: the next start sees it in the thread and sends nothing`, async () => {
    const t = setup({ named: true });
    t.set({ turnMs: 3_000, startedNoticeMs: 60_000 });
    const one = await t.send("First job.");
    const words = "Then the tests.";
    const id = t.store.sendReply(one.root.id, { words, idempotency_key: "tests" }).reply!.id;
    await t.sweepUntil(t.first, "handed to Codex", () => t.sent(words) === 1);
    await until("Codex started it", () => t.ran(words) === 1);
    expect(t.store.message(id)!.delivery ?? null).toBeNull();
    await t.first.exit();
    if (renamed) t.store.renameThread(one.root.id, "Quarterly numbers");
    t.set({});
    const second = t.inbox();
    await t.sweepUntil(second, "delivered", () => !!t.store.message(id)!.delivery);
    await Bun.sleep(500);
    expect([t.ran(words), t.sent(words)]).toEqual([1, 1]);
    expect(t.resumesOf(one.ref)).toHaveLength(1);
  }, 60_000);

  test("one whose turn started while the Inbox runs is delivered then, and no later start sends it again", async () => {
    const t = setup();
    t.set({ turnMs: 1_500 });
    const one = await t.send("First job.");
    const words = "Then the tests.";
    const id = t.store.sendReply(one.root.id, { words, idempotency_key: "tests" }).reply!.id;
    await t.sweepUntil(t.first, "handed to Codex", () => t.sent(words) === 1);
    expect(t.ran(words)).toBe(0);
    await until("delivered as it started", () => !!t.store.message(id)!.delivery && t.ran(words) === 1);
    await until("its turn ended", async () => (await t.first.launch.runOf(one.root.id))?.state !== "working");
    await t.first.exit();
    const second = t.inbox();
    for (let i = 0; i < 10; i++) {
      t.clock.ahead += 31_000;
      second.launch.sweep(true);
      void second.wake.sweep();
      await Bun.sleep(100);
    }
    expect([t.ran(words), t.sent(words), t.resumesOf(one.ref).length]).toEqual([1, 1, 0]);
  }, 60_000);
});

describe("a reply Codex steers into the running turn (as Codex does today: in once that turn takes it)", () => {
  const claimOf = (t: ReturnType<typeof setup>, id: string, ref: string) => join(t.store.dir, "codex-queue", `${id}.${ref}`, "queued.json");
  const steeredIn = (t: ReturnType<typeof setup>, words: string) => t.fake.began().filter((line) => line.steer && line.text.includes(words)).length;

  test("steered into the go-on, then a second restart before the turn took it: not delivered, then sent once by the next start", async () => {
    const t = setup();
    t.set({ steer: true, holdSteer: true });
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    t.set({ steer: true, holdSteer: true, turnMs: 600_000 });
    const words = "Also check the docs.";
    const id = t.store.sendReply(cut.root.id, { words, idempotency_key: "docs" }).reply!.id;
    const second = t.inbox();
    await until("go-on and reply handed to Codex", () => t.goOns(cut.ref) === 1 && t.sent(words) === 1, 20_000);
    const goOn = t.fake.began().find((line) => line.text.includes(RESTART_WORDS))!;
    await until("on disk with the turn it was steered into", () => existsSync(claimOf(t, id, cut.ref)) && JSON.parse(readFileSync(claimOf(t, id, cut.ref), "utf8")).turn === goOn.id);
    await Bun.sleep(500);
    expect([t.store.message(id)!.delivery ?? null, t.ran(words)]).toEqual([null, 0]);
    await second.exit();
    t.set({ steer: true });
    const third = t.inbox();
    await t.sweepUntil(third, "the reply went in and is delivered", () => !!t.store.message(id)!.delivery && t.ran(words) === 1);
    await Bun.sleep(500);
    expect([t.ran(words), t.sent(words), t.goOns(cut.ref)]).toEqual([1, 2, 1]);
  }, 60_000);

  test("steered into a running turn when the Inbox exits, with no pickup: delivered once by the next start; one the turn took is never sent again", async () => {
    const t = setup();
    t.set({ steer: true, holdSteer: true });
    const one = await t.send("First SLOW job.");
    const words = "Then the tests.";
    const id = t.store.sendReply(one.root.id, { words, idempotency_key: "tests" }).reply!.id;
    await t.sweepUntil(t.first, "handed to Codex", () => t.sent(words) === 1);
    await Bun.sleep(300);
    expect([t.ran(words), t.store.message(id)!.delivery ?? null]).toEqual([0, null]);
    await t.first.exit();
    rmSync(one.record, { force: true });
    t.set({ steer: true, holdSteer: true, turnMs: 600_000 });
    const second = t.inbox();
    await t.sweepUntil(second, "the reply went in and is delivered", () => !!t.store.message(id)!.delivery && t.ran(words) === 1);
    expect([t.ran(words), t.sent(words), t.goOns(one.ref)]).toEqual([1, 2, 0]);

    // A second reply steered into the turn that now runs, and taken at its next model call: delivered then, never again.
    const more = "And the docs.";
    const next = t.store.sendReply(one.root.id, { words: more, idempotency_key: "docs" }).reply!.id;
    await t.sweepUntil(second, "the second reply handed to Codex", () => t.sent(more) === 1);
    await Bun.sleep(300);
    expect(t.store.message(next)!.delivery ?? null).toBeNull();
    t.set({ steer: true, holdSteer: true, turnMs: 600_000, modelCalls: 1 });
    await until("taken by the turn, and delivered", () => steeredIn(t, more) === 1 && !!t.store.message(next)!.delivery);
    await second.exit();
    t.set({ steer: true });
    const third = t.inbox();
    for (let i = 0; i < 10; i++) {
      t.clock.ahead += 31_000;
      third.launch.sweep(true);
      void third.wake.sweep();
      await Bun.sleep(100);
    }
    expect([t.ran(more), t.sent(more)]).toEqual([1, 1]);
  }, 60_000);

  test("two held at once across a restart: each goes in once, in the order they were written", async () => {
    const t = setup();
    t.set({ steer: true, holdSteer: true });
    const one = await t.send("First SLOW job.");
    const a = t.store.sendReply(one.root.id, { words: "Reply A.", idempotency_key: "a" }).reply!.id;
    await t.sweepUntil(t.first, "A handed to Codex", () => t.sent("Reply A.") === 1);
    const b = t.store.sendReply(one.root.id, { words: "Reply B.", idempotency_key: "b" }).reply!.id;
    for (let i = 0; i < 5; i++) {
      t.clock.ahead += 31_000;
      void t.first.wake.sweep();
      await Bun.sleep(100);
    }
    expect([t.ran("Reply A."), t.ran("Reply B."), t.store.message(a)!.delivery ?? null, t.store.message(b)!.delivery ?? null]).toEqual([0, 0, null, null]);
    await t.first.exit();
    t.set({ steer: true });
    const second = t.inbox();
    await t.sweepUntil(second, "both went in and are delivered", () => !!t.store.message(a)!.delivery && !!t.store.message(b)!.delivery);
    await Bun.sleep(500);
    expect([t.ran("Reply A."), t.ran("Reply B.")]).toEqual([1, 1]);
    const order = t.fake.began().map((line) => line.text);
    expect(order.findIndex((text) => text.includes("Reply A."))).toBeLessThan(order.findIndex((text) => text.includes("Reply B.")));
  }, 60_000);

  test("an idle start answered startedAt null (as Codex always answers) is delivered once its turn starts, and nothing stays on record", async () => {
    const t = setup();
    t.set({ steer: true });
    const one = await t.send("First job.");
    await until("its turn ended", async () => (await t.first.launch.runOf(one.root.id))?.state !== "working");
    const words = "Then the tests.";
    const id = t.store.sendReply(one.root.id, { words, idempotency_key: "tests" }).reply!.id;
    await t.sweepUntil(t.first, "delivered", () => !!t.store.message(id)!.delivery);
    expect([t.ran(words), t.sent(words), existsSync(claimOf(t, id, one.ref)), existsSync(join(t.store.dir, "codex-queue", "again", `${id}.${one.ref}`))]).toEqual([1, 1, false, false]);
  }, 40_000);

  test("Try again of an item whose earlier turn is in the thread, held and cut, the thread renamed since: sent for real by the next start", async () => {
    const t = setup({ named: true });
    t.set({ steer: true, holdSteer: true });
    const one = await t.send("First job.");
    await until("its turn ended", async () => (await t.first.launch.runOf(one.root.id))?.state !== "working");
    const words = "Then the tests.";
    const id = t.store.sendReply(one.root.id, { words, idempotency_key: "tests" }).reply!.id;
    await t.sweepUntil(t.first, "delivered once", () => !!t.store.message(id)!.delivery && t.ran(words) === 1);
    await until("that turn ended", async () => (await t.first.launch.runOf(one.root.id))?.state !== "working");
    const slow = t.store.sendReply(one.root.id, { words: "Now the SLOW part.", idempotency_key: "slow" }).reply!.id;
    await t.sweepUntil(t.first, "the slow turn runs", () => !!t.store.message(slow)!.delivery && t.fake.began().some((line) => !line.steer && line.text.includes("Now the SLOW part.")));
    await until("working", async () => (await t.first.launch.runOf(one.root.id))?.state === "working");
    t.store.sendAgain(id, one.ref);
    await t.sweepUntil(t.first, "sent again, steered into the slow turn", () => t.sent(words) === 2);
    await Bun.sleep(300);
    expect([t.store.message(id)!.delivery ?? null, t.ran(words)]).toEqual([null, 1]);
    await t.first.exit();
    t.store.renameThread(one.root.id, "Quarterly numbers");
    t.set({ steer: true });
    const second = t.inbox();
    await t.sweepUntil(second, "went in again and is delivered", () => !!t.store.message(id)!.delivery && t.ran(words) === 2);
    await Bun.sleep(500);
    expect([t.ran(words), t.sent(words)]).toEqual([2, 3]);
  }, 60_000);
});

describe("the cut turn's record, read at the next start", () => {
  test("half-written: removed, and nothing goes on", async () => {
    const t = setup();
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    writeFileSync(cut.record, '{"ref": "');
    t.inbox();
    await until("the record is gone", () => !existsSync(cut.record));
    await Bun.sleep(1_000);
    expect([t.resumesOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([0, 0]);
  }, 40_000);

  test("its pid now belongs to an unrelated process: nothing is signalled, and the turn goes on", async () => {
    const t = setup();
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    const stranger = Bun.spawn(["sleep", "60"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    cleanup.push(() => stranger.kill("SIGKILL")); // inbox-guard: own child (a sleep)
    // The app-server it names started ten minutes ago; this one just now.
    writeFileSync(cut.record, JSON.stringify({ ...JSON.parse(readFileSync(cut.record, "utf8")), pid: stranger.pid, startedAt: Date.now() - 600_000 }));
    t.inbox();
    await until("it went on", () => t.goOns(cut.ref) === 1);
    await Bun.sleep(300);
    expect([stranger.exitCode, stranger.signalCode, t.fake.alive(stranger.pid)]).toEqual([null, null, true]);
  }, 40_000);
});

test("a reply that may have gone starts no ended Codex again at an Inbox restart; the next reply does, once", async () => {
  const { store, first, inbox, send, sent, resumesOf, clock } = setup();
  const { root, ref } = await send("begin the work");
  await until("its turn ended", () => store.message(root.id)!.delivery);
  await Bun.sleep(300);
  await first.exit();
  const session = store.message(root.id)!.to!.session;
  const said = store.sendMessage({ project_id: root.project_id, reply_to: root.id, body: "Done. Next?", wakes: true, author: { kind: "agent", host: "codex", session, name: null } }).message;
  const unsure = store.sendReply(said.id, { words: "may have gone", idempotency_key: "u" }).reply;
  mkdirSync(join(store.dir, "codex-queue", `${unsure.id}.${session}`), { recursive: true });
  const restart = () => {
    const run = inbox();
    store.setDeliveryPresence({ connection: () => null, askerLive: () => false, uncertain: (s, id) => run.wake.uncertain(s, id) });
    return run;
  };
  const before = resumesOf(ref).length;
  const second = restart();
  for (let i = 0; i < 8; i++) {
    clock.ahead += 61_000;
    second.launch.sweep(true);
    await second.wake.sweep();
    await Bun.sleep(40);
  }
  expect(resumesOf(ref)).toHaveLength(before);
  expect(second.wake.uncertain(session, unsure.id)).toBe(true);
  await second.reply(said.id, "later one");
  expect(resumesOf(ref)).toHaveLength(before + 1);
  expect([sent("later one"), sent("may have gone")]).toEqual([1, 0]);
}, 60_000);

for (const left of ["gone", "archived", "unmounted"] as const) {
  test(`Codex has no rollout of the thread any more (${{ gone: "a new thread takes over, told to read this one, and what waits goes in once", archived: "one is archived: the same thread stays", unmounted: "its sessions are a link to a disk that is not there: the same thread stays" }[left]})`, async () => {
    const { store, fake, first, inbox, send, sent, clock, set } = setup();
    const codexHome = join(store.dir, "../../home/.codex");
    const disk = join(codexHome, "../disk");
    mkdirSync(join(disk, "2026/12/01"), { recursive: true });
    symlinkSync(disk, join(codexHome, "sessions"));
    const { root, ref } = await send("begin the work");
    await until("its turn ended", () => store.message(root.id)!.delivery);
    await Bun.sleep(300);
    await first.exit();
    if (left === "unmounted") renameSync(disk, `${disk}-away`);
    if (left === "archived") {
      mkdirSync(join(codexHome, "archived_sessions"));
      writeFileSync(join(codexHome, "archived_sessions", `rollout-2026-12-01T00-00-00-${ref}.jsonl`), "{}\n");
    }
    const second = inbox();
    set({ noThread: true });
    const replies = ["first words", "second words"].map((words) => store.sendReply(root.id, { words, idempotency_key: words }).reply!.id);
    const started = () => fake.rpc("thread/resume").length > 0;
    const look = pacedLook(clock, () => (second.launch.sweep(true), void second.wake.sweep()));
    await until("asked again", () => (look(), started()), 20_000);
    if (left !== "gone") {
      for (let i = 0; i < 40; i++) look(), await Bun.sleep(50);
      expect(store.message(root.id)!.launch!.session_ref).toBe(ref);
      expect(fake.rpc("thread/start")).toHaveLength(1);
      return;
    }
    await until("both went in", () => (look(), replies.every((id) => store.message(id)!.delivery)), 20_000);
    const now = store.message(root.id)!.launch!;
    expect(now.session_ref).not.toBe(ref);
    expect(now.lost_sessions).toEqual([ref]);
    expect([sent("first words"), sent("second words")]).toEqual([1, 1]);
    expect(replies.map((id) => store.message(id)!.delivery!.session)).toEqual([now.session!, now.session!]);
    expect(fake.rpc("thread/start")).toHaveLength(2);
  }, 60_000);
}
