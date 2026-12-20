/**
 * An Inbox restart (or update, or crash) during a turn of an agent the Inbox runs over ACP (Antigravity, Mistral Vibe,
 * Muse Code): the agent runs on the Inbox's stdio, so the restart ends it mid-turn. The next Inbox loads that session
 * again by itself and tells it to go on, once: the cut turn's own words are never sent again, a turn that had ended is
 * not run again, a session the person stopped or opened in Terminal stays theirs, a pickup is never picked up again by
 * itself (a crash loop sends the words at most once per cut), a failed pickup is not tried again by a later start, a
 * record skipped at a start is never picked up later, the pickup never loads the session while the last Inbox's process
 * of it still runs (and, when `ps` is missing or hangs, signals nothing and still goes on), and Windows keeps the reply. Against the fake `agy`,
 * `vibe-acp`, `muse` and `grok` (tests/helpers), never the real ones; the real launch engine and wake. No Inbox server is
 * started, and the osascript is a fake.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeAgyLaunch } from "../../tests/helpers/fake-agy-launch";
import { installFakeMuseLaunch } from "../../tests/helpers/fake-muse-launch";
import { installFakeGrokLaunch } from "../../tests/helpers/fake-grok-launch";
import { FAKE_ACP_CLIS, installFakeAcpCliLaunch } from "../../tests/helpers/fake-acp-cli-launch";
import { INBOX_ACP_TABLE_AGENTS, type InboxAcpTableAgent } from "@plannotator/core/inbox-types";
import { installFakeVibeLaunch, type FakeVibeLaunchState } from "../../tests/helpers/fake-vibe-launch";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { createInboxLaunch } from "./inbox-launch";
import { acpCutNote } from "./inbox-launch-acp";
import { createInboxVibeWake } from "./inbox-vibe-wake";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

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

/** What the test reads of each fake. */
interface FakeAcp {
  bin: string;
  set(state: Record<string, unknown>): void;
  calls(): { event: string; pid: number; method?: string; why?: string }[];
  starts(): { pid: number; cwd: string }[];
  alive(pid: number): boolean;
  rpc(method?: string): { pid: number; method: string; params: Record<string, any> }[];
}

type Agent = "antigravity" | "mistral-vibe" | "muse" | "grok" | InboxAcpTableAgent;
const AGENTS: { agent: Agent; install: (root: string, state: { turnMs: number }) => FakeAcp; wakeAgent?: { host: string; name: string; claimDir: string } }[] = [
  { agent: "antigravity", install: installFakeAgyLaunch as never, wakeAgent: { host: "antigravity", name: "Antigravity", claimDir: "antigravity-deliver" } },
  { agent: "mistral-vibe", install: installFakeVibeLaunch as never },
  { agent: "muse", install: installFakeMuseLaunch as never, wakeAgent: { host: "muse", name: "Muse Code", claimDir: "muse-deliver" } },
  { agent: "grok", install: installFakeGrokLaunch as never, wakeAgent: { host: "grok", name: "Grok Build", claimDir: "grok-deliver" } },
  ...INBOX_ACP_TABLE_AGENTS.map(({ host, name }) => ({ agent: host, install: ((root: string, state: { turnMs: number }) => installFakeAcpCliLaunch(root, FAKE_ACP_CLIS[host], state)) as never, wakeAgent: { host, name, claimDir: `${host}-deliver` } })),
];
const VIBE = AGENTS[1]!;

function setup(which: (typeof AGENTS)[number]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-acp-restart-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  for (const dir of [home, dataDir, folder, join(home, ".vibe")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  cleanup.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
  });
  const fake = which.install(join(root, "fake"), { turnMs: 100 });
  // Terminal "opens"; never the real one.
  writeFileSync(join(fake.bin, "osascript"), "#!/bin/sh\nexit 0\n");
  chmodSync(join(fake.bin, "osascript"), 0o755);
  const path = `${fake.bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake agent)
  });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const clock = { ahead: 0 };

  /** One Inbox run: the launch engine and the agent's wake, on the same data dir as the runs before it. */
  const inbox = (platform: NodeJS.Platform = process.platform) => {
    const launch = createInboxLaunch({
      store,
      live: { runStateOf: () => null },
      dataDir,
      serverSession: "srv",
      homeDir: home,
      platform,
      loginEnv: async () => ({ HOME: home, PATH: path, VIBE_HOME: join(home, ".vibe"), PLANNOTATOR_TEST_SANDBOX: "1" }),
      ownEnv: () => ({ HOME: home, PATH: path }),
      installDirs: [],
      displayFolder: (p) => p,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status = 200) => Response.json(body, { status }),
      onChange: () => {},
      log: () => {},
      now: () => Date.now() + clock.ahead,
      onStart: () => setTimeout(() => void wake.sweep(), 0),
      selfCommand: ["/opt/plannotator"],
    });
    const wake = createInboxVibeWake({
      store,
      commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
      deliver: (session, text, item, how) => launch.deliver(which.agent, session, text, item, how),
      launched: () => new Set(store.launchedRoots().filter((m) => m.launch?.agent === which.agent && !m.launch.deleted_at && m.to?.host === which.agent).map((m) => m.to!.session)),
      ...(which.wakeAgent ? { agent: which.wakeAgent } : {}),
      now: () => Date.now() + clock.ahead,
      log: () => {},
    });
    let down = false;
    /** The Inbox exits (a restart or an update): its agents' processes end with it (`wait`: the test waits for that). */
    const exit = async (wait = true) => {
      if (down) return;
      down = true;
      wake.stop();
      launch.stop();
      if (wait) for (const start of fake.starts()) await until("the agent ended with the Inbox", () => !fake.alive(start.pid));
    };
    cleanup.push(() => exit(false));
    const press = (launchId: string, action: "stop" | "open") => {
      const at = `/api/inbox/launch/${launchId}/${action}`;
      return launch.route(new Request(`http://127.0.0.1${at}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), at, "local").then((response) => response!.status);
    };
    /** The person's reply, driven in as the Inbox's sweeps would (past a start's first minute). */
    const reply = async (rootId: string, words: string) => {
      const id = store.sendReply(rootId, { words, idempotency_key: words }).reply!.id;
      await until(`"${words}" went in`, () => {
        clock.ahead += 31_000;
        launch.sweep(true);
        void wake.sweep();
        return !!store.message(id)!.delivery && sent(words) > 0;
      });
    };
    return { launch, wake, exit, press, reply };
  };

  const first = inbox();
  const send = async (body: string) => {
    const target = first.launch.target({ launch: { agent: which.agent, project_id: project.id } })!;
    const prepared = await first.launch.prepare(target, { name: body, body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: body, launch: prepared.launch }).message;
    first.launch.begin(message);
    const ref = await until("the session", () => store.message(message.id)!.launch!.session_ref);
    await until("its first turn", () => promptTexts().some((text) => text.includes(body)));
    return { root: message, ref, launchId: message.launch!.id, record: join(store.dir, "launch", message.launch!.id, "acp-turn.json") };
  };
  const promptTexts = () => fake.rpc("session/prompt").map((call) => JSON.stringify(call.params.prompt));
  const sent = (words: string) => promptTexts().filter((text) => text.includes(words)).length;
  const loadsOf = (ref: string) => fake.rpc("session/load").filter((call) => call.params.sessionId === ref);
  const promptsOf = (ref: string) => fake.rpc("session/prompt").filter((call) => call.params.sessionId === ref).map((call) => JSON.stringify(call.params.prompt));
  const goOns = (ref: string) => promptsOf(ref).filter((text) => text.includes(RESTART_WORDS)).length;
  /** The process that took a prompt with these words. */
  const pidOf = (words: string) => fake.rpc("session/prompt").find((call) => JSON.stringify(call.params.prompt).includes(words))!.pid;
  const said = (root: { thread_id: string }) => store.threadMessageIds(root.thread_id).map((id) => store.message(id)!).filter((m) => m.author.kind === "agent");
  /** The thread's "stopped when the Inbox restarted" notes, and the agent's own words. */
  const cutNotes = (root: { thread_id: string }) => said(root).filter((m) => m.launch_note && m.body.endsWith(acpCutNote(""))).length;
  const words = (root: { thread_id: string }) => said(root).filter((m) => !m.launch_note).length;
  const restartNotes = (root: { thread_id: string }) => said(root).filter((m) => m.launch_note && m.body.includes("when the Inbox restarted")).map((m) => m.body);
  return { store, fake, first, inbox, send, sent, loadsOf, promptsOf, goOns, pidOf, cutNotes, restartNotes, words, set: (state: FakeVibeLaunchState) => fake.set({ turnMs: 100, ...state }) };
}

describe("an Inbox restart during a turn of an ACP agent", () => {
  for (const which of AGENTS) {
    test(`${which.agent}: the cut turn goes on in the next Inbox, once, before a reply that waited; an ended turn and a stopped session start nothing`, async () => {
      const t = setup(which);
      const cut = await t.send("Cut SLOW job.");
      const done = await t.send("Short job.");
      const stopped = await t.send("Stopped SLOW job.");
      await until("the short turn ended", async () => (await t.first.launch.runOf(done.root.id))?.state !== "working");
      await until("the cut turn works", async () => (await t.first.launch.runOf(cut.root.id))?.state === "working");
      expect(await t.first.press(stopped.launchId, "stop")).toBe(200);

      // The Inbox restarts mid-turn: the agent goes with it. A reply is written while it is down.
      await t.first.exit();
      t.store.sendReply(cut.root.id, { words: "Also check the docs.", idempotency_key: "docs" });
      const second = t.inbox();
      await until("the cut session went on, then the reply", () => t.sent("Also check the docs.") === 1);
      const order = t.promptsOf(cut.ref);
      expect(order.findIndex((text) => text.includes(RESTART_WORDS))).toBeLessThan(order.findIndex((text) => text.includes("Also check the docs.")));
      expect(t.loadsOf(cut.ref)).toHaveLength(1);
      // Its turn's own words went in once, before the restart; never again.
      expect(t.sent("Cut SLOW job.")).toBe(1);
      await until("the turns ended", async () => (await second.launch.runOf(cut.root.id))?.state !== "working");
      await Bun.sleep(300);
      expect([t.goOns(cut.ref), t.sent("Also check the docs.")]).toEqual([1, 1]);
      // An ended turn and the person's Stop: nothing loaded, nothing said.
      for (const other of [done, stopped]) {
        expect(t.loadsOf(other.ref)).toHaveLength(0);
        expect(t.promptsOf(other.ref)).toHaveLength(1);
      }
      expect(await second.launch.runOf(stopped.root.id)).toMatchObject({ state: "stopped" });
      // The thread says once that the restart stopped it; an ended turn and a Stop say nothing.
      expect([t.cutNotes(cut.root), t.cutNotes(done.root), t.cutNotes(stopped.root)]).toEqual([1, 0, 0]);

      // Restarted again once that turn ended: nothing was cut, nothing starts.
      const starts = t.fake.starts().length;
      await second.exit();
      t.inbox();
      await Bun.sleep(1_000);
      expect(t.fake.starts()).toHaveLength(starts);
      expect(t.goOns(cut.ref)).toBe(1);
      expect(t.cutNotes(cut.root)).toBe(1);
    }, 40_000);
  }

  test("a crash (no close): the turn goes on once, though the process that ran it is gone", async () => {
    const t = setup(VIBE);
    const cut = await t.send("Cut SLOW job.");
    // What a killed Inbox leaves: the turn's record, and its agent gone with it (stdin at its end).
    const left = await until("the turn's record", () => existsSync(cut.record) && readFileSync(cut.record, "utf8"));
    const pid = t.pidOf("Cut SLOW job.");
    process.kill(pid, "SIGKILL"); // inbox-guard: own child (the fake agent)
    await until("the agent died", () => !t.fake.alive(pid));
    await t.first.exit();
    writeFileSync(cut.record, left);
    const second = t.inbox();
    await until("it went on", () => t.goOns(cut.ref) === 1);
    await until("that turn ended", async () => (await second.launch.runOf(cut.root.id))?.state !== "working");
    // The go-on's answer lands in the thread, under the note.
    await until("its words", () => t.words(cut.root) === 1);
    await second.exit();
    t.inbox();
    await Bun.sleep(1_000);
    expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref), t.cutNotes(cut.root), t.words(cut.root)]).toEqual([1, 1, 1, 1]);
  }, 40_000);

  test("a turn that ended as the Inbox closed is not cut: nothing goes on (while one that was cut goes on)", async () => {
    const t = setup(VIBE);
    const ended = await t.send("Ended SLOW job.");
    const cut = await t.send("Cut SLOW job.");
    // Its answer comes after close() began, before the agent exits.
    t.set({ answerOnClose: "Ended", lingerMs: 300 });
    await t.first.exit();
    t.set({});
    t.inbox();
    await until("the cut one went on", () => t.goOns(cut.ref) === 1);
    await Bun.sleep(1_000);
    expect([t.loadsOf(ended.ref).length, t.goOns(ended.ref)]).toEqual([0, 0]);
  }, 40_000);

  test("a crash loop: the pickup's own turn, cut again, is not picked up by itself; the person's reply continues it", async () => {
    const t = setup(VIBE);
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    // The pickup's turn runs long, and that Inbox dies too.
    t.set({ turnMs: 600_000 });
    const second = t.inbox();
    await until("it went on", () => t.goOns(cut.ref) === 1);
    await second.exit();
    t.set({});
    const third = t.inbox();
    await Bun.sleep(1_500);
    expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([1, 1]);
    await third.reply(cut.root.id, "Carry on.");
    expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref), t.sent("Carry on.")]).toEqual([2, 1, 1]);
    // Cut twice: one note, from the pickup.
    expect(t.cutNotes(cut.root)).toBe(1);
  }, 40_000);

  test("a failed pickup is not tried again by a later start; the person's reply in that run still continues it, after the go-on", async () => {
    const t = setup(VIBE);
    const a = await t.send("First SLOW job.");
    const b = await t.send("Second SLOW job.");
    await t.first.exit();
    t.set({ heldElsewhere: true });
    const second = t.inbox();
    await until("both pickups failed", () => t.loadsOf(a.ref).length === 1 && t.loadsOf(b.ref).length === 1);
    await Bun.sleep(300);
    t.set({});
    await second.reply(b.root.id, "Carry on.");
    const order = t.promptsOf(b.ref);
    expect(order.findIndex((text) => text.includes(RESTART_WORDS))).toBeLessThan(order.findIndex((text) => text.includes("Carry on.")));
    await until("those turns ended", async () => (await second.launch.runOf(b.root.id))?.state !== "working");
    await second.exit();
    t.inbox();
    await Bun.sleep(1_500);
    expect([t.loadsOf(a.ref).length, t.goOns(a.ref), t.loadsOf(b.ref).length, t.goOns(b.ref)]).toEqual([1, 0, 2, 1]);
  }, 40_000);

  test("an agent that cannot reload: one note says so, never that it goes on, and a later start says nothing more", async () => {
    const droid = AGENTS.find((a) => a.agent === "droid")!;
    const t = setup(droid);
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    t.set({ noLoad: true });
    const second = t.inbox();
    await until("the pickup said what came of it", () => t.restartNotes(cut.root).length > 0);
    await Bun.sleep(300);
    const name = droid.wakeAgent!.name;
    expect(t.restartNotes(cut.root)).toEqual([`${name} stopped when the Inbox restarted. ${name} can't reopen this session from the Inbox. Open in Terminal continues it there.`]);
    await second.exit();
    t.inbox();
    await Bun.sleep(1_000);
    expect([t.restartNotes(cut.root).length, t.loadsOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([1, 0, 0]);
  }, 40_000);

  test("an Inbox that ends during the pickup: one note, never that it goes on, and the next one does not pick it up", async () => {
    const t = setup(VIBE);
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    t.set({ loadMs: 1_500 });
    const second = t.inbox();
    await until("it loads", () => t.loadsOf(cut.ref).length === 1);
    const left = readFileSync(cut.record, "utf8");
    expect([JSON.parse(left).unsaid, t.restartNotes(cut.root)]).toEqual([true, []]);
    await second.exit(false);
    writeFileSync(cut.record, left);
    t.set({});
    t.inbox();
    await Bun.sleep(1_500);
    expect(t.restartNotes(cut.root)).toEqual([expect.stringMatching(/^\S.* stopped when the Inbox restarted\.( It didn't start again\.)?$/)]);
    expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([1, 0]);
  }, 40_000);

  test("the pickup waits for the last Inbox's process of the session to end, and ends one that does not", async () => {
    const t = setup(VIBE);
    const ordered = (ref: string, oldPid: number) => {
      const calls = t.fake.calls();
      const gone = calls.findIndex((call) => call.event === "stop" && call.pid === oldPid);
      const load = calls.map((call) => call.event === "call" && call.method === "session/load" && (call as { params?: { sessionId?: string } }).params?.sessionId === ref).lastIndexOf(true);
      return { gone, load, why: calls[gone]?.why };
    };
    // Slow to exit: it ends 1.5 s after its stdin closes.
    const cut = await t.send("Cut SLOW job.");
    const slow = t.pidOf("Cut SLOW job.");
    t.set({ lingerMs: 1_500 });
    await t.first.exit(false);
    const second = t.inbox();
    await until("it went on", () => t.goOns(cut.ref) === 1);
    const first = ordered(cut.ref, slow);
    expect(first.gone).toBeGreaterThanOrEqual(0);
    expect(first.load).toBeGreaterThan(first.gone);
    expect(first.why).toBe("stdin");

    // Never exits by itself: ended as close() ends it, then picked up.
    t.set({});
    await second.reply(cut.root.id, "More SLOW work.");
    const stuck = t.pidOf("More SLOW work.");
    t.set({ lingerMs: 600_000 });
    await second.exit(false);
    t.inbox();
    await until("it went on again", () => t.goOns(cut.ref) === 2, 15_000);
    const again = ordered(cut.ref, stuck);
    expect(again.load).toBeGreaterThan(again.gone);
    expect(again.why).toBe("SIGTERM");
  }, 40_000);

  test("Open in Terminal cancels the pickup before its process exists and while it loads: no go-on, now or after a restart", async () => {
    const t = setup(VIBE);
    const early = await t.send("Early SLOW job.");
    const loading = await t.send("Loading SLOW job.");
    // The last Inbox's agents linger, so each pickup waits on its process first ("Starting … again"); then a slow load.
    t.set({ lingerMs: 600_000 });
    await t.first.exit(false);
    t.set({ lingerMs: 600_000, loadMs: 1_500 });
    const second = t.inbox();
    await Bun.sleep(300);
    expect(await second.press(early.launchId, "open")).toBe(200);
    await until("it loads", () => t.loadsOf(loading.ref).length === 1, 15_000);
    expect(await second.press(loading.launchId, "open")).toBe(200);
    await Bun.sleep(2_000);
    t.set({});
    for (const one of [early, loading]) await second.reply(one.root.id, `On with ${one.launchId}.`);
    await Bun.sleep(300);
    expect([early, loading].map((one) => [t.loadsOf(one.ref).length, t.goOns(one.ref)])).toEqual([
      [1, 0],
      [2, 0],
    ]);
    // (The early one's old process never ended: the pickup's wait was called off.)
    await second.exit(false);
    t.inbox();
    await Bun.sleep(1_500);
    expect([early, loading].map((one) => [t.loadsOf(one.ref).length, t.goOns(one.ref)])).toEqual([
      [1, 0],
      [2, 0],
    ]);
  }, 60_000);

  test("Open in Terminal after a failed pickup: the next reply goes in without the go-on, and no later start loads it", async () => {
    const t = setup(VIBE);
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    t.set({ heldElsewhere: true });
    const second = t.inbox();
    await until("the pickup failed", () => t.loadsOf(cut.ref).length === 1);
    await Bun.sleep(300);
    expect(await second.press(cut.launchId, "open")).toBe(200);
    t.set({});
    await second.reply(cut.root.id, "Next step.");
    expect(t.goOns(cut.ref)).toBe(0);
    await until("that turn ended", async () => (await second.launch.runOf(cut.root.id))?.state !== "working");
    await second.exit();
    t.inbox();
    await Bun.sleep(1_500);
    expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([2, 0]);
  }, 40_000);

  test("Stop during \"Starting … again\": nothing loads, nothing is said, now or after a restart (while another cut one goes on)", async () => {
    const t = setup(VIBE);
    const cut = await t.send("Cut SLOW job.");
    const other = await t.send("Other SLOW job.");
    t.set({ lingerMs: 600_000 });
    await t.first.exit(false);
    const second = t.inbox();
    await Bun.sleep(100);
    expect(await second.press(cut.launchId, "stop")).toBe(200);
    await until("the other one went on", () => t.goOns(other.ref) === 1, 15_000);
    await Bun.sleep(500);
    expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([0, 0]);
    t.set({});
    await second.exit(false);
    t.inbox();
    await Bun.sleep(1_500);
    expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([0, 0]);
  }, 40_000);

  test("a record skipped at a start (the launch had failed) is not picked up by a later start once that clears", async () => {
    const t = setup(VIBE);
    const cut = await t.send("Cut SLOW job.");
    await t.first.exit();
    t.store.settleLaunch(cut.root.id, { error: { code: "failed", text: "It did not start.", at: new Date().toISOString() } });
    const second = t.inbox();
    await Bun.sleep(1_000);
    await second.exit();
    t.store.settleLaunch(cut.root.id, { error: null });
    t.inbox();
    await Bun.sleep(1_500);
    expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([0, 0]);
  }, 40_000);

  test("Windows: no pickup (the old process cannot be waited for); the person's reply continues it, and no later start picks it up", async () => {
    const t = setup(VIBE);
    const cut = await t.send("Cut SLOW job.");
    const starts = t.fake.starts().length;
    await t.first.exit();
    const second = t.inbox("win32");
    await Bun.sleep(1_500);
    expect([t.fake.starts().length, t.loadsOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([starts, 0, 0]);
    expect((await second.launch.runOf(cut.root.id))?.state).not.toBe("failed");
    await second.exit();
    t.inbox();
    await Bun.sleep(1_500);
    expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref)]).toEqual([0, 0]);
  }, 40_000);

  for (const how of ["missing", "hung"] as const) {
    test(`\`ps\` ${how}: the pickup still goes on once, signals nothing, never freezes the Inbox, and later replies work`, async () => {
      const t = setup(VIBE);
      const cut = await t.send("Cut SLOW job.");
      const left = await until("the turn's record", () => existsSync(cut.record) && readFileSync(cut.record, "utf8"));
      await t.first.exit();
      // The record names a process that still runs (as the last Inbox's agent would, had it not ended yet).
      const startedAt = Date.now();
      const old = Bun.spawn(["sleep", "60"], { stdout: "ignore", stderr: "ignore" });
      cleanup.push(() => old.kill("SIGKILL")); // inbox-guard: own child (a sleep)
      writeFileSync(cut.record, JSON.stringify({ ...JSON.parse(left), pid: old.pid, startedAt }));
      // `ps` is missing (Bun throws), or never answers.
      const realSpawn = Bun.spawn;
      const realSync = Bun.spawnSync;
      const isPs = (cmd: unknown) => Array.isArray(cmd) && cmd[0] === "ps";
      const missing = () => {
        throw new Error('Executable not found in $PATH: "ps"');
      };
      const spawnSpy = spyOn(Bun, "spawn").mockImplementation(((cmd: string[], options?: object) => (isPs(cmd) ? (how === "missing" ? missing() : realSpawn(["sleep", "20"], options as never)) : realSpawn(cmd, options as never))) as never);
      const syncSpy = spyOn(Bun, "spawnSync").mockImplementation(((cmd: string[], options?: object) => (isPs(cmd) ? (how === "missing" ? missing() : realSync(["sleep", "20"], options as never)) : realSync(cmd, options as never))) as never);
      cleanup.push(() => {
        spawnSpy.mockRestore();
        syncSpy.mockRestore();
      });
      const second = t.inbox();
      // The Inbox stays responsive while the pickup asks `ps`.
      let last = Date.now();
      let gap = 0;
      const beat = setInterval(() => {
        gap = Math.max(gap, Date.now() - last);
        last = Date.now();
      }, 50);
      cleanup.push(() => clearInterval(beat));
      await until("it went on", () => t.goOns(cut.ref) === 1, 15_000);
      expect(gap).toBeLessThan(1_000);
      expect([old.exitCode, old.signalCode]).toEqual([null, null]);
      await second.reply(cut.root.id, "Carry on.");
      expect([t.loadsOf(cut.ref).length, t.goOns(cut.ref), t.sent("Carry on.")]).toEqual([1, 1, 1]);
    }, 60_000);
  }
});
