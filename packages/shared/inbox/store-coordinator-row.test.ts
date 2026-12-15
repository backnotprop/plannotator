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
