/**
 * A reply that starts an additional session into a live thread ("Start a new one", inbox-reply-add-launch.ts), on a
 * real launch engine and store over a temp data dir, with the engine's fake host (tests/helpers/fake-launch-host.ts):
 * the reply route's three steps (`prepare`, the store's `sendReply`, `settle`). What each test guards: nothing starts
 * before the reply is written and it starts once, in the thread's project; the reply keeps its own recipient (the
 * live asker) and the new session joins it as a tag, moved to the real session once it started, so the reply is
 * pending for it and it is one of the thread's agents; its wake facts are added + launched and never redirected; a
 * failed start keeps the reply with the failed line; the reply launch's own guards refuse it, and an agent that cannot
 * start or a Trust and start not pressed by the owner in a window, before anything is written; a linked computer's
 * window starts it; the wake built from the written reply has the approved lines in order; and the old `to.launch`
 * is still refused while the asker runs.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxLaunchView } from "@plannotator/core/inbox-run-line";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_ADDED_INSTRUCTION, INBOX_LAUNCHED_LINE, inboxWakeText } from "@plannotator/shared/inbox/connection";
import { FAKE, fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { createInboxLaunch } from "./inbox-launch";
import { createInboxReplyAddLaunch, joinedLaunchWake } from "./inbox-reply-add-launch";
import { createInboxReplyLaunch } from "./inbox-reply-launch";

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

function setup() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-reply-add-launch-"));
  restore.push(() => rmSync(root, { recursive: true, force: true }));
  const dataDir = join(root, "data");
  const home = join(root, "home");
  const folder = join(root, "harbor");
  const other = join(root, "fern-api");
  for (const dir of [dataDir, home, folder, other]) mkdirSync(dir, { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_TEST_SANDBOX", "1");
  const config = (enabled: boolean) => writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled } }));
  config(true);
  const clock = { now: Date.parse("2026-12-09T12:00:00.000Z") };
  const store = InboxStore.open(dataDir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "harbor", root: folder });
  const elsewhere = store.ensureProject({ name: "fern-api", root: other });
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
    processListing: async () => "",
  });
  restore.push(() => launch.stop());
  // The session that asked is still running.
  const liveSessions = new Set<string>(["ses-asker"]);
  const resolveProject = async () => project;
  const replyLaunch = createInboxReplyLaunch({ store, launch, live: { askerLive: (session) => liveSessions.has(session) }, resolveProject });
  const addLaunch = createInboxReplyAddLaunch({ store, launch, resolveProject });
  const asked = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses-asker", name: "Claude Code" },
    body: "Drop the old retry_count column now, or after one release?",
    subject: "Retry queue for webhook deliveries",
    wakes: true,
    idempotency_key: "asked",
  }).message;
  /** The reply route's three steps, as inbox.ts runs them. */
  const send = async (key: string, words: string, extra: Record<string, unknown> = {}) => {
    const body = { idempotency_key: key, words, add_launch: { agent: FAKE, label: "Fake Agent (harbor)" }, ...extra };
    const added = await addLaunch.prepare(asked.id, body, null);
    const result = store.sendReply(asked.id, { words, idempotency_key: key, ...(added ? { add_launch: added.input } : {}) });
    addLaunch.settle(added, { message: result.reply, replayed: result.replayed });
    return result;
  };
  return { store, clock, project, elsewhere, fake, launch, asked, send, config, addLaunch, replyLaunch };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) await Bun.sleep(5);
  expect(check()).toBe(true);
}

const starts = (calls: string[]) => calls.filter((call) => call.startsWith("start "));

describe("a reply that starts one more session into a live thread", () => {
  test("the check before the write starts nothing", async () => {
    const { fake, asked, addLaunch } = setup();
    await addLaunch.prepare(asked.id, { idempotency_key: "k0", words: "Go.", add_launch: { agent: FAKE } }, null);
    await Bun.sleep(20);
    expect(starts(fake.calls)).toEqual([]);
  });

  test("written, it starts once; the reply stays the asker's and the new session rides it as a joined tag", async () => {
    const { store, fake, asked, send } = setup();
    const { reply } = await send("k1", "Take the dead-letter page.");
    // The reply's own recipient is untouched: the session that asked (no `to`), never taken over.
    expect(reply.to).toBeUndefined();
    expect(reply.took_over).toBeUndefined();
    expect(reply.launch).toMatchObject({ agent: FAKE, joins: true });
    const placeholder = `launch:${reply.launch!.id}`;
    expect(reply.tags).toEqual([{ host: FAKE, session: placeholder, label: "Fake Agent (harbor)", wakes: true, joined: true }]);
    expect(store.isOwner(reply, "ses-asker")).toBe(true);
    await until(() => store.message(reply.id)!.launch!.session_ref === "f1");
    expect(starts(fake.calls)).toEqual(["start Retry queue for webhook deliveries"]);
    const now = store.message(reply.id)!;
    // Started: the tag moved to the real session; the reply still goes to the asker.
    expect(now.to).toBeUndefined();
    expect(now.tags).toEqual([{ host: FAKE, session: "session-f1", label: "Fake Agent (harbor)", wakes: true, joined: true }]);
    expect(store.isOwner(now, "ses-asker")).toBe(true);
    // It is handed this reply, and the asker too.
    expect(store.pendingReplies("session-f1").map((m) => m.id)).toContain(reply.id);
    expect(store.pendingReplies("ses-asker").map((m) => m.id)).toContain(reply.id);
    // It is one of the thread's agents now; the thread's owner is still the asker.
    expect(store.threadOwner(asked.thread_id)?.session).toBe("ses-asker");
    // The engine reads the launch as the new session's.
    expect(inboxLaunchView(now).to).toEqual({ host: FAKE, session: "session-f1" });
  });

  test("it starts in the thread's own project, whatever project the body names", async () => {
    const { store, fake, elsewhere, send } = setup();
    const { reply } = await send("k1", "Go.", { add_launch: { agent: FAKE, project_id: elsewhere.id } });
    await until(() => !!store.message(reply.id)!.launch!.session_ref);
    expect(store.message(reply.id)!.launch!.folder.endsWith("/harbor")).toBe(true);
    expect(starts(fake.calls)).toHaveLength(1);
  });

  test("its wake facts: added and launched, for its own tag only; never redirected, nothing for the asker", async () => {
    const { store, asked, send } = setup();
    const { reply } = await send("k1", "Go.");
    await until(() => !!store.message(reply.id)!.launch!.session_ref);
    const now = store.message(reply.id)!;
    expect(joinedLaunchWake(now, "session-f1")).toEqual({ launched: { agent: FAKE, project: true } });
    expect(joinedLaunchWake(now, "ses-asker")).toEqual({});
    expect(store.redirectedFrom(now)).toBeNull();
    // An ordinary "Add instead" tag carries no launch.
    const plain = store.sendReply(asked.id, { words: "Also you.", idempotency_key: "k2", tags: [{ host: "codex", session: "ses-codex", wakes: true, joined: true }] }).reply;
    expect(joinedLaunchWake(plain, "ses-codex")).toEqual({});
  });

  test("a replayed Send, or the same Send twice at once, starts no second agent", async () => {
    const { store, fake, asked, send } = setup();
    const [one, two] = await Promise.all([send("k1", "Go."), send("k1", "Go.")]);
    expect(two.reply.id).toBe(one.reply.id);
    await until(() => !!store.message(one.reply.id)!.launch!.session_ref);
    expect((await send("k1", "Go.")).replayed).toBe(true);
    await Bun.sleep(30);
    expect(starts(fake.calls)).toHaveLength(1);
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(2);
  });

  test("a start that fails keeps the reply, its words and its recipient, with the failed line", async () => {
    const { store, fake, launch, asked, send } = setup();
    fake.faults.untrusted = true;
    const { reply } = await send("k1", "Take the dead-letter page.");
    await until(() => !!store.message(reply.id)!.launch!.error);
    const kept = store.message(reply.id)!;
    expect(kept.body).toContain("Take the dead-letter page.");
    expect(store.isOwner(kept, "ses-asker")).toBe(true);
    expect(kept.tags![0]!.session).toBe(`launch:${reply.launch!.id}`);
    expect(await launch.runOf(asked.thread_id)).toMatchObject({ state: "failed", untrusted: true });
  });

  test("refused by the reply launch's own guards, nothing written or started", async () => {
    const { store, fake, asked, addLaunch, config } = setup();
    const body = { idempotency_key: "k1", words: "Go.", add_launch: { agent: FAKE } };
    await expect(addLaunch.prepare(asked.id, body, { from: null, window: false })).rejects.toMatchObject({ code: "window_only" });
    config(false);
    await expect(addLaunch.prepare(asked.id, body, null)).rejects.toMatchObject({ code: "launch_off" });
    await expect(addLaunch.prepare(asked.id, { ...body, to: { launch: { agent: FAKE } } }, null)).rejects.toMatchObject({ code: "validation_error" });
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    await Bun.sleep(20);
    expect(fake.calls).toEqual([]);
  });

  test("an agent that cannot start there is refused before the write: the thread is unchanged and nothing starts", async () => {
    const { store, fake, asked, addLaunch } = setup();
    await expect(addLaunch.prepare(asked.id, { idempotency_key: "k1", words: "Go.", add_launch: { agent: "no-such-agent" } }, null)).rejects.toMatchObject({ code: "validation_error" });
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    await Bun.sleep(20);
    expect(fake.calls).toEqual([]);
  });

  test("Trust and start is a press in a window by this computer's owner, refused otherwise before anything is written", async () => {
    const { store, fake, asked, addLaunch } = setup();
    const body = { idempotency_key: "k1", words: "Go.", add_launch: { agent: FAKE, trust: { folder: "/x", facts: [] } } };
    // An agent's call (no window) and a window whose person is not the owner (a device door's).
    await expect(addLaunch.prepare(asked.id, body, null, { window: false, owner: true })).rejects.toMatchObject({ code: "window_only" });
    await expect(addLaunch.prepare(asked.id, body, null, { window: true, owner: false })).rejects.toMatchObject({ code: "owner_only" });
    expect(store.threadMessageIds(asked.thread_id)).toHaveLength(1);
    await Bun.sleep(20);
    expect(fake.calls).toEqual([]);
  });

  test("a linked computer's window starts it here and the launch names that computer; its agent's call does not", async () => {
    const { store, asked, addLaunch } = setup();
    const from = { machine: "mach_laptop", name: "Laptop" };
    const body = { idempotency_key: "k1", words: "Go.", add_launch: { agent: FAKE } };
    await expect(addLaunch.prepare(asked.id, body, { from, window: false })).rejects.toMatchObject({ code: "window_only" });
    const added = await addLaunch.prepare(asked.id, body, { from, window: true });
    expect(added!.input.launch).toMatchObject({ agent: FAKE, from });
    const { reply } = store.sendReply(asked.id, { words: "Go.", idempotency_key: "k1", add_launch: added!.input });
    addLaunch.settle(added, { message: reply, replayed: false });
    await until(() => !!store.message(reply.id)!.launch!.session_ref);
  });

  test("the wake the new session gets: the launched line first, then the added line, then the owner line, from the reply as written", async () => {
    const { store, asked, send } = setup();
    const { reply } = await send("k1", "Take the dead-letter page.");
    await until(() => !!store.message(reply.id)!.launch!.session_ref);
    const now = store.message(reply.id)!;
    const wake = inboxWakeText({ type: "reply", id: now.id, thread_id: now.thread_id, subject: "Retry queue for webhook deliveries", body: "Take the dead-letter page.", tagged: { owner: "Claude Code" }, added: true, ...joinedLaunchWake(now, "session-f1") });
    const lines = wake.split("\n");
    expect(lines.slice(1, 3)).toEqual([INBOX_LAUNCHED_LINE, INBOX_ADDED_INSTRUCTION]);
    expect(lines[3]).toStartWith("The thread's owner is Claude Code.");
    expect(wake).not.toContain("has ended");
    // The asker's own wake for the same reply carries neither.
    const asker = inboxWakeText({ type: "reply", id: now.id, thread_id: now.thread_id, subject: "Retry queue for webhook deliveries", body: "Take the dead-letter page.", ...joinedLaunchWake(now, "ses-asker") });
    expect(asker).not.toContain(INBOX_LAUNCHED_LINE);
    expect(asker).not.toContain(INBOX_ADDED_INSTRUCTION);
    expect(asked.thread_id).toBe(now.thread_id);
  });

  test("the old to.launch is still refused while the asker runs", async () => {
    const { asked, replyLaunch, project } = setup();
    await expect(replyLaunch.prepare(asked.id, { idempotency_key: "k1", words: "Go.", to: { launch: { agent: FAKE, project_id: project.id } } }, null)).rejects.toMatchObject({ code: "session_still_live" });
  });
});
