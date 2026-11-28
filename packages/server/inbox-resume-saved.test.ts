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
import { InboxStore } from "@plannotator/shared/inbox/store";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxResumeSaved } from "./inbox-resume-saved";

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

function setup(options: { adopts?: boolean } = { adopts: true }) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-resume-saved-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "harbor");
  for (const dir of [dataDir, home, folder]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
  const store = InboxStore.open(dataDir, { now: () => new Date() });
  const project = store.ensureProject({ name: "harbor", root: folder });
  const fake = fakeLaunchHost({ adopts: options.adopts });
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
    // Never the real `ps`: no process runs the session.
    processListing: async () => "",
  });
  restore.push(() => launch.stop());
  /** The sessions the Inbox hears from now: none, so the session that asked has ended. */
  const liveSessions = new Set<string>();
  const live = { askerLive: (session: string) => liveSessions.has(session) };
  const routes = createInboxResumeSaved({
    store,
    launch,
    live,
    resolveProject: async () => project,
    serverSession: "srv",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
  });
  // A session the person started in a terminal (no launch): its question came through a waking connection.
  const asked = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: FAKE, session: SESSION, name: "Fake Agent" },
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
      store.recordDelivery(store.deliveryIdOf(m, SESSION), { host: FAKE, session: SESSION });
      return m.body;
    });
  return { store, fake, launch, asked, reply, press, takeAll, liveSessions };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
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
    // Pressed again after it came back: nothing more starts.
    await w.press(saved.id);
    await Bun.sleep(20);
    expect(w.fake.calls).toEqual([`resume ${SESSION}`]);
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
