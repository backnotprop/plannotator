/**
 * Antigravity routines over the real scheduled engine, launch engine (its real Antigravity host) and the started
 * sessions' wake, as inbox.ts wires it (routine runs included), against the fake `agy` (tests/helpers/fake-agy-launch.ts),
 * never the real one. No Inbox server is started.
 *
 * What it guards: a routine run with Antigravity starts `agy acp` in the routine's folder, its prompt goes in once,
 * an approval the run asks for is the permission card in the routine's thread, the run ends by itself and reads
 * `replied` once the agent posts in the thread.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_PERMISSION_ALLOW_ONCE } from "@plannotator/core/inbox-permission";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { installFakeAgyLaunch } from "../../tests/helpers/fake-agy-launch";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxScheduled } from "./inbox-scheduled";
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

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-scheduled-agy-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  // What this test changes in the process's own env, put back afterwards (no child env is built here).
  const before = ["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_ANTIGRAVITY_LAUNCH"].map((key) => [key, process.env[key]] as const);
  cleanup.push(() => {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const home = join(root, "home");
  const dataDir = join(root, "data");
  const folder = join(root, "project");
  for (const dir of [home, dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_ANTIGRAVITY_LAUNCH;

  const fake = installFakeAgyLaunch(join(root, "fake"), { turnMs: 120 });
  const path = `${fake.bin}:/usr/bin:/bin`;
  cleanup.push(() => {
    for (const start of fake.starts()) if (fake.alive(start.pid)) process.kill(start.pid, "SIGKILL"); // inbox-guard: own child (the fake agy)
  });
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "harbor", root: folder });
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    loginEnv: async () => ({ HOME: home, PATH: path }),
    ownEnv: () => ({ HOME: home, PATH: path }),
    installDirs: [],
    displayFolder: (p) => p,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    log: () => {},
    selfCommand: ["/opt/plannotator"],
  });
  cleanup.push(() => launch.stop());
  // As inbox.ts `launchedAntigravity`: launched roots and routine runs.
  const launched = () =>
    new Set(
      [...store.launchedRoots(), ...store.scheduledRunLaunches()]
        .filter((m) => m.launch?.agent === "antigravity" && !m.launch.deleted_at && m.to?.host === "antigravity")
        .map((m) => m.to!.session),
    );
  const wake = createInboxVibeWake({
    store,
    commandOf: (item) => ({ type: item.reply_to ? "reply" : "message", id: item.id, thread_id: item.thread_id, reply_to: item.reply_to ?? null, subject: item.subject ?? null, body: item.body, url: `http://127.0.0.1/#${item.thread_id}` }),
    deliver: (session, text, item, how) => launch.deliver("antigravity", session, text, item, how),
    steerable: (session) => launch.steerable("antigravity", session),
    launched,
    agent: { host: "antigravity", name: "Antigravity", claimDir: "antigravity-deliver" },
    log: () => {},
  });
  cleanup.push(() => wake.stop());
  const scheduled = createInboxScheduled({
    store,
    launch,
    on: () => true,
    launchOn: () => launch.settingsState().enabled,
    resolveProject: async () => project,
    recordAttachments: async () => [],
    displayFolder: (p) => p,
    log: () => {},
  });
  cleanup.push(() => scheduled.stop());
  return { store, project, folder, fake, launch, scheduled };
}

describe("Antigravity routines", () => {
  test("a run starts agy acp in the routine's folder, its prompt goes in once, its approval is the thread's card, and it ends replied", async () => {
    const t = setup();
    const { record } = await t.scheduled.create(
      { name: "Nightly audit", prompt: "APPROVE check the repo.", schedule: null, folder: { project_id: t.project.id }, agent: "antigravity", enabled: true },
      { kind: "person" },
    );
    expect(record.agent).toBe("antigravity");

    const { message: run } = await t.scheduled.runNow(record.id, { kind: "person" });
    expect(run.scheduled_run?.failed).toBeUndefined();
    await until("the prompt went in", () => t.fake.rpc("session/prompt").length === 1);
    expect(t.fake.starts().filter((s) => s.cwd === t.folder)).toHaveLength(1);
    expect(t.fake.promptTexts()[0]).toContain("APPROVE check the repo.");
    expect(t.scheduled.get(record.id).runs[0]).toMatchObject({ run: 1, outcome: "running" });

    // Nobody at the desk: the approval waits as a card in the routine's own thread; answered, the turn goes on.
    const card = await until("the approval card", () => {
      const id = t.store.threadMessageIds(run.thread_id).find((m) => t.store.message(m)!.author.kind === "agent" && t.store.questionsOf(m).length > 0);
      return id ? { id, q: t.store.questionsOf(id)[0]! } : null;
    });
    const picked = { v: 1 as const, key: card.q.key, kind: "single" as const, prompt: card.q.prompt, selected: [INBOX_PERMISSION_ALLOW_ONCE] };
    const saved = t.store.savePicks(card.id, [{ key: card.q.key, revision: card.q.revision, answer: picked }], { unsentOnly: true, confirmFull: false });
    t.store.sendReply(card.id, { idempotency_key: "allow", questions: [{ key: card.q.key, revision: saved[0]!.revision }] });
    await until("agy got the answer", () => {
      t.launch.sweep(true);
      return t.fake.answers().some((call) => call.method === "session/request_permission");
    });

    // The turn ends by itself; the agent's words in the thread are the run's reply.
    await until("the run ended", () => t.launch.runOfMessage(run.id) === null);
    t.store.sendMessage({ project_id: t.project.id, reply_to: run.id, author: { kind: "agent", host: "antigravity", session: t.store.message(run.id)!.to!.session, name: "Antigravity" }, body: "All checks green." });
    expect(t.scheduled.get(record.id).runs).toEqual([expect.objectContaining({ run: 1, outcome: "replied" })]);
    await Bun.sleep(300);
    expect(t.fake.rpc("session/prompt")).toHaveLength(1);
  }, 30_000);
});
