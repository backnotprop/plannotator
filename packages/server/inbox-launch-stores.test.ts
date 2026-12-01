/**
 * Multiple Inboxes: a routine, its run's launch and the run line, for a routine held in an Inbox other than the
 * first, on a real launch engine and routine clock over a temp data dir with the fake host (no Inbox running). What
 * can regress: the routine clock never seeing that Inbox's routine; the run's launch settled in the first Inbox (where
 * the root is not), so the agent never gets its session; the thread's run line, `resumes` and `gone` reading the
 * first Inbox and answering "no launch" without a word.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { inboxId } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxScheduled } from "./inbox-scheduled";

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

const BOX = "box_01KWRN2222222222222222222Z";

/**
 * `byPath`: the routine names its folder by path, and the server's project lookup answers the first Inbox's project
 * for it (as inbox.ts's `resolveProject` does), so the run's launch is prepared on a project the routine's Inbox does
 * not hold.
 */
function world(byPath = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-launch-stores-")));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  // A folder by path is started in only under home.
  const folder = byPath ? join(home, "project") : join(root, "project");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const clock = { now: Date.parse("2026-11-16T13:59:00.000Z") };
  const stores = openInboxStores(dataDir, { now: () => new Date(clock.now) });
  const box = stores.of(BOX);
  const project = box.ensureProject({ name: "project", root: folder });
  const resolved = byPath ? stores.first.ensureProject({ name: "project", root: folder }) : project;
  const fake = fakeLaunchHost();
  const launch = createInboxLaunch({
    store: stores.first,
    stores,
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
    selfCommand: ["plannotator"],
    hosts: () => [fake.host],
    now: () => clock.now,
    processListing: async () => "",
  });
  restore.push(() => launch.stop());
  const scheduled = createInboxScheduled({
    store: stores.first,
    stores,
    launch,
    on: () => true,
    launchOn: () => launch.settingsState().enabled,
    resolveProject: async () => resolved,
    recordAttachments: async () => [],
    displayFolder: (path) => path,
    now: () => clock.now,
  });
  restore.push(() => scheduled.stop());
  // A routine held in the second Inbox (as a move or placement leaves it), on and approved, due at 14:00 UTC.
  const at = new Date(clock.now).toISOString();
  const routine = box.putScheduledThread({
    id: inboxId("sch"),
    name: "Morning triage",
    enabled: true,
    approved_at: at,
    prompt: "Triage the new issues.",
    schedule: { cron: "0 14 * * *", tz: "UTC" },
    if_missed: "run_once",
    runs_on: "this_computer",
    folder: byPath ? { path: folder } : { project_id: project.id },
    agent: FAKE,
    attachments: [],
    thread_id: null,
    handled_through: at,
    created_at: at,
    updated_at: at,
  });
  return { stores, box, clock, fake, launch, scheduled, routine, project };
}

test("a routine in a second Inbox whose launch is prepared on the first Inbox's project files its run in its own Inbox's project", async () => {
  const w = world(true);
  const { message } = await w.scheduled.runNow(w.routine.id, { kind: "person" });
  expect(message.scheduled_run?.failed).toBeUndefined();
  expect(w.box.message(message.id)?.project_id).toBe(w.project.id);
  expect(w.box.scheduledThread(w.routine.id)!.thread_id).toBe(message.thread_id);
  expect(w.stores.first.listRows()).toEqual([]);
});

test("a routine run in a second Inbox whose line cannot be written gives its prepared launch up", async () => {
  const w = world(true);
  const abandoned: string[] = [];
  const abandon = w.launch.abandon;
  w.launch.abandon = (launch, project) => {
    abandoned.push(launch.id);
    abandon(launch, project);
  };
  w.box.writeScheduledLine = () => {
    throw new Error("disk full");
  };
  await expect(w.scheduled.runNow(w.routine.id, { kind: "person" })).rejects.toThrow("disk full");
  expect(abandoned).toHaveLength(1);
  expect(w.fake.calls.filter((call) => call.startsWith("start "))).toEqual([]);
});

test("a routine in a second Inbox whose launch fails to prepare files its didn't-start line in its own Inbox's project", async () => {
  const w = world(true);
  w.launch.prepare = async () => {
    throw new Error("The agent is not installed.");
  };
  const { message } = await w.scheduled.runNow(w.routine.id, { kind: "person" });
  expect(message.scheduled_run?.failed).toBe("The agent is not installed.");
  expect(w.box.message(message.id)?.project_id).toBe(w.project.id);
  expect(w.stores.first.listRows()).toEqual([]);
});

test("a routine in a second Inbox runs there: its run's launch starts and settles there, and its thread's run line reads it", async () => {
  const w = world();
  expect(w.scheduled.list().map((row) => row.id)).toEqual([w.routine.id]);
  w.clock.now = Date.parse("2026-11-16T14:00:10.000Z");
  await w.scheduled.check();
  const thread = w.box.scheduledThread(w.routine.id)!.thread_id!;
  expect(thread).not.toBeNull();
  const divider = w.box.threadMessageIds(thread).map((id) => w.box.message(id)!).find((m) => m.scheduled_run)!;
  // The start settled on the root, in the Inbox holding it: the agent has its session.
  await until(() => !!w.box.message(divider.id)!.launch!.session_ref);
  expect(w.fake.calls.filter((call) => call.startsWith("start "))).toHaveLength(1);
  const session = w.box.message(divider.id)!.to!.session;
  expect(session.startsWith("launch:")).toBe(false);
  // Nothing of it in the first Inbox.
  expect(w.stores.first.listRows()).toEqual([]);
  // The thread's run line and the reply's checks (`resumes`, `gone`) read the launch in its own Inbox.
  expect((await w.launch.runOf(thread))?.state).toBe("starting");
  expect(w.launch.resumes(thread, session)).toBe(true);
  expect(w.launch.gone(thread, session)).toBe(false);
  expect(w.scheduled.rowOf(w.box.scheduledThread(w.routine.id)!)).toMatchObject({ runs: 1, thread_id: thread, state: "running" });
});

test("a routine's later run in a second Inbox is the thread's launch: the reply's `resumes` reads that run's session", async () => {
  const w = world();
  w.clock.now = Date.parse("2026-11-16T14:00:10.000Z");
  await w.scheduled.check();
  const thread = w.box.scheduledThread(w.routine.id)!.thread_id!;
  const dividers = () => w.box.threadMessageIds(thread).map((id) => w.box.message(id)!).filter((m) => m.scheduled_run);
  await until(() => !!dividers()[0]!.launch!.session_ref);
  // The next day's run: a new divider in the same thread, not its root, so only the thread's newest run names it.
  w.clock.now = Date.parse("2026-11-17T14:00:10.000Z");
  await w.scheduled.check();
  await until(() => dividers().length === 2 && !!dividers()[1]!.launch!.session_ref);
  const second = dividers()[1]!;
  expect(second.id).not.toBe(thread);
  const session = w.box.message(second.id)!.to!.session;
  expect(w.launch.resumes(thread, session)).toBe(true);
});

test("a routine whose thread the person moves while its run is starting files the run in the Inbox the thread moved to", async () => {
  const w = world();
  w.clock.now = Date.parse("2026-11-16T14:00:10.000Z");
  await w.scheduled.check();
  const thread = w.box.scheduledThread(w.routine.id)!.thread_id!;
  const dividers = () => w.stores.forThread(thread).threadMessageIds(thread).map((id) => w.stores.forThread(thread).message(id)!).filter((m) => m.scheduled_run);
  await until(() => !!dividers()[0]!.launch!.session_ref);
  // The person moves the thread (and the routine with it) to the first Inbox while the next run's launch is prepared.
  const prepare = w.launch.prepare.bind(w.launch);
  w.launch.prepare = async (...args: Parameters<typeof prepare>) => {
    w.stores.moveThread(thread, INBOX_FIRST_ID);
    return prepare(...args);
  };
  w.clock.now = Date.parse("2026-11-17T14:00:10.000Z");
  await w.scheduled.check();
  expect(w.stores.ofThread(thread)).toBe(w.stores.first);
  expect(dividers()).toHaveLength(2);
  expect(dividers()[1]!.scheduled_run?.failed).toBeUndefined();
  expect(w.box.listRows()).toEqual([]);
  expect(w.stores.first.scheduledThread(w.routine.id)?.thread_id).toBe(thread);
});
