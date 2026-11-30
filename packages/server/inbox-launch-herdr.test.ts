/**
 * Start in Herdr (Settings → Agents' "Start new agents in" Herdr: inbox-launch.ts with inbox-herdr.ts), end to end
 * against a stand-in Herdr Core on a temp socket (tests/helpers/fake-herdr.ts). The failures these guard: the agent
 * started twice (in Herdr and in the background); the person's message on a command line; a send that fails because
 * Herdr isn't running, isn't installed or is too old (it starts in the background, and the line says which); a
 * routine's run started in Herdr; Stop that leaves the agent running, ends another terminal, or calls the host's stop;
 * a reply to an ended agent restarted in the background instead of in Herdr, or not at all; Open in Terminal or an
 * attach command for one in Herdr (a second copy); Settings that says Herdr is ready when it isn't.
 *
 * A real launch engine over a temp data dir with the engine's fake host (tests/helpers/fake-launch-host.ts). No real
 * Herdr is reached.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_HERDR_MAY_RUN, INBOX_RUN_IN_HERDR_OPEN, INBOX_RUN_IN_HERDR_NO_TAB } from "@plannotator/core/inbox-launch-choice";
import { INBOX_RUN_START_GRACE_MS } from "@plannotator/core/inbox-run-line";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { startFakeHerdr, type FakeHerdr, type FakeHerdrOptions } from "../../tests/helpers/fake-herdr";
import { createInboxHerdr } from "./inbox-herdr";
import { createInboxLaunch } from "./inbox-launch";
import { INBOX_REX_RESUME_AFTER_BOOT_MS } from "./inbox-rex-resume";

const kills = (core: FakeHerdr) => core.calls.filter((call) => call.method === "terminal.kill").map((call) => call.params);

const restore: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of restore.splice(0).reverse()) await undo();
});

function setEnv(name: string, value: string) {
  const before = process.env[name];
  process.env[name] = value;
  restore.push(() => {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  });
}

async function until(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

async function setup(options: { startIn?: "inbox" | "herdr"; herdr?: FakeHerdrOptions | "none"; installed?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-launch-herdr-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "harbor");
  const loginBin = join(root, "login-bin");
  for (const dir of [dataDir, home, folder, loginBin]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true, startIn: options.startIn ?? "herdr" } }));
  const fakeCore: FakeHerdr | null = options.herdr === "none" ? null : await startFakeHerdr(options.herdr ?? {});
  if (fakeCore) restore.push(() => fakeCore.stop());
  const herdr = createInboxHerdr({ socketPath: fakeCore?.socketPath ?? join(root, "no-core.sock"), installed: () => options.installed ?? true, helloTimeoutMs: 300, callTimeoutMs: 500, runTimeoutMs: 500 });
  const clock = { now: Date.parse("2026-11-30T09:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "harbor", root: folder });
  const fake = fakeLaunchHost();
  const processes = { listing: "  1     0 /sbin/launchd\n" as string | null };
  const ended: number[] = [];
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: "darwin",
    loginEnv: async () => ({ HOME: home, PATH: loginBin }),
    ownEnv: () => ({ HOME: home, PATH: "" }),
    installDirs: [],
    displayFolder: (path) => path,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    selfCommand: ["plannotator"],
    hosts: () => [fake.host],
    herdr,
    processListing: async () => processes.listing,
    endProcess: (pid) => (ended.push(pid), true),
    now: () => clock.now,
  });
  restore.push(() => launch.stop());
  const request = (path: string, method: "GET" | "POST", body?: Record<string, unknown>) =>
    launch.route(new Request(`http://127.0.0.1${path}`, { method, headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, ...(body ? { body: JSON.stringify({ serverSession: "srv", ...body }) } : {}) }), path, "local");
  const post = (id: string, action: string) => request(`/api/inbox/launch/${id}/${action}`, "POST", {});
  const send = async (words = "Tidy the changelog, then tell me.", background = false) => {
    const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
    const prepared = await launch.prepare(target, { name: "Tidy", body: words, resolveProject: async () => project, background });
    const message = store.startPersonThread({ project_id: project.id, body: words, to: prepared.to, idempotency_key: `send-${words.length}-${background}`, thread_name: "Tidy", launch: prepared.launch }).message;
    launch.begin(message);
    await until(() => !!store.message(message.id)!.launch!.session_ref || !!store.message(message.id)!.launch!.error);
    return { root: store.message(message.id)!, id: prepared.launch.id };
  };
  const runs = () => fakeCore?.calls.filter((call) => call.method === "terminal.run") ?? [];
  return { store, clock, project, fake, fakeCore, launch, processes, ended, post, send, request, runs, loginBin, folder };
}

describe("Start in Herdr", () => {
  test("Herdr chosen and running: one terminal.run runs the agent's own command in its folder and the project's space; nothing starts in the background", async () => {
    const { fake, send, runs, loginBin, folder, launch } = await setup();
    const words = "Tidy the changelog, then tell me.";
    const { root } = await send(words);
    expect(fake.calls).toEqual(["rexCommand new"]);
    expect(runs()).toHaveLength(1);
    const params = runs()[0]!.params;
    expect(params).toMatchObject({ cwd: folder, no_parent: true, outlive_parent: true });
    expect(String(params.line)).toContain(`PATH='${loginBin}'`);
    expect(String(params.line)).toContain("fake-agent --session session-r1");
    // The message reaches it through its own channel: never on the command line.
    expect(String(params.line)).not.toContain("changelog");
    expect(root.to).toEqual({ host: FAKE, session: "session-r1" });
    expect(root.launch).toMatchObject({ session_ref: "session-r1", herdr: { terminal: "t1" } });
    expect(await launch.runOf(root.thread_id)).toMatchObject({ state: "starting", herdr: { started: true, stops: true }, attach_command: null });
  });

  test("a routine's run, or the Inbox chosen: Herdr is never asked", async () => {
    const routine = await setup();
    const { root } = await routine.send("The nightly run.", true);
    expect(routine.fakeCore!.calls).toEqual([]);
    expect(root.launch!.herdr).toBeUndefined();
    const inbox = await setup({ startIn: "inbox" });
    await inbox.send();
    expect(inbox.fakeCore!.calls).toEqual([]);
    expect(inbox.fake.calls).toEqual(["start Tidy"]);
  });

  test("Herdr installed but not running: it starts in the background, and the line says Herdr isn't open", async () => {
    const { fake, send, launch } = await setup({ herdr: "none" });
    const { root } = await send();
    expect(fake.calls).toEqual(["rexCommand new", "start Tidy"]);
    expect(root.launch!.herdr).toEqual({ unavailable: true });
    expect((await launch.runOf(root.thread_id))?.herdr).toEqual({ unavailable: true });
  });

  test("Herdr not on this computer: background, and the line says so", async () => {
    const { fake, send } = await setup({ herdr: "none", installed: false });
    const { root } = await send();
    expect(fake.calls).toEqual(["rexCommand new", "start Tidy"]);
    expect(root.launch!.herdr).toEqual({ missing: true });
  });

  test("Herdr too old, or refusing the run: background, refused, and no terminal is left behind", async () => {
    const old = await setup({ herdr: { version: "0.1.12" } });
    expect((await old.send()).root.launch!.herdr).toEqual({ refused: true });
    expect(old.runs()).toEqual([]);
    expect(old.fake.calls).toContain("start Tidy");
    const refusing = await setup({ herdr: { refuse: { "terminal.run": "invalid_params" } } });
    expect((await refusing.send()).root.launch!.herdr).toEqual({ refused: true });
    expect(refusing.fake.calls).toContain("start Tidy");
  });

  test("a run Herdr never answered: counted as started in Herdr (it may run), never started twice, never \"Started in Herdr\"; Stop says the Inbox doesn't know its tab", async () => {
    const { fake, send, post, launch } = await setup({ herdr: { hangOn: ["terminal.run"] } });
    const { root, id } = await send();
    expect(fake.calls).toEqual(["rexCommand new"]);
    expect(root.launch).toMatchObject({ session_ref: "session-r1", herdr: {} });
    // No terminal known: the line keeps "Starting … in Herdr…", and never says it opened there.
    expect((await launch.runOf(root.thread_id))?.herdr).toEqual({});
    await expect(post(id, "stop")).rejects.toMatchObject({ code: "launch_in_rex", message: INBOX_RUN_IN_HERDR_NO_TAB });
  });

  test("a slow first start that made its terminal without answering in time: found by its label, so Stop still ends it", async () => {
    const { clock, fake, fakeCore, store, send, post, launch } = await setup({ herdr: { runThen: "hang" } });
    const { root, id } = await send();
    expect(fake.calls).toEqual(["rexCommand new"]);
    expect(root.launch!.herdr).toMatchObject({ terminal: "t1", own: { created_ms: fakeCore!.terminals[0]!.created_ms } });
    expect((await launch.runOf(root.thread_id))?.herdr).toMatchObject({ started: true, stops: true });
    fake.poll("session-r1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-r1" });
    await post(id, "stop");
    expect(kills(fakeCore!)).toEqual([{ terminal: "t1" }]);
  });

  test("Stop ends its own terminal in Herdr (never the host's stop, never another launch's terminal); the line says stopped", async () => {
    const { clock, fake, fakeCore, store, send, post } = await setup();
    const { root, id } = await send();
    // Another terminal beside it, of the person's own.
    const persons = fakeCore!.personRun();
    fake.poll("session-r1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-r1" });
    const stopped = (await (await post(id, "stop"))!.json()) as { run: { state: string; stopped_by_person?: boolean } };
    expect(kills(fakeCore!)).toEqual([{ terminal: "t1" }]);
    expect(fakeCore!.terminals[0]!.state).toBe("finished");
    expect(persons.state).toBe("live");
    expect(fake.calls.filter((call) => call.startsWith("stop "))).toEqual([]);
    expect(stopped.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  });

  test("Stop after Herdr counts from t1 again (wiped, or on another machine): the person's own terminal at that address is never ended; the run counts as ended", async () => {
    const { clock, fake, fakeCore, store, send, post, ended } = await setup();
    const { root, id } = await send();
    fake.poll("session-r1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-r1" });
    fakeCore!.reset();
    const persons = fakeCore!.personRun();
    expect(persons.address).toBe(store.message(root.id)!.launch!.herdr!.terminal!);
    const stopped = (await (await post(id, "stop"))!.json()) as { run: { state: string } };
    expect(kills(fakeCore!)).toEqual([]);
    expect(persons.state).toBe("live");
    expect(ended).toEqual([]);
    expect(stopped.run.state).toBe("stopped");
  });

  test("Stop after a reboot brought its kept terminal back as a new shell: that shell is never ended", async () => {
    const { clock, fake, fakeCore, store, send, post } = await setup();
    const { root, id } = await send();
    fake.poll("session-r1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-r1" });
    fakeCore!.keepAsShell("t1");
    await post(id, "stop");
    expect(kills(fakeCore!)).toEqual([]);
    expect(fakeCore!.terminals[0]!.state).toBe("live");
  });

  test("Stop while Herdr is about to bring back its lost program (its holder died): Herdr ends it for good, and it never comes back", async () => {
    const { clock, fake, fakeCore, store, send, post } = await setup();
    const { root, id } = await send();
    fake.poll("session-r1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-r1" });
    fakeCore!.loseProgram("t1");
    const stopped = (await (await post(id, "stop"))!.json()) as { run: { state: string } };
    expect(kills(fakeCore!)).toEqual([{ terminal: "t1" }]);
    expect(stopped.run.state).toBe("stopped");
    fakeCore!.keepAsShell("t1");
    expect(fakeCore!.terminals[0]!.state).toBe("finished");
  });

  test("a reply right after a restart, while Herdr is about to bring back the agent's lost program: it waits, and no second agent starts on the session", async () => {
    const { clock, fake, fakeCore, store, send, runs, launch } = await setup();
    const { root } = await send();
    fake.poll("session-r1", false, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-r1" });
    const answer = store.sendMessage({ project_id: root.project_id, author: { kind: "agent", host: FAKE, session: "session-r1", name: "Fake Agent" }, body: "Done.", reply_to: root.id, idempotency_key: "answer" }).message;
    fakeCore!.loseProgram("t1", "server_stop");
    fake.ended("session-r1");
    clock.now += INBOX_RUN_START_GRACE_MS + 1_000;
    const asked = () => fakeCore!.calls.filter((call) => call.method === "terminal.get").length;
    const before = asked();
    store.sendReply(answer.id, { words: "One more thing.", idempotency_key: "reply-1" });
    await until(() => asked() > before);
    await Bun.sleep(50);
    expect(runs()).toHaveLength(1);
    expect((await launch.runOf(root.thread_id))?.herdr?.held).toBe("may_run");
    expect(kills(fakeCore!)).toEqual([]);
  });

  test("Try again after a start Herdr never answered, whose terminal it made late: found by its label, so no second agent starts, and Stop can end it", async () => {
    const { clock, fakeCore, store, send, post, runs } = await setup({ herdr: { hangOn: ["terminal.run"] } });
    // Herdr's clock and the Inbox's are the same one.
    clock.now = Date.now();
    const { root, id } = await send();
    expect(root.launch!.herdr).toEqual({});
    fakeCore!.startHung();
    clock.now += INBOX_REX_RESUME_AFTER_BOOT_MS + INBOX_RUN_START_GRACE_MS + 1_000;
    await expect(post(id, "retry")).rejects.toMatchObject({ code: "launch_in_rex", message: INBOX_HERDR_MAY_RUN });
    expect(runs()).toHaveLength(1);
    expect(store.message(root.id)!.launch!.herdr).toMatchObject({ terminal: "t1", own: { created_ms: fakeCore!.terminals[0]!.created_ms } });
    await post(id, "stop");
    expect(kills(fakeCore!)).toEqual([{ terminal: "t1" }]);
  });

  test("a launch record without what tells its terminal apart (written before the Inbox kept it): Stop never ends the terminal at its address", async () => {
    const { clock, fake, fakeCore, store, send, post } = await setup();
    const { root, id } = await send();
    store.settleLaunch(root.id, { to: root.to!, session_ref: "session-r1", herdr: { terminal: "t1" } });
    fake.poll("session-r1", true, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-r1" });
    await post(id, "stop");
    expect(kills(fakeCore!)).toEqual([]);
    expect(fakeCore!.terminals[0]!.state).toBe("live");
  });

  test("Herdr owns it: no attach command, and Open in Terminal answers with Herdr's words", async () => {
    const { send, post, launch } = await setup();
    const { root, id } = await send();
    expect(launch.attachOf(root.thread_id)).toBeNull();
    await expect(post(id, "open")).rejects.toMatchObject({ code: "launch_in_rex", message: INBOX_RUN_IN_HERDR_OPEN });
  });

  test("a reply to an agent whose Herdr terminal ended starts it again in a new terminal in the same space, as the same session", async () => {
    const { clock, fake, fakeCore, store, send, runs } = await setup();
    const { root } = await send();
    fake.poll("session-r1", false, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-r1" });
    const answer = store.sendMessage({ project_id: root.project_id, author: { kind: "agent", host: FAKE, session: "session-r1", name: "Fake Agent" }, body: "Done.", reply_to: root.id, idempotency_key: "answer" }).message;
    // Its tab was closed in Herdr: the program ended, and the session stops polling.
    fakeCore!.finish("t1");
    fake.ended("session-r1");
    clock.now += INBOX_REX_RESUME_AFTER_BOOT_MS + 1_000;
    store.sendReply(answer.id, { words: "One more thing.", idempotency_key: "reply-1" });
    await until(() => runs().length === 2);
    expect(fake.calls).toContain("rexCommand resume");
    expect(fake.calls).not.toContain("resume session-r1");
    expect(String(runs()[1]!.params.line)).toContain("--session session-r1");
    expect(runs()[1]!.params.labels).toEqual(runs()[0]!.params.labels);
    await until(() => store.message(root.id)!.launch!.herdr?.terminal === "t2");
  });

  test("a reply after Herdr gave the agent's old address to a terminal of the person's own: that terminal isn't read as the agent still running; it starts again and the person's terminal is left alone", async () => {
    const { clock, fake, fakeCore, store, send, runs } = await setup();
    const { root } = await send();
    fake.poll("session-r1", false, clock.now);
    store.recordDelivery(root.id, { host: FAKE, session: "session-r1" });
    const answer = store.sendMessage({ project_id: root.project_id, author: { kind: "agent", host: FAKE, session: "session-r1", name: "Fake Agent" }, body: "Done.", reply_to: root.id, idempotency_key: "answer" }).message;
    fake.ended("session-r1");
    fakeCore!.reset();
    const persons = fakeCore!.personRun();
    // Soon after this Inbox started: only Herdr's word that its terminal ended lets it start again now.
    store.sendReply(answer.id, { words: "One more thing.", idempotency_key: "reply-1" });
    await until(() => runs().length === 2);
    expect(String(runs()[1]!.params.line)).toContain("--session session-r1");
    expect(kills(fakeCore!)).toEqual([]);
    expect(persons.state).toBe("live");
    await until(() => store.message(root.id)!.launch!.herdr?.terminal === "t2");
  });

  test("Settings → Agents' read says whether Herdr is here, open and new enough; start_in herdr is saved", async () => {
    const ready = await setup();
    const read = async (s: Awaited<ReturnType<typeof setup>>) => ((await (await s.request("/api/inbox/launch/settings", "GET"))!.json()) as { launch: Record<string, unknown> }).launch;
    expect(await read(ready)).toMatchObject({ start_in: "herdr", herdr_here: true, herdr_open: true, herdr_agents: expect.arrayContaining([FAKE]) });
    expect((await read(ready)).herdr_old).toBeUndefined();
    expect(await read(await setup({ herdr: { version: "0.1.9" } }))).toMatchObject({ herdr_here: true, herdr_open: true, herdr_old: true });
    expect(await read(await setup({ herdr: "none" }))).toMatchObject({ herdr_here: true, herdr_open: false });
    expect(await read(await setup({ herdr: "none", installed: false }))).toMatchObject({ herdr_here: false, herdr_open: false });
    const inbox = await setup({ startIn: "inbox" });
    expect((await inbox.request("/api/inbox/launch/settings", "POST", { start_in: "herdr" }))!.status).toBe(200);
    expect(await read(inbox)).toMatchObject({ start_in: "herdr" });
  });
});
