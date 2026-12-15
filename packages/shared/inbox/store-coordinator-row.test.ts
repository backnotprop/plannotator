/**
 * A coordinator's chat in the Inbox list (docs/agent-guides/inbox-coordinator.md, "No special treatment in the list"):
 * its row moves when someone writes in it. What regresses if this fails: the Inbox's own note that wakes the
 * coordinator, which no window draws, sends the row to the top of the person's list with nothing new in it.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("the note that wakes a coordinator leaves its chat where it is; the coordinator's own message moves it to the top", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-inbox-coordinator-row-"));
  roots.push(dataDir);
  const store = InboxStore.open(dataDir);
  const project = store.ensureProject({ name: "app", root: "/work/app" });
  const agent = (session: string) => ({ kind: "agent" as const, host: "claude-code", session, name: null });
  const say = async (session: string, body: string, reply_to?: string) => {
    await Bun.sleep(5); // A later time than the message before it.
    return store.sendMessage({ project_id: project.id, author: agent(session), body, ...(reply_to ? { reply_to } : {}) }).message;
  };
  const chat = await say("ses_chat", "Two threads are moving.");
  const other = await say("ses_other", "The index is smaller.");
  const order = () => store.threadsOf(project.id).map((thread) => thread.thread_id);
  expect(order()).toEqual([other.id, chat.id]);

  await Bun.sleep(5);
  const note = store.tellAsCoordinator(chat.id, {
    body: "A thread needs the person.",
    to: { host: "claude-code", session: "ses_chat" },
    coordinator_note: { coordinator: "coo_1", name: "Release week", host: "claude-code", kind: "watch" },
  });
  expect(note).not.toBeNull();
  expect(order()).toEqual([other.id, chat.id]);
  expect(store.threadSummary(chat.id)).toMatchObject({ last_at: chat.created_at, last_author: "agent" });

  const wrote = await say("ses_chat", "The signing fix passed.", chat.id);
  expect(order()).toEqual([chat.id, other.id]);
  expect(store.threadSummary(chat.id)?.last_at).toBe(wrote.created_at);
});

test("a hidden watch cannot bring a plan back to Waiting on you after Mark read", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-read-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "app", root: "/work/app" });
  const chat = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses_chat", name: null },
    body: ":::plan\nShip the fix.\n1. Run the tests\n2. Publish the release\n:::",
  }).message;
  expect(store.listRow(chat.id)?.section).toBe("waiting");
  const read = store.markRead(chat.id, true);
  expect(read.section).toBe("quiet");
  expect(store.tellAsCoordinator(chat.id, {
    body: "A worker finished.",
    to: { host: "claude-code", session: "ses_chat" },
    coordinator_note: { coordinator: "coo_1", name: "Release", host: "claude-code", kind: "watch" },
  })).not.toBeNull();
  expect(store.listRow(chat.id)).toMatchObject({ section: "quiet", unread: false, read_at: read.read_at });
});

test("canceling a coordinator switch before handoff leaves the chat at its last visible message", () => {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-coordinator-cancel-"));
  roots.push(dir);
  let now = Date.UTC(2026, 11, 14);
  const store = InboxStore.open(dir, { now: () => new Date(now) });
  const project = store.ensureProject({ name: "app", root: "/work/app" });
  const chat = store.sendMessage({
    project_id: project.id,
    author: { kind: "agent", host: "claude-code", session: "ses_chat", name: null },
    body: "The release is ready.",
  }).message;
  now += 60_000;
  const note = store.switchCoordinatorAgent(chat.id, {
    body: "Catch up.",
    to: { host: "codex", session: "launch:lch_next" },
    launch: { id: "lch_next", agent: "codex", session_ref: null, folder: "/work/app", scratch: false, started_at: new Date(now).toISOString() },
    coordinator_note: { coordinator: "coo_1", name: "Release", host: "codex", kind: "switch" },
  });
  expect(store.cancelCoordinatorSwitch(note.id)).toBe(true);
  expect(store.listRow(chat.id)).toMatchObject({ last_at: chat.created_at, last_author: "agent" });
});
