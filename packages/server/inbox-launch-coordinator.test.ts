/**
 * The launch engine's reach for a coordinator (inbox-launch.ts `threadRun`, `stopThread`, `retryThread`;
 * inbox-coordinator-stop.ts calls them), on a real engine over a temp data dir with the engine's test fake host. What
 * each test guards: a coordinator's stop is the person's own Stop (the host's stop, its questions withdrawn) but its
 * line never says "You stopped"; the coordinator's note starts the same session again, as the person's reply does
 * (`resume`, never a second `start`); the person's own Stop still reads as theirs, a coordinator's stop after it never
 * relabels it, and it outlives an Inbox restart with the reply it held; a coordinator reaches only the thread root's own
 * launch; a live, idle agent reads as a launch with no line (not "no launch"); Try again refuses a launch that did not fail.
 * Through the coordinator's verbs: a restart's note goes to the root's own session, and once the person took the thread
 * over with a session of their own, restart and stop are refused and nothing is resumed, yet the list and `agent` read the thread stopped once the person's
 * own agent there is (a stopped agent never reads working). A kept Stop (the person's or a
 * coordinator's) is cleared by a poll of the session started again, the first one after an Inbox restart too; a
 * coordinator's Stop outlives a restart as not the person's, so the reply that waited does not start it by itself.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createCoordinatorRun } from "./inbox-coordinator-run";
import { createInboxThreadAgents } from "./inbox-thread-agent";
import { doingOf, type CoordinatorThreadIn } from "@plannotator/shared/inbox/coordinator-view";
import { agentStopped, personStoppedRefusal } from "./inbox-coordinator-stop";
import { createInboxCoordinatorRoutes } from "./inbox-coordinator-routes";
import { createInboxCoordinators } from "./inbox-coordinators";
import { createCoordinatorItems } from "./inbox-coordinator-items";
import { createCoordinatorWatch } from "./inbox-coordinator-watch";
import { createInboxLaunch } from "./inbox-launch";
import { INBOX_REX_RESUME_AFTER_BOOT_MS } from "./inbox-rex-resume";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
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
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

/** A thread the engine started with the fake host, its session connected and resting after one answer. `fresh()`: the
 * Inbox restarted, a new engine over the same store, with a host that has seen no polls since. */
async function started(hostOptions: Parameters<typeof fakeLaunchHost>[0] = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-launch-coordinator-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "ledger");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const clock = { now: Date.parse("2026-12-04T09:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "ledger", root: folder });
  const fake = fakeLaunchHost(hostOptions);
  // The engine's `onStart`, as inbox.ts wires it to the watch (`watchOver` sets it).
  const hooks = { onStart: (_threadId: string) => {} };
  const engine = (host: ReturnType<typeof fakeLaunchHost>) => {
    const made = createInboxLaunch({
      store,
      live: { runStateOf: () => null },
      dataDir,
      serverSession: "srv",
      homeDir: home,
      platform: "darwin",
      loginEnv: async () => ({ HOME: home, PATH: "" }),
      ownEnv: () => ({ HOME: home, PATH: "" }),
      installDirs: [],
      displayFolder: (path) => path,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status = 200) => Response.json(body, { status }),
      onChange: () => {},
      onStart: (threadId) => hooks.onStart(threadId),
      selfCommand: ["plannotator"],
      hosts: () => [host.host],
      now: () => clock.now,
    });
    restore.push(() => made.stop());
    return made;
  };
  const launch = engine(fake);
  const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Ledger rounding bug", body: "Fix the rounding.", resolveProject: async () => project });
  const thread = store.startPersonThread({ project_id: project.id, body: "Fix the rounding.", to: prepared.to, idempotency_key: "send-1", thread_name: "Ledger rounding bug", launch: prepared.launch }).message;
  launch.begin(thread);
  await until(() => store.message(thread.id)!.launch!.session_ref === "f1");
  fake.poll("session-f1", true, clock.now);
  store.recordDelivery(thread.id, { host: FAKE, session: "session-f1" });
  store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: "On it.", reply_to: thread.id, idempotency_key: "answer-1" });
  fake.poll("session-f1", false, clock.now);
  const fresh = () => {
    launch.stop();
    const host = fakeLaunchHost();
    return { host, launch: engine(host) };
  };
  const personStop = async (engineNow = launch, launchId = prepared.launch.id) => {
    const req = new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/stop`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) });
    await engineNow.route(req, `/api/inbox/launch/${launchId}/stop`, "local");
  };
  // The run line's Try again.
  const personRetry = async (launchId = prepared.launch.id) => {
    const req = new Request(`http://127.0.0.1/api/inbox/launch/${launchId}/retry`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) });
    return launch.route(req, `/api/inbox/launch/${launchId}/retry`, "local");
  };
  return { store, clock, fake, launch, thread, prepared, project, dataDir, fresh, personStop, personRetry, hooks };
}

/** The coordinator's run verbs over the real store and engine, wired as inbox.ts wires them; `thread` on its list as started. */
function coordinatorOver(w: Awaited<ReturnType<typeof started>>, engine = w.launch) {
  const coordinators = createInboxCoordinators(w.dataDir);
  const c = coordinators.make({ thread_id: "msg_chat", name: "Release week" });
  coordinators.add(c.id, { thread_id: w.thread.id, how: "started", from_message_id: null });
  const run = createCoordinatorRun({
    coordinators,
    root: (threadId) => w.store.message(threadId),
    threadOwner: (threadId) => w.store.threadOwner(threadId),
    agents: createInboxThreadAgents({ store: w.store, appWriter: (id) => engine.appWriter(id), continues: () => [], there: () => true, selfId: () => null }),
    handedOn: (threadId) => w.store.threadHolder(threadId)?.message_id !== threadId,
    projects: () => w.store.listProjects(),
    trusts: () => true,
    home: "/home/charlie",
    start: async () => {
      throw new Error("no start here");
    },
    tell: (threadId, input) => w.store.tellAsCoordinator(threadId, input),
    newestChatMessage: () => null,
    launches: { run: (id, session) => engine.threadRun(id, session), root: (id) => engine.rootRun(id), stop: (id) => engine.stopThread(id), retry: (id) => engine.retryThread(id) },
    now: () => w.clock.now,
  });
  const verb = (name: "stop" | "restart") => run({ verb: name, thread: w.thread.id }, coordinators.get(c.id)!, "ses_coord");
  return { verb, coordinators, c };
}

/** What the host was asked to start or resume. */
const startsOf = (calls: string[]) => calls.filter((call) => call.startsWith("resume") || call.startsWith("start "));

test("a coordinator's stop is the host's Stop, never read as the person's; its note starts the same session again", async () => {
  const { store, clock, fake, launch, thread } = await started();
  // Live and resting: a launch, with no line.
  expect(launch.threadRun(thread.id)).toEqual({ run: null });
  expect(launch.threadRun("msg_nothing")).toBeNull();

  const run = await launch.stopThread(thread.id);
  expect(fake.calls.slice(-2)).toEqual(["stop f1", "withdrawAll f1"]);
  expect(run).toMatchObject({ state: "stopped", stopped_by_person: false });
  expect(launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: false });

  // The coordinator's note (its `restart`, or a `tell`): the same session is resumed, no new start.
  clock.now += 1_000;
  const note = store.tellAsCoordinator(thread.id, { body: "Go on where you left off.", to: { host: FAKE, session: "session-f1" }, coordinator_note: { coordinator: "coo_x", name: "Coordinator", host: "claude-code", kind: "tell" } });
  expect(note).not.toBeNull();
  await until(() => fake.calls.includes("resume f1"));
  expect(fake.calls.filter((call) => call.startsWith("start "))).toEqual(["start Ledger rounding bug"]);
  expect(launch.threadRun(thread.id)!.run).toMatchObject({ state: "starting", again: true });
});

test("closing a finished agent whose host could not stop it says so, and the launch is not marked stopped", async () => {
  const { store, fake, launch, thread } = await started();
  fake.faults.stopFails = "no such job";
  await expect(launch.stopSession("session-f1")).rejects.toMatchObject({ code: "close_failed" });
  expect(store.message(thread.id)!.launch!.stopped ?? null).toBeNull();
  expect(launch.threadRun(thread.id)).toEqual({ run: null });
  delete fake.faults.stopFails;
  expect(await launch.stopSession("session-f1")).toMatchObject({ state: "stopped", stopped_by_person: false });
});

test("closing an agent its host ended answers with the agent's own exit code (143 on SIGTERM): closed, never close_failed", async () => {
  const { fake, launch, thread } = await started({ reportsEnd: true });
  fake.faults.stopExit = 143;
  expect(await launch.stopSession("session-f1")).toMatchObject({ state: "stopped", stopped_by_person: false });
  expect(launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped" });
});

test("the person's own Stop still reads as theirs, a coordinator's stop after it too; Try again refuses a launch that did not fail", async () => {
  const { launch, thread, personStop } = await started();
  await personStop();
  expect(launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  // A coordinator's stop never relabels the person's.
  await launch.stopThread(thread.id);
  expect(launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  expect(personStoppedRefusal(launch.rootRun(thread.id))?.code).toBe("stopped_by_person");
  await expect(launch.retryThread(thread.id)).rejects.toThrow("That launch did not fail.");
  await expect(launch.stopThread("msg_nothing")).rejects.toThrow(/did not start/);
});

for (const restarted of [false, true]) {
  test(`two replies wait at the person's Stop and they take back the newer${restarted ? ", after an Inbox restart" : ""}: the older is still held, and nothing starts until they write again`, async () => {
    const { store, clock, thread, fresh, personStop, fake } = await started();
    clock.now += 1_000;
    store.sendReply(thread.id, { words: "Also check refunds.", idempotency_key: "reply-older" });
    clock.now += 1_000;
    const newer = store.sendReply(thread.id, { words: "And the totals.", idempotency_key: "reply-newer" }).reply;
    await personStop();
    clock.now += 10 * 60_000;
    const now = restarted ? fresh() : { host: fake };
    const starts = () => now.host.calls.filter((call) => call.startsWith("resume") || call.startsWith("start ")).length;
    const before = starts();
    store.takeBack(newer.id);
    await Bun.sleep(150);
    expect(starts()).toBe(before);
    clock.now += 1_000;
    store.sendReply(thread.id, { words: "Go on.", idempotency_key: "reply-go" });
    await until(() => now.host.calls.includes("resume f1"));
  });
}

test("the person's Stop outlives an Inbox restart: still theirs, a coordinator still refused, the reply it held still held", async () => {
  const { store, clock, thread, fresh, personStop } = await started();
  // A reply of theirs waits when they press Stop: it is held for their next reply, never a start of its own.
  clock.now += 1_000;
  const held = store.sendReply(thread.id, { words: "Also check refunds.", idempotency_key: "reply-held" }).reply;
  await personStop();
  expect(store.message(thread.id)!.launch).toMatchObject({ stopped_by_person_at: new Date(clock.now).toISOString(), held_reply: held.id });

  clock.now += 10 * 60_000;
  const after = fresh();
  expect(after.launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  expect(personStoppedRefusal(after.launch.threadRun(thread.id))?.code).toBe("stopped_by_person");
  expect(personStoppedRefusal(after.launch.rootRun(thread.id))?.code).toBe("stopped_by_person");
  await Bun.sleep(150);
  expect(after.host.calls.filter((call) => call.startsWith("resume") || call.startsWith("start"))).toEqual([]);

  // Their own next reply starts it again (the held one along), and the kept Stop is gone from the record.
  clock.now += 1_000;

  store.sendReply(thread.id, { words: "Go on.", idempotency_key: "reply-go" });
  await until(() => after.host.calls.includes("resume f1"));
  expect(store.message(thread.id)!.launch!.stopped_by_person_at).toBeUndefined();
  expect(store.message(thread.id)!.launch!.held_reply).toBeUndefined();
});

test("a coordinator's stop and restart act on the thread root's own launch, never a session the person started there later", async () => {
  const { store, clock, fake, launch, thread, project } = await started();
  // The person replies in the thread to a new session of their own.
  const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Ledger rounding bug", body: "Try it my way.", resolveProject: async () => project });
  clock.now += 1_000;
  const { reply } = store.sendReply(thread.id, { words: "Try it my way.", idempotency_key: "reply-own", to: prepared.to, launch: prepared.launch, took_over: true });
  launch.begin(reply);
  await until(() => store.message(reply.id)!.launch!.session_ref === "f2");
  fake.poll("session-f2", true, clock.now);
  // The coordinator's stop reaches its own session (f1), never the person's (f2).
  await launch.stopThread(thread.id);
  expect(fake.calls.filter((call) => call.startsWith("stop "))).toEqual(["stop f1"]);
  expect(launch.rootRun(thread.id)!.run).toMatchObject({ state: "stopped" });
});

test("restart through the coordinator's verbs: its note goes to its own session (f1), which the engine resumes", async () => {
  const w = await started();
  const coordinator = coordinatorOver(w);
  await coordinator.verb("stop");
  w.clock.now += 1_000;
  expect(await coordinator.verb("restart")).toMatchObject({ json: { how: "note", words_sent: true } });
  const note = w.store.windowThread(w.thread.id)!.messages.at(-1)!;
  expect(note.to).toMatchObject({ host: FAKE, session: "session-f1" });
  await until(() => w.fake.calls.includes("resume f1"));
});

test("after the person takes the thread over with a session of their own and stops it, a coordinator's restart and stop are refused, and nothing is resumed", async () => {
  const w = await started();
  const { store, clock, fake, launch, thread, project } = w;
  const coordinator = coordinatorOver(w);
  // 1. The coordinator stops its own agent (f1).
  await coordinator.verb("stop");
  expect(fake.calls).toContain("stop f1");
  // 2. The person replies with a new session of their own (f2), which answers.
  const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
  const mine = await launch.prepare(target, { name: "Ledger rounding bug", body: "Mine.", resolveProject: async () => project });
  clock.now += 1_000;
  const { reply } = store.sendReply(thread.id, { words: "Mine.", idempotency_key: "reply-own", to: mine.to, launch: mine.launch, took_over: true });
  launch.begin(reply);
  await until(() => store.message(reply.id)!.launch!.session_ref === "f2");
  clock.now += 1_000;
  fake.poll("session-f2", true, clock.now);
  store.recordDelivery(reply.id, { host: FAKE, session: "session-f2" });
  store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session: "session-f2", name: "Fake Agent" }, body: "Doing it my way.", reply_to: reply.id, idempotency_key: "answer-2" });
  fake.poll("session-f2", false, clock.now);
  // 3. The person presses Stop on f2.
  await w.personStop(launch, mine.launch.id);
  expect(store.message(reply.id)!.launch!.stopped_by_person_at).toBeTruthy();
  // 4. The coordinator's restart, and its stop: refused; the thread is the person's now.
  clock.now += 2_000;
  await expect(coordinator.verb("restart")).rejects.toMatchObject({ code: "person_took_over" });
  await expect(coordinator.verb("stop")).rejects.toMatchObject({ code: "person_took_over" });
  launch.threadRun(thread.id);
  await Bun.sleep(150);
  launch.threadRun(thread.id);
  expect(startsOf(fake.calls)).toEqual(["start Ledger rounding bug", "start Ledger rounding bug"]);
  expect(launch.rootRun(thread.id)).toMatchObject({ taken_over: true, run: { state: "stopped" } });
});

test("a thread the person took over reads stopped once their agent is: in the coordinator's list and its agent view, while restart is refused", async () => {
  const w = await started();
  const { store, clock, fake, launch, thread, project } = w;
  // The coordinator's agent (f1) runs on; the person replies in the thread to a new session of their own (f2).
  const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
  const mine = await launch.prepare(target, { name: "Ledger rounding bug", body: "Mine.", resolveProject: async () => project });
  clock.now += 1_000;
  const { reply } = store.sendReply(thread.id, { words: "Mine.", idempotency_key: "reply-own", to: mine.to, launch: mine.launch, took_over: true });
  launch.begin(reply);
  await until(() => store.message(reply.id)!.launch!.session_ref === "f2");
  fake.poll("session-f2", true, clock.now);
  const { verb, coordinators, c } = coordinatorOver(w);
  // What `agent <thread>` reads (inbox-coordinator-agent.ts), with `stopped` as inbox.ts wires it.
  const doing = () => {
    const entry = coordinators.get(c.id)!.managed.find((m) => m.thread_id === thread.id)!;
    const t: CoordinatorThreadIn = { entry, thread: null, row: null, owner: null, agent: null, agentHere: false, steps: null, stopped: agentStopped(launch.threadRun(thread.id)) };
    return doingOf(t).doing;
  };
  expect(doing()).not.toBe("stopped");
  // The person presses Stop on f2.
  await w.personStop(launch, mine.launch.id);

  // The list (`stopped_threads`, as inbox.ts wires it) and `agent` read the thread stopped, never working.
  const routes = createInboxCoordinatorRoutes({
    on: () => true,
    coordinators,
    root: () => null,
    knownAgent: () => true,
    projectExists: () => true,
    stopped: (id) => agentStopped(launch.threadRun(id)),
    fromDeviceDoor: () => false,
    readBody: async () => ({}),
    json: (body, status = 200) => Response.json(body, { status }),
    serverSession: "srv",
  });
  const listed = await routes(new Request("http://127.0.0.1/api/inbox/coordinators", { headers: { "Sec-Fetch-Site": "same-origin" } }), "/api/inbox/coordinators");
  const wire = (await listed!.json()) as { coordinators: { id: string; stopped_threads?: string[] }[] };
  expect(wire.coordinators.find((one) => one.id === c.id)!.stopped_threads).toEqual([thread.id]);
  expect(doing()).toBe("stopped");

  // Its restart still refuses the thread: the person's now.
  await expect(verb("restart")).rejects.toMatchObject({ code: "person_took_over" });
});

test("a person's Stop is cleared by a poll from the session started again by hand, with no Inbox restart", async () => {
  // Its last polls still read live after the Stop: only a poll past them is the session started again.
  const { store, clock, fake, launch, thread, personStop } = await started({ liveAfterStop: true });
  await personStop();
  expect(store.message(thread.id)!.launch!.stopped_by_person_at).toBeTruthy();
  expect(launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  clock.now += 60_000;
  fake.poll("session-f1", true, clock.now);
  expect(launch.threadRun(thread.id)!.run?.state).not.toBe("stopped");
  await until(() => store.message(thread.id)!.launch!.stopped_by_person_at === undefined);
});

test("after an Inbox restart, the first poll of the session started again by hand clears the person's Stop, and a reply resumes nothing", async () => {
  const { store, clock, thread, fresh, personStop } = await started();
  await personStop();
  clock.now += 10 * 60_000;
  const after = fresh();
  // Not polled since the restart: still the person's Stop.
  expect(after.launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  // The person starts the session by hand: its first poll here, busy.
  after.host.pollNew("session-f1", true, clock.now);
  expect(after.launch.threadRun(thread.id)!.run?.state).not.toBe("stopped");
  await until(() => store.message(thread.id)!.launch!.stopped_by_person_at === undefined);
  expect(personStoppedRefusal(after.launch.rootRun(thread.id))).toBeNull();
  // A reply of theirs while it works goes to the live session: nothing resumed beside it.
  clock.now += 1_000;
  store.sendReply(thread.id, { words: "And refunds.", idempotency_key: "reply-busy" });
  after.launch.threadRun(thread.id);
  await Bun.sleep(150);
  after.launch.threadRun(thread.id);
  expect(startsOf(after.host.calls)).toEqual([]);
});

test("a coordinator's Stop outlives an Inbox restart, as not the person's: the reply that waited does not start it by itself", async () => {
  const { store, clock, thread, launch, fresh } = await started();
  clock.now += 1_000;
  const waiting = store.sendReply(thread.id, { words: "Also check refunds.", idempotency_key: "reply-held" }).reply;
  await launch.stopThread(thread.id);
  expect(store.message(thread.id)!.launch).toMatchObject({ stopped_by_coordinator_at: new Date(clock.now).toISOString(), held_reply: waiting.id });
  expect(store.message(thread.id)!.launch!.stopped_by_person_at).toBeUndefined();

  clock.now += 10 * 60_000;
  const after = fresh();
  expect(after.launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: false });
  expect(personStoppedRefusal(after.launch.rootRun(thread.id))).toBeNull();
  expect(agentStopped(after.launch.threadRun(thread.id))).toBe(true);
  await Bun.sleep(150);
  after.launch.threadRun(thread.id);
  expect(startsOf(after.host.calls)).toEqual([]);

  // The person's next reply starts it again (the held one along), and the kept Stop is gone from the record.
  // Past the wait after a restart: a copy the person resumed by hand may still run until then.
  clock.now += INBOX_REX_RESUME_AFTER_BOOT_MS;

  store.sendReply(thread.id, { words: "Go on.", idempotency_key: "reply-go" });
  await until(() => after.host.calls.includes("resume f1"));
  expect(store.message(thread.id)!.launch!.stopped_by_coordinator_at).toBeUndefined();
  expect(store.message(thread.id)!.launch!.held_reply).toBeUndefined();
});

test("whose Stop the record keeps: the person's wins over a coordinator's, before or after it", async () => {
  for (const order of [["person", "coordinator"], ["coordinator", "person"]] as const) {
    const w = await started();
    for (const by of order) await (by === "person" ? w.personStop() : w.launch.stopThread(w.thread.id));
    expect(typeof w.store.message(w.thread.id)!.launch!.stopped_by_person_at).toBe("string");
    expect(w.store.message(w.thread.id)!.launch!.stopped_by_coordinator_at).toBeUndefined();
    w.clock.now += 10 * 60_000;
    const after = w.fresh();
    expect(after.launch.threadRun(w.thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  }
});

/**
 * The Inbox's wake of a coordinator whose own session ended (coordinator-wake.ts) over the real engine: its watch note
 * to that session is what starts it again (the engine's respawn, `resume`, never a second start), and the person's own
 * Stop is never undone by it.
 */
function watchOver(w: Awaited<ReturnType<typeof started>>) {
  const coordinators = createInboxCoordinators(w.dataDir);
  const c = coordinators.make({ thread_id: w.thread.id, name: "Release week" });
  // A reminder that came due: urgent news with no held thread to fake.
  coordinators.addReminder(c.id, { kind: "at", at: new Date(w.clock.now - 60_000).toISOString(), thread_id: null, on: null, quiet_ms: null, note: "Look at the deploy" }, new Date(w.clock.now - 120_000));
  const watch = createCoordinatorWatch({
    on: () => true,
    coordinators,
    items: createCoordinatorItems(w.dataDir),
    look: () => null,
    threads: () => [],
    run: (id) => w.launch.threadRun(id)?.run ?? null,
    takenOver: () => false,
    owner: (id) => w.store.threadOwner(id),
    chatLive: (one) => w.launch.threadRun(one.thread_id)?.run === null,
    chat: (one) => ({ thread: w.store.windowThread(one.thread_id), session: "session-f1", summary: null, activity: [] }),
    note: (one, to, body) => !!w.store.tellAsCoordinator(one.thread_id, { body, to, coordinator_note: { coordinator: one.id, name: "Release week", host: to.host, kind: "watch" } }),
    chatRun: (one) => w.launch.threadRun(one.thread_id)?.run ?? null,
    wakePending: (one, session) => w.store.pendingReplies(session).some((m) => m.thread_id === one.thread_id && m.coordinator_note?.kind === "watch"),
    log: () => {},
    now: () => w.clock.now,
    setTimer: () => ({}),
    clearTimer: () => {},
  });
  restore.push(() => watch.close());
  w.hooks.onStart = (threadId) => watch.agentStarted(threadId);
  return { watch, c, coordinators };
}

test("the run line's Try again of a coordinator whose wake did not start it: its \"not running\" goes at once, before the watch looks again", async () => {
  const w = await started();
  w.fake.ended("session-f1");
  w.clock.now += 5 * 60_000;
  await until(() => w.launch.threadRun(w.thread.id)?.run?.state === "stopped");
  w.fake.faults.resumeFails = "It did not start again.";
  const { watch, c, coordinators } = watchOver(w);
  // Still owed something once the due reminder went (as a held thread would keep it watched).
  coordinators.addReminder(c.id, { kind: "at", at: new Date(w.clock.now + 3_600_000).toISOString(), thread_id: null, on: null, quiet_ms: null, note: "Look at the release notes" }, new Date(w.clock.now));
  // The wake's note starts it again, and that start fails: the run line offers Try again, the top line says why.
  expect(watch.check()).toBe(1);
  await until(() => w.launch.threadRun(w.thread.id)?.run?.state === "failed");
  watch.check();
  expect(watch.notRunning(c.id)).toMatchObject({ why: "failed" });
  // The person's Try again on the run line (the launch's own route, not the coordinator's Restart): no look in between.
  w.fake.faults.resumeFails = null;
  const res = await w.personRetry();
  expect(res?.status).toBe(200);
  expect(watch.notRunning(c.id)).toBeNull();
  await until(() => w.fake.calls.filter((call) => call === "resume f1").length === 2);
  // The next look agrees: it runs.
  watch.check();
  expect(watch.notRunning(c.id)).toBeNull();
});

test("a coordinator whose session ended by itself is started again by the watch's note for urgent news: the same session resumed", async () => {
  const w = await started();
  w.fake.ended("session-f1");
  w.clock.now += 5 * 60_000;
  await until(() => w.launch.threadRun(w.thread.id)?.run?.state === "stopped");
  expect(w.launch.threadRun(w.thread.id)!.run).toMatchObject({ stopped_by_person: false });
  const { watch, c } = watchOver(w);
  expect(watch.check()).toBe(1);
  await until(() => w.fake.calls.includes("resume f1"));
  expect(startsOf(w.fake.calls)).toEqual(["start Ledger rounding bug", "resume f1"]);
  expect(watch.notRunning(c.id)).toBeNull();
});

test("the person stopped the coordinator's session: the watch writes nothing and resumes nothing, and says it is not running", async () => {
  const w = await started();
  await w.personStop();
  expect(w.launch.threadRun(w.thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  const { watch, c } = watchOver(w);
  expect(watch.check()).toBe(0);
  await Bun.sleep(20);
  expect(startsOf(w.fake.calls)).toEqual(["start Ledger rounding bug"]);
  expect(watch.notRunning(c.id)).toMatchObject({ why: "stopped_by_you", reminders: 1 });
  // Their Restart: the note goes, and the same session is resumed.
  expect(watch.restart(c.id)).toBe(true);
  await until(() => w.fake.calls.includes("resume f1"));
  expect(watch.notRunning(c.id)).toBeNull();
  // A second press (another window, a double click) once it runs: nothing more is written, nothing started again.
  const watchNotes = () => w.store.windowThread(w.thread.id)!.messages.filter((m) => m.coordinator_note?.kind === "watch").length;
  const before = watchNotes();
  expect(watch.restart(c.id)).toBe(true);
  await Bun.sleep(20);
  expect(watchNotes()).toBe(before);
  expect(startsOf(w.fake.calls)).toEqual(["start Ledger rounding bug", "resume f1"]);
});

/** The person's assistant's words passed on to the session (inbox-assistant-relay.ts), as the relay stores them. */
const assistantNote = (w: Awaited<ReturnType<typeof started>>) =>
  w.store.tellAsCoordinator(w.thread.id, { body: "Also cover refunds.", to: { host: FAKE, session: "session-f1" }, coordinator_note: { coordinator: "cloud.0123456789ab", name: "Charlie's dot", host: "cloud-dot", kind: "assistant" } })!;

test("a session the person stopped is never started again by their assistant's note: it waits for the person's own reply", async () => {
  const w = await started();
  await w.personStop();
  w.clock.now += 1_000;
  const note = assistantNote(w);
  w.launch.threadRun(w.thread.id);
  await Bun.sleep(150);
  w.launch.threadRun(w.thread.id);
  expect(startsOf(w.fake.calls)).toEqual(["start Ledger rounding bug"]);
  expect(w.launch.threadRun(w.thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  // The person's own reply starts it again, and the note goes with it.
  w.clock.now += 1_000;
  w.store.sendReply(w.thread.id, { words: "Go on.", idempotency_key: "reply-after-note" });
  await until(() => w.fake.calls.includes("resume f1"));
  expect(w.store.pendingReplies("session-f1").map((m) => m.id)).toContain(note.id);
});

test("a session that merely ended is started again by the assistant's note, as by the person's reply", async () => {
  const w = await started();
  w.fake.ended("session-f1");
  w.clock.now += 10 * 60_000;
  assistantNote(w);
  await until(() => w.fake.calls.includes("resume f1"));
});

test("the person's Stop still holds the assistant's note after an Inbox restart: only their own reply starts it again", async () => {
  const w = await started();
  await w.personStop();
  w.clock.now += 10 * 60_000;
  const after = w.fresh();
  w.clock.now += 1_000;
  const note = assistantNote(w);
  after.launch.threadRun(w.thread.id);
  await Bun.sleep(150);
  after.launch.threadRun(w.thread.id);
  expect(after.host.calls.filter((call) => call.startsWith("resume") || call.startsWith("start"))).toEqual([]);
  expect(after.launch.threadRun(w.thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  w.clock.now += 1_000;
  w.store.sendReply(w.thread.id, { words: "Go on.", idempotency_key: "reply-after-restart" });
  await until(() => after.host.calls.includes("resume f1"));
  expect(w.store.pendingReplies("session-f1").map((m) => m.id)).toContain(note.id);
});
