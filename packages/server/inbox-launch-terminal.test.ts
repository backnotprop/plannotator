/**
 * Open in Terminal while a reply waits on an agent the Inbox runs over ACP (Antigravity, Vibe, Muse Code), through the
 * real launch engine and wake against each agent's fake. What it guards: the Inbox starts no second agent on the
 * session Terminal has, whether the reply waited for the turn, was on its way into it (Send now), or waited on a
 * restart; the reply is kept, and the person's next one goes on here at once and takes it along, each once; a Terminal
 * that does not open leaves the reply going on here by itself. No Inbox server is started, and the osascript is a fake.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeAgyLaunch } from "../../tests/helpers/fake-agy-launch";
import { installFakeMuseLaunch } from "../../tests/helpers/fake-muse-launch";
import { installFakeGrokLaunch } from "../../tests/helpers/fake-grok-launch";
import { FAKE_ACP_CLIS, installFakeAcpCliLaunch } from "../../tests/helpers/fake-acp-cli-launch";
import { installFakeVibeLaunch } from "../../tests/helpers/fake-vibe-launch";
import { createInboxLaunch } from "./inbox-launch";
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

const AGENTS = {
  antigravity: { name: "Antigravity", claimDir: "antigravity-deliver", install: installFakeAgyLaunch },
  "mistral-vibe": { name: "Vibe", claimDir: "vibe-deliver", install: installFakeVibeLaunch },
  muse: { name: "Muse Code", claimDir: "muse-deliver", install: installFakeMuseLaunch },
  grok: { name: "Grok Build", claimDir: "grok-deliver", install: installFakeGrokLaunch },
  kiro: { name: "Kiro", claimDir: "kiro-deliver", install: (root: string, state: object) => installFakeAcpCliLaunch(root, FAKE_ACP_CLIS.kiro, state) },
  copilot: { name: "Copilot CLI", claimDir: "copilot-deliver", install: (root: string, state: object) => installFakeAcpCliLaunch(root, FAKE_ACP_CLIS.copilot, state) },
  devin: { name: "Devin", claimDir: "devin-deliver", install: (root: string, state: object) => installFakeAcpCliLaunch(root, FAKE_ACP_CLIS.devin, state) },
  droid: { name: "Droid", claimDir: "droid-deliver", install: (root: string, state: object) => installFakeAcpCliLaunch(root, FAKE_ACP_CLIS.droid, state) },
} as const;
type Agent = keyof typeof AGENTS;

function setup(agent: Agent) {
  const { name, claimDir, install } = AGENTS[agent];
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-terminal-")));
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
  const fake = install(join(root, "fake"), {});
  const path = `${fake.bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake agent)
  });
  /** Terminal opens, or does not; never the real one. */
  const terminal = (opens: boolean) => {
    writeFileSync(join(fake.bin, "osascript"), `#!/bin/sh\nexit ${opens ? 0 : 1}\n`);
    chmodSync(join(fake.bin, "osascript"), 0o755);
  };
  terminal(true);
  const clock = { ahead: 0 };
  const begun: string[] = [];
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path, VIBE_HOME: join(home, ".vibe"), PLANNOTATOR_TEST_SANDBOX: "1" }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    now: () => Date.now() + clock.ahead,
    // As inbox.ts wires it.
    onStart: (threadId) => {
      begun.push(threadId);
      setTimeout(() => void wake.sweep(), 0);
    },
    selfCommand: ["/opt/plannotator"],
  });
  cleanup.push(() => launch.stop());
  const wake = createInboxVibeWake({
    store,
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
    deliver: (session, text, item, how) => launch.deliver(agent, session, text, item, how),
    steerable: (session) => launch.steerable(agent, session),
    launched: () => new Set(store.launchedRoots().filter((m) => m.launch?.agent === agent && !m.launch.deleted_at && m.to?.host === agent).map((m) => m.to!.session)),
    agent: { host: agent, name, claimDir },
    now: () => Date.now() + clock.ahead,
    log: () => {},
  });
  cleanup.push(() => wake.stop());

  const press = (launchId: string, action: string) => {
    const at = `/api/inbox/launch/${launchId}/${action}`;
    return launch.route(new Request(`http://127.0.0.1${at}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), at, "local").then((response) => response!.status, (error: { code?: string }) => error.code);
  };
  /** The session processes, in the project's folder (Vibe's model list runs a throwaway one in home). */
  const starts = () => fake.starts().filter((start) => start.cwd === folder);
  /** How many prompts held these words. */
  const sent = (words: string) => fake.rpc("session/prompt").filter((call) => JSON.stringify(call.params.prompt).includes(words)).length;
  const reply = (rootId: string, words: string) => store.sendReply(rootId, { words, idempotency_key: words }).reply!.id;
  /** The engine and the wake look again and again, with any wait before a retry over. */
  const lookAgain = async () => {
    for (let i = 0; i < 25; i++) {
      clock.ahead += 31_000;
      launch.sweep(true);
      void wake.sweep();
      await Bun.sleep(100);
    }
  };
  /** An agent at work on a job that does not end by itself. */
  const working = async () => {
    const target = launch.target({ launch: { agent, project_id: project.id } })!;
    const body = "First SLOW job.";
    const prepared = await launch.prepare(target, { name: "Tidy", body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: "root", thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(message);
    await until("working", async () => (await launch.runOf(message.id))?.state === "working" && sent("First SLOW job.") === 1);
    // Past a start's first minute: from then a waiting reply starts an ended session again.
    clock.ahead = 120_000;
    return { id: message.id, launchId: store.message(message.id)!.launch!.id, session: store.message(message.id)!.to!.session, pid: starts()[0]!.pid };
  };
  const pending = (id: string) => !store.message(id)!.delivery;
  return { store, fake, launch, wake, clock, terminal, press, starts, sent, reply, begun, lookAgain, working, pending };
}

for (const agent of Object.keys(AGENTS) as Agent[]) {
  describe(`Open in Terminal, ${AGENTS[agent].name}`, () => {
    test("a reply waits for the turn: no second agent starts; the next reply goes on here and takes it along, each once", async () => {
      const t = setup(agent);
      const root = await t.working();
      const waited = t.reply(root.id, "Check the links.");
      await until("it waits for the turn", () => t.wake.waits(root.session));
      expect(await t.press(root.launchId, "open")).toBe(200);
      await until("the Inbox's agent ended", () => !t.fake.alive(root.pid));
      await t.lookAgain();
      expect(t.starts()).toHaveLength(1);
      expect(t.pending(waited)).toBe(true);

      const next = t.reply(root.id, "Go on here.");
      await until("both went in", () => (t.launch.sweep(true), !t.pending(waited) && !t.pending(next) && t.sent("Check the links.") > 0 && t.sent("Go on here.") > 0));
      expect([t.starts().length, t.sent("Check the links."), t.sent("Go on here.")]).toEqual([2, 1, 1]);
    }, 40_000);

    test("the next reply right after the press goes in with its start, behind no wait before a retry", async () => {
      const t = setup(agent);
      const root = await t.working();
      const waited = t.reply(root.id, "Check the links.");
      await until("it waits for the turn", () => t.wake.waits(root.session));
      expect(await t.press(root.launchId, "open")).toBe(200);
      await until("the Inbox's agent ended", () => !t.fake.alive(root.pid));
      const next = t.reply(root.id, "Go on here.");
      // Only the engine looks, and the clock is the real one from here: 20 s is still well short of the 30 s wait before
      // a retry this guards against, and leaves a busy lane room to start the agent again.
      await until("both went in", () => (t.launch.sweep(true), !t.pending(waited) && !t.pending(next) && t.sent("Check the links.") > 0 && t.sent("Go on here.") > 0), 20_000);
      expect([t.starts().length, t.sent("Check the links."), t.sent("Go on here.")]).toEqual([2, 1, 1]);
    }, 40_000);

    test("Terminal does not open: the reply that waited goes on here by itself", async () => {
      const t = setup(agent);
      t.terminal(false);
      const root = await t.working();
      const waited = t.reply(root.id, "Check the links.");
      await until("it waits for the turn", () => t.wake.waits(root.session));
      expect(await t.press(root.launchId, "open")).not.toBe(200);
      await until("it went in", () => (t.launch.sweep(true), !t.pending(waited) && t.sent("Check the links.") > 0), 8_000);
      expect([t.starts().length, t.sent("Check the links.")]).toEqual([2, 1]);
    }, 40_000);

    test("pressed while a restart is under way, with a second reply written since: that start is called off and none follows", async () => {
      const t = setup(agent);
      const root = await t.working();
      expect(await t.press(root.launchId, "stop")).toBe(200);
      await until("stopped", () => !t.fake.alive(root.pid));
      const first = t.reply(root.id, "Check the links.");
      await until("the restart began", () => (t.launch.sweep(true), t.begun.length === 2));
      const second = t.reply(root.id, "And the images.");
      expect(await t.press(root.launchId, "open")).toBe(200);
      await t.lookAgain();
      expect(t.starts().length).toBeLessThanOrEqual(2);
      expect(t.starts().filter((start) => t.fake.alive(start.pid))).toHaveLength(0);
      expect([t.pending(first), t.pending(second), t.sent("Check the links."), t.sent("And the images.")]).toEqual([true, true, 0, 0]);
    }, 40_000);
  });
}

describe("Open in Terminal after Send now, Antigravity", () => {
  test("agy had not taken the reply: no second agy starts, and the reply is kept, unmarked", async () => {
    const t = setup("antigravity");
    t.fake.set({ secondPrompt: "ignore" });
    const root = await t.working();
    const pressed = t.reply(root.id, "Check the links.");
    await until("Send now is offered", () => t.wake.waits(root.session)?.steerable);
    t.store.requestDeliverNow(pressed);
    await until("it was sent", () => t.sent("Check the links.") === 1);
    expect(await t.press(root.launchId, "open")).toBe(200);
    await until("the Inbox's agy ended", () => !t.fake.alive(root.pid));
    await t.lookAgain();
    expect(t.starts()).toHaveLength(1);
    expect([t.pending(pressed), t.store.message(pressed)!.deliver_now_at ?? null]).toEqual([true, null]);
  }, 40_000);
});
