/**
 * The launch engine's reach for a coordinator (inbox-launch.ts `threadRun`, `stopThread`, `retryThread`;
 * inbox-coordinator-stop.ts calls them), on a real engine over a temp data dir with the engine's test fake host. What
 * each test guards: a coordinator's stop is the person's own Stop (the host's stop, its questions withdrawn) but its
 * line never says "You stopped"; the coordinator's note starts the same session again, as the person's reply does
 * (`resume`, never a second `start`); the person's own Stop still reads as theirs; a live, idle agent reads as a launch
 * with no line (not "no launch"); Try again refuses a launch that did not fail.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch } from "./inbox-launch";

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

/** A thread the engine started with the fake host, its session connected and resting after one answer. */
async function started() {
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
  const fake = fakeLaunchHost();
  const launch = createInboxLaunch({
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
    selfCommand: ["plannotator"],
    hosts: () => [fake.host],
    now: () => clock.now,
  });
  restore.push(() => launch.stop());
  const target = launch.target({ launch: { agent: FAKE, project_id: project.id } })!;
  const prepared = await launch.prepare(target, { name: "Ledger rounding bug", body: "Fix the rounding.", resolveProject: async () => project });
  const thread = store.startPersonThread({ project_id: project.id, body: "Fix the rounding.", to: prepared.to, idempotency_key: "send-1", thread_name: "Ledger rounding bug", launch: prepared.launch }).message;
  launch.begin(thread);
  await until(() => store.message(thread.id)!.launch!.session_ref === "f1");
  fake.poll("session-f1", true, clock.now);
  store.recordDelivery(thread.id, { host: FAKE, session: "session-f1" });
  store.sendMessage({ project_id: project.id, author: { kind: "agent", host: FAKE, session: "session-f1", name: "Fake Agent" }, body: "On it.", reply_to: thread.id, idempotency_key: "answer-1" });
  fake.poll("session-f1", false, clock.now);
  return { store, clock, fake, launch, thread, prepared };
}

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

test("the person's own Stop still reads as theirs; Try again refuses a launch that did not fail", async () => {
  const { launch, thread, prepared } = await started();
  const req = new Request(`http://127.0.0.1/api/inbox/launch/${prepared.launch.id}/stop`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) });
  await launch.route(req, `/api/inbox/launch/${prepared.launch.id}/stop`, "local");
  expect(launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: true });
  // After the coordinator's own stop, the line is not the person's again.
  await launch.stopThread(thread.id);
  expect(launch.threadRun(thread.id)!.run).toMatchObject({ state: "stopped", stopped_by_person: false });
  await expect(launch.retryThread(thread.id)).rejects.toThrow("That launch did not fail.");
  await expect(launch.stopThread("msg_nothing")).rejects.toThrow(/did not start/);
});
