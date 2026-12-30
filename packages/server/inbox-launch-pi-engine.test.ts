/**
 * Pi through the real launch engine (inbox-launch.ts with its own hosts, no test host), against the fake `pi`
 * (tests/helpers/fake-pi/), never the real one. What each test guards: To offers "Pi" once `pi` and Plannotator's
 * Pi extension are there, and only then; a Send starts one `pi --mode rpc` in the chosen project's folder, with the
 * thread's name as one argument whatever it holds, and the thread addressed to that Pi session; the session's
 * extension polls the bridge as that session and takes the root; the spawn env keeps the login's own names but no
 * Plannotator name other than the two it sets, and no outer Pi session's markers. A small bridge stands in for the
 * Inbox's: no Inbox is started.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { coordinatorWatchStateOf } from "../../tests/helpers/coordinator-watch-state";
import { installFakePi } from "../../tests/helpers/fake-pi";
import { stubBridge } from "../../tests/helpers/stub-bridge";
import { createInboxLaunch } from "./inbox-launch";
import { PI_STOPPED_NOTE } from "./inbox-launch-pi";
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

function setup(options: { folderName?: string } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-pi-engine-")));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home");
  const bin = join(root, "bin");
  const dataDir = join(root, "data");
  const folder = join(root, options.folderName ?? "project");
  for (const dir of [home, bin, dataDir, folder]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  // The engine reads launch's switch from this data dir's config.json.
  const before = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  cleanup.push(() => {
    if (before === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
    else process.env.PLANNOTATOR_DATA_DIR = before;
  });
  const fake = installFakePi({ bin, state: join(root, "fake-pi"), home, config: {} });
  cleanup.push(() => void fake.stopAll());
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "project", root: folder });
  const bridge = stubBridge(dataDir, store);
  cleanup.push(() => bridge.stop());
  const path = `${bin}:/usr/bin:/bin`;
  /** How far the engine's clock is ahead of the wall clock (past the start's grace). */
  const clock = { ahead: 0 };
  /** A launch engine over this data dir: the Inbox, or the Inbox after a restart. */
  const makeLaunch = () => {
  const made = createInboxLaunch({
    store,
    live: { runStateOf: (session) => bridge.runStateOf(session) },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: process.platform,
    // The login shell carries a name of its own, an outer Pi session's markers and Plannotator's own names.
    loginEnv: async () => ({ HOME: home, PATH: path, LOGIN_ONLY: "from-login", PI_SESSION_ID: "outer-session", PI_MODEL: "outer/model", PLANNOTATOR_PORT: "1", PLANNOTATOR_TEST_SANDBOX: "1" }),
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
  cleanup.push(() => made.stop());
  return made;
  };
  const launch = makeLaunch();
  return { store, project, folder, dataDir, fake, bridge, launch, clock, makeLaunch };
}

describe("Pi through the launch engine, against the fake pi", () => {
  test("To offers Pi once pi and Plannotator's Pi extension are there, and not before", async () => {
    const { fake, launch } = setup();
    expect((await launch.composeBlock())!.agents).toContainEqual({ agent: "pi", name: "Pi", scratch_trusted: true });

    const absent = setup();
    absent.fake.setInstalled(false);
    expect((await absent.launch.composeBlock())!.agents.map((a) => a.agent)).not.toContain("pi");

    const noExtension = setup();
    noExtension.fake.setExtension(false);
    expect((await noExtension.launch.composeBlock())!.agents.map((a) => a.agent)).not.toContain("pi");
    expect(fake.calls().some((call) => call.argv.includes("--version"))).toBe(true);
  });

  test("Send starts Pi in the project's folder, the thread's name one argument, the thread addressed to that session, which takes the root", async () => {
    const { store, project, folder, dataDir, fake, bridge, launch } = setup({ folderName: `pro'ject $(touch x) "y"` });
    // Pi keeps working on the root, so the line shows the session's own live state.
    fake.configure({ hold: true });
    const name = `--mode json; $(touch pwned) 'q' "dq"`;
    const target = launch.target({ launch: { agent: "pi", project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name, body: "Tidy the readme.", resolveProject: async () => project });
    expect(prepared.launch.agent).toBe("pi");
    const root = store.startPersonThread({ project_id: project.id, body: "Tidy the readme.", to: prepared.to, idempotency_key: "send-1", thread_name: name, launch: prepared.launch }).message;
    launch.begin(root);

    const session = await until("the session", () => store.message(root.id)!.launch!.session_ref);
    const [start] = fake.starts();
    expect(start!.argv).toEqual(["--mode", "rpc", "--session-id", session, "--name", name]);
    expect(start!.cwd).toBe(folder);
    expect(store.message(root.id)!.to).toEqual({ host: "pi", session });
    expect(start!.inboxTool).toBe("1");
    expect(start!.dataDir).toBe(dataDir);
    expect(start!.env).toContain("LOGIN_ONLY");
    expect(start!.env.filter((n) => n.startsWith("PLANNOTATOR_")).sort()).toEqual(["PLANNOTATOR_DATA_DIR", "PLANNOTATOR_INBOX_TOOL"]);
    expect(start!.env).not.toContain("PI_SESSION_ID");
    expect(start!.env).not.toContain("PI_MODEL");

    // The session connects back: its extension polls as that session and takes the root as its first turn.
    await until("the root delivered", () => fake.delivered().includes(root.id));
    expect(bridge.polls.has(session)).toBe(true);
    await until("the root marked delivered to that session", () => store.message(root.id)!.delivery);
    expect(store.message(root.id)!.delivery).toMatchObject({ host: "pi", session });
    await until("the line follows that session: working", async () => (await launch.runOf(root.id))?.state === "working");
  });

  /** Send to a new Pi session whose extension does not connect: started, with its session id. */
  async function sendUnconnected(t: ReturnType<typeof setup>) {
    t.fake.configure({ noConnect: true });
    const target = t.launch.target({ launch: { agent: "pi", project_id: t.project.id } })!;
    const prepared = await t.launch.prepare(target, { name: "Tidy", body: "Tidy the readme.", resolveProject: async () => t.project });
    const root = t.store.startPersonThread({ project_id: t.project.id, body: "Tidy the readme.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: prepared.launch }).message;
    t.launch.begin(root);
    const session = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    return { root, session };
  }

  /** The reply starts Pi again on the same session, and the new one takes the root and the reply. */
  async function replyContinues(t: ReturnType<typeof setup>, launch: ReturnType<typeof setup>["launch"], root: InboxMessage, session: string) {
    t.fake.configure({ noConnect: false });
    const { reply } = t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-1" });
    const again = await until("a second start", () => t.fake.starts()[1]);
    expect(again.argv.slice(0, 4)).toEqual(["--mode", "rpc", "--session-id", session]);
    await until("the root and the reply delivered", () => t.fake.delivered().includes(root.id) && t.fake.delivered().includes(reply.id));
    launch.sweep(true);
    expect(t.fake.starts()).toHaveLength(2);
  }

  test("a Pi that ends before it ever connected: the line says a reply continues it, and a reply does", async () => {
    const t = setup();
    const { root, session } = await sendUnconnected(t);
    const pid = t.fake.starts()[0]!.pid;
    process.kill(pid, "SIGKILL"); // inbox-guard: own child (the test's fake Pi, not an Inbox)
    await until("it ended", () => !t.fake.alive(pid));
    await until("the host saw it end", async () => (t.clock.ahead = 120_000, (await t.launch.runOf(root.id))?.state === "stopped"));
    expect((await t.launch.runOf(root.id))?.cause).toMatch(/^Pi ended on its own \(exit \d+\)\. Your reply continues it\.$/);
    await replyContinues(t, t.launch, root, session);
  }, 30_000);

  test("the Inbox restarted before Pi connected: the line says a reply continues it, and a reply does", async () => {
    const t = setup();
    const { root, session } = await sendUnconnected(t);
    // The Inbox stops (its Pi with it) and starts again.
    await t.launch.stop();
    await until("the first Pi ended", () => !t.fake.alive(t.fake.starts()[0]!.pid));
    const after = t.makeLaunch();
    t.clock.ahead = 120_000;
    expect(await after.runOf(root.id)).toMatchObject({ state: "stopped", cause: PI_STOPPED_NOTE });
    await replyContinues(t, after, root, session);
  }, 30_000);

  test("a Pi that runs but never connected: the line offers Try again, and a reply starts nothing beside it", async () => {
    const t = setup();
    const { root } = await sendUnconnected(t);
    t.clock.ahead = 120_000;
    expect(await t.launch.runOf(root.id)).toMatchObject({ state: "failed", cause: "Started, but not connected to the Inbox. Is Plannotator's extension on in that folder?" });
    t.store.sendReply(root.id, { words: "Hello?", idempotency_key: "reply-1" });
    await Bun.sleep(500);
    t.launch.sweep(true);
    await Bun.sleep(200);
    expect(t.fake.starts()).toHaveLength(1);
  }, 30_000);

  test("a turn that ends in a provider error: the line says Pi couldn't answer, with one note; the coordinator's watch reads it as failed; the next good turn clears it", async () => {
    const t = setup();
    t.fake.configure({ turnError: "401 expired" });
    const target = t.launch.target({ launch: { agent: "pi", project_id: t.project.id } })!;
    const prepared = await t.launch.prepare(target, { name: "Tidy", body: "Tidy the readme.", resolveProject: async () => t.project });
    const root = t.store.startPersonThread({ project_id: t.project.id, body: "Tidy the readme.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: prepared.launch }).message;
    t.launch.begin(root);
    const notes = () =>
      t.store
        .threadMessageIds(root.id)
        .map((id) => t.store.message(id)!)
        .filter((m) => m.author.kind === "agent")
        .map((m) => m.body);
    await until("the note", () => notes().length > 0);
    const failed = await until("the line", async () => {
      t.launch.sweep(true);
      const run = await t.launch.runOf(root.id);
      return run?.state === "failed" && run;
    });
    expect(failed).toMatchObject({ state: "failed", turn_error: true });
    // The run was for the person's own message (the extension took the root): Try again is offered.
    expect(failed.no_retry).toBeUndefined();
    for (let i = 0; i < 3; i++) t.launch.sweep(i % 2 === 0);
    expect(notes()).toEqual(["Pi's turn ended with an error: 401 expired"]);
    expect(coordinatorWatchStateOf(root.thread_id, failed)).toBe("failed");

    t.fake.configure({ turnError: null });
    const { reply } = t.store.sendReply(root.id, { words: "Try once more.", idempotency_key: "reply-good" });
    await until("the reply delivered", () => t.fake.delivered().includes(reply.id) && t.store.message(reply.id)!.delivery);
    await until("the line cleared", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));
    expect(notes()).toHaveLength(1);
  }, 30_000);

  test("a run that fails on a Ship note the extension handed it: the line offers no Try again", async () => {
    const t = setup();
    const target = t.launch.target({ launch: { agent: "pi", project_id: t.project.id } })!;
    const prepared = await t.launch.prepare(target, { name: "Tidy", body: "Tidy the readme.", resolveProject: async () => t.project });
    const root = t.store.startPersonThread({ project_id: t.project.id, body: "Tidy the readme.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: prepared.launch }).message;
    t.launch.begin(root);
    await until("the root delivered", () => t.fake.delivered().includes(root.id) && t.store.message(root.id)!.delivery);
    await until("the first run ended", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));
    t.fake.configure({ turnError: "401 expired" });
    const ship = t.store.tellShip(root.thread_id, { body: "The PR's checks failed.", to: t.store.message(root.id)!.to!, ship_note: { ship: "shp_1", kind: "watch" } })!;
    await until("the Ship note delivered", () => t.fake.delivered().includes(ship.id) && t.store.message(ship.id)!.delivery);
    const failed = await until("the line", async () => {
      t.launch.sweep(true);
      const run = await t.launch.runOf(root.id);
      return run?.state === "failed" && run;
    });
    expect(failed).toMatchObject({ state: "failed", turn_error: true, no_retry: true });
  }, 30_000);

  test("after Pi restarts, a run that fails before the extension says which item it took offers no Try again (never the answered one); one that says so first does", async () => {
    const t = setup();
    const post = (launchId: string, what: "stop" | "retry") =>
      t.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/${what}`, { method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, body: JSON.stringify({ server_session: "srv" }) }), `/api/inbox/launch/${launchId}/${what}`, "local");
    const target = t.launch.target({ launch: { agent: "pi", project_id: t.project.id } })!;
    const prepared = await t.launch.prepare(target, { name: "Tidy", body: "Tidy the readme.", resolveProject: async () => t.project });
    const root = t.store.startPersonThread({ project_id: t.project.id, body: "Tidy the readme.", to: prepared.to, idempotency_key: "send-1", thread_name: "Tidy", launch: prepared.launch }).message;
    t.launch.begin(root);
    const session = await until("the session", () => t.store.message(root.id)!.launch!.session_ref);
    // The root is taken and answered; then Stop, and a reply starts a new Pi on the same session.
    await until("the root taken", async () => (t.launch.sweep(true), t.fake.delivered().includes(root.id) && (await t.launch.runOf(root.id))?.state === "working"));
    await until("the root's run ended", async () => (t.launch.sweep(true), (await t.launch.runOf(root.id)) === null));
    const launchId = t.store.message(root.id)!.launch!.id;
    expect((await post(launchId, "stop"))!.status).toBe(200);
    await until("the first Pi ended", () => !t.fake.alive(t.fake.starts()[0]!.pid));
    t.fake.configure({ turnError: "No API key for provider openai", deliveredLate: true });
    const { reply } = t.store.sendReply(root.id, { words: "Please go on.", idempotency_key: "reply-1" });
    await until("a second Pi", () => t.fake.starts()[1]);
    await until("the reply said delivered, late", () => t.fake.delivered().includes(reply.id) && t.store.message(reply.id)!.delivery);
    const lineOf = () =>
      until("the line", async () => {
        t.launch.sweep(true);
        const run = await t.launch.runOf(root.id);
        return run?.state === "failed" && run;
      });
    // The item the session took last when the run failed was the root, answered before the restart: not this run's.
    expect(await lineOf()).toMatchObject({ state: "failed", turn_error: true, no_retry: true });
    const pressed = (await (await post(launchId, "retry"))!.json()) as { run: { state: string } | null };
    expect(pressed.run).toMatchObject({ state: "failed", no_retry: true });
    t.launch.sweep(true);
    const sentAgain = () =>
      t.store
        .threadMessageIds(root.id)
        .map((id) => t.store.message(id)!)
        .filter((m) => m.sent_again_to)
        .map((m) => m.id);
    expect(sentAgain()).toEqual([]);

    // A run whose item the extension named first: Try again sends that one again.
    t.fake.configure({ deliveredLate: false });
    const { reply: next } = t.store.sendReply(root.id, { words: "And the changelog.", idempotency_key: "reply-2" });
    await until("the next reply delivered", () => t.fake.delivered().includes(next.id) && t.store.message(next.id)!.delivery);
    const failed = await until("its line", async () => {
      const run = await lineOf();
      return run.no_retry === undefined && run;
    });
    expect(failed).toMatchObject({ state: "failed", turn_error: true });
    await post(launchId, "retry");
    expect(sentAgain()).toEqual([next.id]);
    expect(t.store.message(next.id)!.sent_again_to).toBe(session);
  }, 30_000);
});
