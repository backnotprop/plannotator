/**
 * The saved line's Resume (inbox-resume-saved.ts): a reply saved for a session that ended brings that same session back
 * under its own id, and the reply that waited is delivered to it once; a second press, or a second reply while it
 * starts, never starts a second process, and both replies go in order; a start that fails keeps the reply saved, and a
 * press after it starts once more; nothing starts for an agent that can't resume from outside, a session still there,
 * or a linked machine's call no window there made. A fake agent stands in for OpenCode (tests/helpers/fake-launch-host.ts):
 * no agent CLI runs, and `ps` is never read.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxLaunchAgent } from "@plannotator/core/inbox-types";
import { INBOX_REX_STILL_RUNS, INBOX_RUN_START_GRACE_MS } from "@plannotator/core/inbox-run-line";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_REX_RESUME_AFTER_BOOT_MS } from "./inbox-rex-resume";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxResumeSaved } from "./inbox-resume-saved";
import { replacesEndedAsker, thereInThread } from "./inbox-sessions";
import { doorRouteOf } from "./inbox-devices";
import { startsAgentThere } from "./inbox-machines";
import { DOOR_WRITES } from "./inbox-outbox";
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

const SESSION = "ses-ended";

function setup(options: { adopts?: boolean; listing?: () => Promise<string | null>; now?: () => number; rex?: boolean; t3?: boolean } = { adopts: true }) {
  // Start new agents in T3 Code: the fake stands in for OpenCode (an agent T3 Code runs), in place of its real host.
  const agent = options.t3 ? ("opencode" as InboxLaunchAgent) : FAKE;
  const root = mkdtempSync(join(tmpdir(), "plannotator-resume-saved-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "harbor");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true, ...(options.rex ? { startIn: "rex" } : options.t3 ? { startIn: "t3" } : {}) } }));
  const store = InboxStore.open(dataDir, { now: () => new Date() });
  const project = store.ensureProject({ name: "harbor", root: folder });
  const fake = fakeLaunchHost({ adopts: options.adopts, agent });
  const launch = createInboxLaunch({
    store,
    live: { runStateOf: () => null },
    dataDir,
    serverSession: "srv",
    homeDir: home,
    platform: "darwin",
    ...(options.now ? { now: options.now } : {}),
    loginEnv: async () => ({ HOME: home, PATH: "" }),
    ownEnv: () => ({ HOME: home, PATH: "" }),
    installDirs: [],
    displayFolder: (path) => path,
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    selfCommand: ["plannotator"],
    hosts: () => [fake.host],
    // Never the real `ps`: no process runs the session (or, given, what the test lists).
    processListing: options.listing ?? (async () => ""),
    // Start in Rex: a stand-in that opens a tab (its pane: block:z) and never says the pane is gone. No Rex is reached.
    ...(options.rex
      ? { rex: { open: async () => ({ opened: true as const, session: "session:x", window: "window:y", block: "block:z", line: "Rex · harbor / Fake Agent" }), appAttachedNow: async () => true, paneGone: async () => false, closePane: async () => "closed" as const } }
      : {}),
  });
  restore.push(() => launch.stop());
  /** The sessions the Inbox hears from now: none, so the session that asked has ended. */
  const liveSessions = new Set<string>();
  const live = { askerLive: (session: string) => liveSessions.has(session) };
  const routes = createInboxResumeSaved({
    store,
    launch,
    live,
    // As the server's: a folder becomes a project.
    resolveProject: async (root: string) => store.ensureProject({ name: "made", root }),
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
  });
  // A session the person started in a terminal (no launch): its question came through a waking connection.
  const asked = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: agent, session: SESSION, name: "Fake Agent" },
    body: "Retry 3 times with backoff?",
    subject: "Retry policy for the nightly sync",
    wakes: true,
    idempotency_key: "asked",
  }).message;
  /** A plain reply to it: saved, as the session has ended. */
  const reply = (key: string, words: string) => store.sendReply(asked.id, { words, idempotency_key: key }).reply;
  const press = (id: string, door: { window: boolean; from: null } | null = null) =>
    routes.route(new Request(`http://127.0.0.1/api/inbox/messages/${id}/resume`, { method: "POST", body: JSON.stringify({ serverSession: "srv" }) }), new URL(`http://127.0.0.1/api/inbox/messages/${id}/resume`), door);
  /** The resumed session's plugin polls: it takes what waits for it, as the bridge records a delivery. */
  const takeAll = () =>
    store.pendingReplies(SESSION).map((m) => {
      store.recordDelivery(store.deliveryIdOf(m, SESSION), { host: agent, session: SESSION });
      return m.body;
    });
  /** Send to another session, as the route asks the store (inbox-compose.ts `readdress`): the asker ended as read now. */
  const move = (id: string, session = "ses-other") =>
    store.readdressMessage(id, { host: FAKE, session }, { askerEnded: replacesEndedAsker(asked, thereInThread(live, launch, asked.thread_id)) });
  return { store, fake, launch, asked, reply, press, takeAll, liveSessions, move, project };
}

/** A resume that waits until the test lets it go on. */
function held(w: ReturnType<typeof setup>) {
  let release!: () => void;
  w.fake.faults.resumeGate = new Promise<void>((done) => (release = done));
  return () => release();
}

async function until(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

/** What was thrown where nothing catches it (a queued callback): it would take the Inbox down. */
function uncaught(): string[] {
  const errors: string[] = [];
  const onError = (error: unknown) => errors.push(String(error));
  process.on("uncaughtException", onError);
  restore.push(() => process.off("uncaughtException", onError));
  return errors;
}

describe("the saved line's Resume", () => {
  test("brings the same session back under its own id, and the saved reply is delivered to it once", async () => {
    const w = setup();
    const saved = w.reply("r1", "Yes, and cap the wait at 10 minutes.");
    expect((await w.press(saved.id))!.status).toBe(200);
    await until(() => w.store.message(saved.id)!.launch?.session_ref === SESSION);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
    expect(w.store.message(saved.id)!.to).toEqual({ host: FAKE, session: SESSION });
    expect(w.takeAll()).toEqual(["Yes, and cap the wait at 10 minutes."]);
    expect(w.takeAll()).toEqual([]);
    // From now on its launch resumes it: a later reply is not saved for an ended session.
    expect(w.launch.resumes(saved.thread_id, SESSION)).toBe(true);
    // The Agents section lists it as a session the Inbox only resumed (`adopted`): the window offers it no Delete.
    expect(w.launch.agents().map((a) => [a.session, a.adopted])).toEqual([[SESSION, true]]);
    // Pressed again after it came back: nothing more starts.
    await w.press(saved.id);
    await Bun.sleep(20);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
  });

  test("with new agents starting in T3 Code: the agent's own host resumes the same session, never a T3 thread", async () => {
    const w = setup({ adopts: true, t3: true });
    const saved = w.reply("r1", "Yes, and cap the wait at 10 minutes.");
    expect((await w.press(saved.id))!.status).toBe(200);
    await until(() => !!w.store.message(saved.id)!.launch?.session_ref || !!w.store.message(saved.id)!.launch?.error);
    // T3 Code can't take a session it never made: nothing of T3 is on the launch, and the reply goes to that session.
    expect(w.store.message(saved.id)!.launch?.t3).toBeUndefined();
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
    expect(w.store.message(saved.id)!.to).toEqual({ host: "opencode", session: SESSION });
    expect(w.takeAll()).toEqual(["Yes, and cap the wait at 10 minutes."]);
    expect(w.launch.agents().map((a) => [a.session, a.adopted, a.t3])).toEqual([[SESSION, true, false]]);
  });

  test("pressed twice, and a second reply while it starts: one start, and both replies go once, in order", async () => {
    const w = setup();
    let release!: () => void;
    w.fake.faults.resumeGate = new Promise<void>((done) => (release = done));
    const first = w.reply("r1", "First answer.");
    await w.press(first.id);
    await until(() => w.fake.calls.length === 1);
    await w.press(first.id);
    const second = w.reply("r2", "Second answer.");
    // The second reply's own Resume, while the first one's start is under way: the same start.
    await w.press(second.id);
    release();
    await until(() => w.store.message(first.id)!.launch?.session_ref === SESSION);
    await Bun.sleep(20);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
    expect(w.store.message(second.id)!.launch).toBeUndefined();
    expect(w.takeAll()).toEqual(["First answer.", "Second answer."]);
    expect(w.takeAll()).toEqual([]);
  });

  test("a start that fails keeps the reply saved for that session with the agent's words; pressed again, it starts once more", async () => {
    const w = setup();
    w.fake.faults.resumeFails = "fake-agent is not on the Inbox's PATH.";
    const saved = w.reply("r1", "Go ahead.");
    await w.press(saved.id);
    await until(() => !!w.store.message(saved.id)!.launch?.error);
    const failed = w.store.message(saved.id)!;
    expect(failed.launch!.error!.text).toBe("fake-agent is not on the Inbox's PATH.");
    expect(failed.to).toBeUndefined();
    expect(failed.delivery).toBeUndefined();
    expect(w.store.pendingReplies(SESSION).map((m) => m.id)).toEqual([saved.id]);
    // No run line speaks for it: the saved line does, with its buttons.
    expect(w.launch.resumes(saved.thread_id, SESSION)).toBe(false);
    w.fake.faults.resumeFails = null;
    await w.press(saved.id);
    await until(() => w.store.message(saved.id)!.launch?.session_ref === SESSION);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`, `resume ${SESSION}`]);
    expect(w.store.message(saved.id)!.launch!.error ?? null).toBeNull();
    expect(w.takeAll()).toEqual(["Go ahead."]);
  });

  test("pressed again after a failed start: the line says Starting, never Starting again (that start is its first)", async () => {
    const w = setup();
    w.fake.faults.resumeFails = "fake-agent is not on the Inbox's PATH.";
    const saved = w.reply("r1", "Go ahead.");
    await w.press(saved.id);
    await until(() => !!w.store.message(saved.id)!.launch?.error);
    w.fake.faults.resumeFails = null;
    await w.press(saved.id);
    await until(() => w.store.message(saved.id)!.launch?.session_ref === SESSION);
    const run = await w.launch.runOf(saved.thread_id);
    expect(run?.state).toBe("starting");
    expect(run?.again).toBe(false);
  });

  test("nothing starts or is written for an agent that can't resume from outside, a session still there, or a linked machine's bare call", async () => {
    const plain = setup({ adopts: false });
    const saved = plain.reply("r1", "Go.");
    await expect(plain.press(saved.id)).rejects.toMatchObject({ code: "validation_error" });
    expect(plain.store.message(saved.id)!.launch).toBeUndefined();
    expect(plain.fake.calls).toEqual([]);

    const w = setup();
    const again = w.reply("r1", "Go.");
    w.liveSessions.add(SESSION);
    await expect(w.press(again.id)).rejects.toMatchObject({ code: "session_still_live" });
    w.liveSessions.delete(SESSION);
    await expect(w.press(again.id, { window: false, from: null })).rejects.toMatchObject({ code: "window_only" });
    expect(w.store.message(again.id)!.launch).toBeUndefined();
    expect(w.fake.calls).toEqual([]);
  });
});

describe("who can reach it", () => {
  test("the device door: a linked machine's window only, never a phone; a linked machine's press is a start there", () => {
    expect(doorRouteOf("POST", "messages/msg_01ABC/resume", true)?.windowPath).toBe("/api/inbox/messages/msg_01ABC/resume");
    expect(doorRouteOf("POST", "messages/msg_01ABC/resume", false)).toBeNull();
    expect(doorRouteOf("GET", "messages/msg_01ABC/resume", true)).toBeNull();
    expect(startsAgentThere("messages/msg_01ABC/resume", {})).toBe(true);
    expect(DOOR_WRITES["POST messages/:id/resume"]).toBe("set");
  });
});

describe("one thing at a time on a saved reply: the reply goes to exactly one session", () => {
  test("Send to another session while the resume starts: the move stands, the start writes nothing back, and its session is stopped", async () => {
    const w = setup();
    const go = held(w);
    const saved = w.reply("r1", "Go ahead.");
    await w.press(saved.id);
    await until(() => w.fake.calls.length === 1);
    expect(w.move(saved.id).to).toEqual({ host: FAKE, session: "ses-other" });
    go();
    await until(() => w.fake.calls.length === 2);
    await Bun.sleep(20);
    const now = w.store.message(saved.id)!;
    expect(now.to).toEqual({ host: FAKE, session: "ses-other" });
    expect(now.launch).toBeUndefined();
    expect(w.fake.calls).toEqual([`resume ${SESSION}`, `stop ${SESSION}`]);
    // The resumed session never gets it; the session it was sent to does.
    expect(w.takeAll()).toEqual([]);
    expect(w.store.pendingReplies("ses-other").map((m) => m.id)).toEqual([saved.id]);
    // A press now (an old window): refused quietly, nothing starts.
    expect((await w.press(saved.id))!.status).toBe(200);
    await Bun.sleep(20);
    expect(w.fake.calls).toHaveLength(2);
  });

  test("Send to another session after a resume that failed: the failed start goes with the move, and nothing pulls it back", async () => {
    const w = setup();
    w.fake.faults.resumeFails = "fake-agent is not on the Inbox's PATH.";
    const saved = w.reply("r1", "Go ahead.");
    await w.press(saved.id);
    await until(() => !!w.store.message(saved.id)!.launch?.error);
    w.move(saved.id);
    const now = w.store.message(saved.id)!;
    expect(now.to).toEqual({ host: FAKE, session: "ses-other" });
    expect(now.launch).toBeUndefined();
    expect(w.store.launchedRoots().map((m) => m.id)).not.toContain(saved.id);
    w.fake.faults.resumeFails = null;
    await w.press(saved.id);
    await Bun.sleep(20);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
    expect(w.store.message(saved.id)!.to).toEqual({ host: FAKE, session: "ses-other" });
  });

  test("two replies saved, Resume on the last, moved while it starts: nothing throws, and the moved reply goes to the chosen session once", async () => {
    const errors = uncaught();
    const w = setup();
    const go = held(w);
    w.reply("r0", "First.");
    const last = w.reply("r1", "Second.");
    await w.press(last.id);
    await until(() => w.fake.calls.length === 1);
    w.move(last.id);
    await Bun.sleep(30);
    go();
    await until(() => w.fake.calls.length === 2);
    await Bun.sleep(20);
    expect(errors).toEqual([]);
    expect(w.store.message(last.id)!.to).toEqual({ host: FAKE, session: "ses-other" });
    expect(w.store.pendingReplies("ses-other").filter((m) => m.id === last.id)).toHaveLength(1);
    expect(w.takeAll()).not.toContain("Second.");
  });

  test("two replies saved, Resume on the last failed, then moved: nothing throws, and the moved reply goes to the chosen session once", async () => {
    const errors = uncaught();
    const w = setup();
    w.fake.faults.resumeFails = "fake-agent is not on the Inbox's PATH.";
    w.reply("r0", "First.");
    const last = w.reply("r1", "Second.");
    await w.press(last.id);
    await until(() => !!w.store.message(last.id)!.launch?.error);
    w.move(last.id);
    await Bun.sleep(30);
    expect(errors).toEqual([]);
    expect(w.store.message(last.id)!.to).toEqual({ host: FAKE, session: "ses-other" });
    expect(w.store.pendingReplies("ses-other").filter((m) => m.id === last.id)).toHaveLength(1);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
  });

  test("Take back while the resume starts: taken back, nothing delivered to the resumed session", async () => {
    const w = setup();
    const go = held(w);
    const saved = w.reply("r1", "Go ahead.");
    await w.press(saved.id);
    await until(() => w.fake.calls.length === 1);
    const taken = w.store.takeBack(saved.id);
    expect(!!taken.taken_back_at).toBe(true);
    go();
    await until(() => w.fake.calls.length === 2);
    await Bun.sleep(20);
    const now = w.store.message(saved.id)!;
    expect(now.launch).toBeUndefined();
    expect(now.to).toBeUndefined();
    expect(w.takeAll()).toEqual([]);
  });

  test("a resume that failed leaves the reply as it was: still saved, Take back works, and the thread has no run line", async () => {
    const w = setup();
    w.fake.faults.resumeFails = "fake-agent is not on the Inbox's PATH.";
    const saved = w.reply("r1", "Go ahead.");
    await w.press(saved.id);
    await until(() => !!w.store.message(saved.id)!.launch?.error);
    expect(await w.launch.runOf(saved.thread_id)).toBeFalsy();
    const taken = w.store.takeBack(saved.id);
    expect(!!taken.taken_back_at).toBe(true);
    expect(taken.launch).toBeUndefined();
    // Taken back: a press finds nothing to start.
    await w.press(saved.id);
    await Bun.sleep(20);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
  });

  test("two presses at the same moment (two windows): one start, and the second is a quiet no-op", async () => {
    const w = setup();
    const saved = w.reply("r1", "Go ahead.");
    const [a, b] = await Promise.all([w.press(saved.id), w.press(saved.id)]);
    expect([a!.status, b!.status]).toEqual([200, 200]);
    await until(() => w.store.message(saved.id)!.launch?.session_ref === SESSION);
    await Bun.sleep(20);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
    expect(w.takeAll()).toEqual(["Go ahead."]);
  });

  test("once the resumed session took the answer: no Starting line, the row says delivered at once", async () => {
    const w = setup();
    const saved = w.reply("r1", "Go ahead.");
    await w.press(saved.id);
    await until(() => w.store.message(saved.id)!.launch?.session_ref === SESSION);
    w.fake.poll(SESSION, false, Date.now());
    expect(w.takeAll()).toEqual(["Go ahead."]);
    expect(await w.launch.runOf(saved.thread_id)).toBeNull();
    const row = w.store.listRows({ projectId: w.project.id }).find((r) => r.thread_id === saved.thread_id)!;
    expect(w.launch.decorateLaunched(row).delivery?.state).toBe("delivered");
  });

  test("no run line while it starts; once started, the ordinary run line: a session that never connects says so, with Stop", async () => {
    let clock = Date.now();
    const w = setup({ adopts: true, now: () => clock });
    const go = held(w);
    const saved = w.reply("r1", "Go ahead.");
    await w.press(saved.id);
    await until(() => w.fake.calls.length === 1);
    expect(await w.launch.runOf(saved.thread_id)).toBeFalsy();
    go();
    await until(() => w.store.message(saved.id)!.launch?.session_ref === SESSION);
    expect((await w.launch.runOf(saved.thread_id))?.state).toBe("starting");
    // Never connects: past the start's grace, main's own line for an agent the Inbox started.
    clock += 61_000;
    const run = await w.launch.runOf(saved.thread_id);
    expect(run?.state).toBe("failed");
    expect(run?.cause?.startsWith("Started, but not connected to the Inbox.")).toBe(true);
    // Its Stop: the Inbox's own process for it.
    const id = w.store.message(saved.id)!.launch!.id;
    const stopped = await w.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/stop`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) }), `/api/inbox/launch/${id}/stop`, "local");
    expect(stopped!.status).toBe(200);
    expect(w.fake.calls.includes(`stop ${SESSION}`)).toBe(true);
  });
});

describe("checked again where it could be stale", () => {
  test("pressed again after a failed start: refused when starting agents was turned off, or the session came back by itself", async () => {
    const w = setup();
    w.fake.faults.resumeFails = "fake-agent is not on the Inbox's PATH.";
    const saved = w.reply("r1", "Go ahead.");
    await w.press(saved.id);
    await until(() => !!w.store.message(saved.id)!.launch?.error);
    w.fake.faults.resumeFails = null;
    w.liveSessions.add(SESSION);
    await expect(w.press(saved.id)).rejects.toMatchObject({ code: "session_still_live" });
    w.liveSessions.delete(SESSION);
    writeFileSync(join(process.env.PLANNOTATOR_DATA_DIR!, "config.json"), JSON.stringify({ inboxLaunch: { enabled: false } }));
    await expect(w.press(saved.id)).rejects.toMatchObject({ code: "launch_off" });
    await Bun.sleep(20);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
  });

  test("the folder is a project the Inbox has, never one made from the agent's words", async () => {
    const w = setup();
    const elsewhere = w.store.sendMessage({
      project_id: w.project.id,
      author: { kind: "agent", host: FAKE, session: "ses-far", name: "Fake Agent" },
      body: "Done?",
      subject: "Far",
      from_project: { name: "nowhere", root: "/no/such/folder" },
      wakes: true,
      idempotency_key: "far",
    }).message;
    const saved = w.store.sendReply(elsewhere.id, { words: "Yes.", idempotency_key: "rf" }).reply;
    const projects = w.store.listProjects().length;
    await w.press(saved.id);
    await until(() => w.store.message(saved.id)!.launch?.session_ref === "ses-far");
    expect(w.store.message(saved.id)!.launch!.folder).toBe(w.project.root);
    expect(w.store.listProjects()).toHaveLength(projects);
  });

  test("where the process list can't be read: no Resume offered, and a press is refused before anything is written", async () => {
    const w = setup({ adopts: true, listing: async () => null });
    const block = await w.launch.composeBlock();
    expect(block!.agents.find((a) => a.agent === FAKE)!.adopts).toBeUndefined();
    const saved = w.reply("r1", "Go.");
    await expect(w.press(saved.id)).rejects.toMatchObject({ code: "validation_error" });
    expect(w.store.message(saved.id)!.launch).toBeUndefined();
    expect(w.fake.calls).toEqual([]);
    // Where it can be read: offered.
    const here = setup();
    expect((await here.launch.composeBlock())!.agents.find((a) => a.agent === FAKE)!.adopts).toBe(true);
  });

  test("never a second writer: a process still running that session fails the start with the reply kept", async () => {
    const w = setup({ adopts: true, listing: async () => `  4242     1 ${FAKE} --session ${SESSION}\n` });
    const saved = w.reply("r1", "Go.");
    await w.press(saved.id);
    await until(() => !!w.store.message(saved.id)!.launch?.error);
    expect(w.store.message(saved.id)!.launch!.error!.text).toContain("still running this session somewhere else");
    expect(w.fake.calls).toEqual([]);
    expect(w.store.pendingReplies(SESSION).map((m) => m.id)).toEqual([saved.id]);
  });

  test("never a second writer on a later reply: reopened elsewhere after it ended, the reply's restart and Try again fail as the first start does", async () => {
    let clock = Date.now();
    let listing = "";
    const w = setup({ adopts: true, now: () => clock, listing: async () => listing });
    const saved = w.reply("r1", "Go.");
    await w.press(saved.id);
    await until(() => w.store.message(saved.id)!.launch?.session_ref === SESSION);
    expect(w.takeAll()).toEqual(["Go."]);
    // It ended (past its start's grace, not live), and the person reopened it in a terminal of theirs.
    clock += 61_000;
    listing = `  4242     1 ${FAKE} --session ${SESSION}\n`;
    const failedLine = async () => {
      for (let i = 0; i < 100; i++, await Bun.sleep(5)) if ((await w.launch.runOf(saved.thread_id))?.state === "failed") break;
      // Its restart has settled (Try again refuses while one is under way).
      await Bun.sleep(20);
      return w.launch.runOf(saved.thread_id);
    };
    w.reply("r2", "One more thing.");
    expect((await failedLine())?.cause).toContain("still running this session somewhere else");
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
    const id = w.store.message(saved.id)!.launch!.id;
    const retry = () => w.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/retry`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) }), `/api/inbox/launch/${id}/retry`, "local");
    expect((await retry())!.status).toBe(200);
    expect((await failedLine())?.cause).toContain("still running this session somewhere else");
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
    // Quit there: Try again resumes it.
    listing = "";
    expect((await retry())!.status).toBe(200);
    await until(() => w.fake.calls.length === 2);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`, `resume ${SESSION}`]);
  });

  test("Stop pressed while a later reply's restart still reads the processes: nothing starts", async () => {
    let clock = Date.now();
    let reading: Promise<string> | null = null;
    let waiting = 0;
    let release!: () => void;
    const w = setup({ adopts: true, now: () => clock, listing: async () => (reading ? (waiting++, reading) : "") });
    const saved = w.reply("r1", "Go.");
    await w.press(saved.id);
    await until(() => w.store.message(saved.id)!.launch?.session_ref === SESSION);
    expect(w.takeAll()).toEqual(["Go."]);
    // It ended (past its start's grace, not live). The process list is slow to read this time.
    clock += 61_000;
    reading = new Promise<string>((done) => (release = () => done("")));
    w.reply("r2", "One more thing.");
    const id = w.store.message(saved.id)!.launch!.id;
    // The restart's check is reading the processes when Stop is pressed.
    await until(() => waiting > 0);
    const stop = await w.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/stop`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) }), `/api/inbox/launch/${id}/stop`, "local");
    expect(stop!.status).toBe(200);
    release();
    await Bun.sleep(40);
    expect(w.fake.calls.filter((c) => c.startsWith("resume"))).toEqual([`resume ${SESSION}`]);
  });

  test("resumed in Rex, its own tab still running it: Try again and a later reply never say it runs somewhere else, and nothing starts beside it", async () => {
    let clock = Date.now();
    let listing = "";
    const w = setup({ adopts: true, now: () => clock, listing: async () => listing, rex: true });
    const saved = w.reply("r1", "Go.");
    await w.press(saved.id);
    await until(() => !!w.store.message(saved.id)!.launch?.session_ref);
    const ref = w.store.message(saved.id)!.launch!.session_ref!;
    expect(w.fake.calls).toEqual(["rexCommand resume"]);
    // Never connected, past its grace and this Inbox's start: the tab the Inbox opened still runs the session.
    clock += Math.max(INBOX_RUN_START_GRACE_MS, INBOX_REX_RESUME_AFTER_BOOT_MS) + 1_000;
    listing = `  4242     1 ${FAKE} --session ${ref}\n`;
    const id = w.store.message(saved.id)!.launch!.id;
    const retry = w.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/retry`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) }), `/api/inbox/launch/${id}/retry`, "local");
    const refusal = await retry.then(
      () => null,
      (error: Error) => error.message,
    );
    // Rex's own words for a tab that still runs it, true for the Inbox's own tab.
    expect(refusal).toBe(INBOX_REX_STILL_RUNS);
    w.reply("r2", "One more thing.");
    await Bun.sleep(40);
    expect((await w.launch.runOf(saved.thread_id))?.cause ?? "").not.toContain("somewhere else");
    expect(w.fake.calls).toEqual(["rexCommand resume"]);
  });

  test("Delete of a resumed session (after it took, or while it starts) stops the Inbox's own process, never removes the person's session", async () => {
    const del = (w: ReturnType<typeof setup>, id: string) =>
      w.launch.route(new Request(`http://127.0.0.1/api/inbox/launch/${id}/delete`, { method: "POST", headers: { Origin: "http://127.0.0.1", Host: "127.0.0.1" }, body: JSON.stringify({ serverSession: "srv" }) }), `/api/inbox/launch/${id}/delete`, "local");
    const w = setup();
    const saved = w.reply("r1", "Go.");
    await w.press(saved.id);
    await until(() => w.store.message(saved.id)!.launch?.session_ref === SESSION);
    w.takeAll();
    expect((await del(w, w.store.message(saved.id)!.launch!.id))!.status).toBe(200);
    expect(w.fake.calls.includes(`stop ${SESSION}`)).toBe(true);
    expect(w.fake.calls.some((c) => c.startsWith("remove"))).toBe(false);
    const starting = setup();
    const go = held(starting);
    const other = starting.reply("r1", "Go.");
    await starting.press(other.id);
    await until(() => starting.fake.calls.length === 1);
    expect((await del(starting, starting.store.message(other.id)!.launch!.id))!.status).toBe(200);
    go();
    await until(() => starting.fake.calls.includes(`stop ${SESSION}`));
    await Bun.sleep(20);
    expect(starting.fake.calls.some((c) => c.startsWith("remove"))).toBe(false);
  });

  test("refused as still running elsewhere, then that session takes the reply by itself: nothing failed any more, no run line", async () => {
    const w = setup({ adopts: true, listing: async () => `  4242     1 ${FAKE} --session ${SESSION}\n` });
    const saved = w.reply("r1", "Go.");
    await w.press(saved.id);
    await until(() => !!w.store.message(saved.id)!.launch?.error);
    expect(w.takeAll()).toEqual(["Go."]);
    expect(w.store.message(saved.id)!.launch).toBeUndefined();
    expect(await w.launch.runOf(saved.thread_id)).toBeFalsy();
    const row = w.store.listRows({ projectId: w.project.id }).find((r) => r.thread_id === saved.thread_id)!;
    expect(w.launch.decorateLaunched(row).delivery?.state === "undelivered").toBe(false);
    expect(w.launch.attentionSince()(saved.thread_id)).toBeNull();
  });
});
