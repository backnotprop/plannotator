/**
 * An Inbox restart (or update) during a turn of an agent the Inbox runs over ACP (Antigravity, Mistral Vibe): the
 * agent runs on the Inbox's stdio, so the restart ends it mid-turn. The next Inbox loads that session again by itself
 * and tells it to go on, once: the cut turn's own words are never sent again, a turn that had ended is not run again, a
 * session the person stopped stays stopped, and a later restart after the turn ended starts nothing. Against the fake
 * `agy` and `vibe-acp` (tests/helpers), never the real ones; the real launch engine and wake. No Inbox server is started.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeAgyLaunch } from "../../tests/helpers/fake-agy-launch";
import { installFakeVibeLaunch } from "../../tests/helpers/fake-vibe-launch";
import { RESTART_WORDS } from "./inbox-coordinator-stop";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxVibeWake } from "./inbox-vibe-wake";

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

/** What the test reads of either fake. */
interface FakeAcp {
  bin: string;
  starts(): { pid: number }[];
  alive(pid: number): boolean;
  rpc(method?: string): { pid: number; method: string; params: Record<string, any> }[];
  promptTexts(): string[];
}

const AGENTS: { agent: "antigravity" | "mistral-vibe"; install: (root: string, state: { turnMs: number }) => FakeAcp; wakeAgent?: { host: string; name: string; claimDir: string } }[] = [
  { agent: "antigravity", install: installFakeAgyLaunch, wakeAgent: { host: "antigravity", name: "Antigravity", claimDir: "antigravity-deliver" } },
  { agent: "mistral-vibe", install: installFakeVibeLaunch },
];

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
  const path = `${fake.bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake agent)
  });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });

  /** One Inbox run: the launch engine and the agent's wake, on the same data dir as the runs before it. */
  const inbox = () => {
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
      selfCommand: ["/opt/plannotator"],
    });
    const wake = createInboxVibeWake({
      store,
      commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
      deliver: (session, text, item, how) => launch.deliver(which.agent, session, text, item, how),
      launched: () => new Set(store.launchedRoots().filter((m) => m.launch?.agent === which.agent && !m.launch.deleted_at && m.to?.host === which.agent).map((m) => m.to!.session)),
      ...(which.wakeAgent ? { agent: which.wakeAgent } : {}),
      log: () => {},
    });
    let down = false;
    /** The Inbox exits (a restart or an update): its agents' processes end with it. */
    const exit = async () => {
      if (down) return;
      down = true;
      wake.stop();
      launch.stop();
      for (const start of fake.starts()) await until("the agent ended with the Inbox", () => !fake.alive(start.pid));
    };
    cleanup.push(exit);
    return { launch, exit };
  };

  const first = inbox();
  const send = async (body: string) => {
    const target = first.launch.target({ launch: { agent: which.agent, project_id: project.id } })!;
    const prepared = await first.launch.prepare(target, { name: body, body, resolveProject: async () => project });
    const message = store.startPersonThread({ project_id: project.id, body, to: prepared.to, idempotency_key: `send-${body}`, thread_name: body, launch: prepared.launch }).message;
    first.launch.begin(message);
    const ref = await until("the session", () => store.message(message.id)!.launch!.session_ref);
    await until("its first turn", () => fake.promptTexts().some((text) => text.includes(body)));
    return { root: message, ref };
  };
  const loadsOf = (ref: string) => fake.rpc("session/load").filter((call) => call.params.sessionId === ref);
  const promptsOf = (ref: string) => fake.rpc("session/prompt").filter((call) => call.params.sessionId === ref).map((call) => JSON.stringify(call.params.prompt));
  return { store, fake, first, inbox, send, loadsOf, promptsOf };
}

describe("an Inbox restart during a turn of an ACP agent", () => {
  for (const which of AGENTS) {
    test(`${which.agent}: the cut turn goes on in the next Inbox, once; an ended turn and a stopped session start nothing`, async () => {
      const t = setup(which);
      const cut = await t.send("Cut SLOW job.");
      const done = await t.send("Short job.");
      const stopped = await t.send("Stopped SLOW job.");
      await until("the short turn ended", async () => (await t.first.launch.runOf(done.root.id))?.state !== "working");
      await until("the cut turn works", async () => (await t.first.launch.runOf(cut.root.id))?.state === "working");
      const stop = await t.first.launch.route(
        new Request(`http://127.0.0.1/api/inbox/launch/${stopped.root.launch!.id}/stop`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }),
        `/api/inbox/launch/${stopped.root.launch!.id}/stop`,
        "local",
      );
      expect(stop!.status).toBe(200);

      // The Inbox restarts mid-turn: the agent goes with it.
      await t.first.exit();
      const second = t.inbox();
      const go = await until("the cut session went on", () => t.promptsOf(cut.ref).find((text) => text.includes(RESTART_WORDS)));
      expect(go).toBeDefined();
      expect(t.loadsOf(cut.ref)).toHaveLength(1);
      // Its turn's own words went in once, before the restart; never again.
      expect(t.promptsOf(cut.ref).filter((text) => text.includes("Cut SLOW job."))).toHaveLength(1);
      await until("the gone-on turn ended", async () => (await second.launch.runOf(cut.root.id))?.state !== "working");
      await Bun.sleep(300);
      expect(t.promptsOf(cut.ref).filter((text) => text.includes(RESTART_WORDS))).toHaveLength(1);
      // An ended turn and the person's Stop: nothing loaded, nothing said.
      for (const other of [done, stopped]) {
        expect(t.loadsOf(other.ref)).toHaveLength(0);
        expect(t.promptsOf(other.ref)).toHaveLength(1);
      }
      expect(await second.launch.runOf(stopped.root.id)).toMatchObject({ state: "stopped" });

      // Restarted again once that turn ended: nothing was cut, nothing starts.
      const starts = t.fake.starts().length;
      await second.exit();
      t.inbox();
      await Bun.sleep(1_000);
      expect(t.fake.starts()).toHaveLength(starts);
      expect(t.promptsOf(cut.ref).filter((text) => text.includes(RESTART_WORDS))).toHaveLength(1);
    }, 40_000);
  }
});
