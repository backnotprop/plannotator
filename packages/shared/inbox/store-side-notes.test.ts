/**
 * Claude Code's "You should know" notes in a thread (issue #6574), proved on a real store in a temp dir: a note marks
 * the thread as new until the person looks, a Mark read or Mark unread treats it as news, and it is never the agent's
 * answer. No agent reads one, except in the person's reply that quotes it.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replyWords } from "@plannotator/core/inbox-folding";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };
const NOTE = {
  id: "ses_a:1798408619213",
  host: "claude-code",
  session: "ses_a",
  label: "Heads up",
  line: "The import now skips rows without a date.",
  explanation: "**Skipped rows**\n\n* Nothing in the summary says how many were skipped.",
};

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-side-notes-"));
  roots.push(dir);
  const clock = { now: Date.parse("2026-12-27T15:00:00.000Z") };
  const open = () => InboxStore.open(dir, { now: () => new Date(clock.now) });
  const store = open();
  const project = store.ensureProject({ name: "billing", root: "/work/billing" });
  const first = store.sendMessage({ project_id: project.id, author: AGENT, body: "Started on the import." }).message;
  store.markSeen(first.id);
  clock.now += 60_000;
  return { store, open, clock, project, first };
}

const rowOf = (store: InboxStore, threadId: string) => store.listRows().find((row) => row.thread_id === threadId)!;

test("a note marks a read thread as new with its headline, and a look clears it for good", () => {
  const { store, open, first } = setup();
  expect(rowOf(store, first.id)).toMatchObject({ section: "quiet", unread: false });
  store.addSideNote(first.id, NOTE);
  expect(rowOf(store, first.id)).toMatchObject({ section: "new", unread: true, unseen: 1, latest_preview: "Heads up · The import now skips rows without a date.", last_at: "2026-12-27T15:01:00.000Z" });
  store.markSeen(first.id);
  expect(rowOf(store, first.id)).toMatchObject({ section: "quiet", unread: false, unseen: 0 });
  expect(rowOf(store, first.id).latest_preview ?? "").not.toContain("Heads up");
  expect(rowOf(open(), first.id)).toMatchObject({ section: "quiet", unseen: 0 });
  expect(open().windowThread(first.id)!.messages[0]!.side_notes).toMatchObject([{ id: NOTE.id, label: NOTE.label, line: NOTE.line, explanation: NOTE.explanation, after: first.id }]);
});

test("a note that came after what the window showed stays new", () => {
  const { store, first } = setup();
  const shown = store.messageCursor(first.id)!;
  store.addSideNote(first.id, NOTE);
  store.markSeen(first.id, shown);
  expect(rowOf(store, first.id)).toMatchObject({ unseen: 1 });
  store.markSeen(first.id, store.windowThread(first.id)!.messages[0]!.side_notes![0]!.seq);
  expect(rowOf(store, first.id)).toMatchObject({ unseen: 0 });
});

test("after a 👍 went to the agent, a note stands after the message it marks, not after the 👍's own record", () => {
  const { store, clock, first } = setup();
  store.ackMessage(first.id, true);
  clock.now += 60_000;
  expect(store.settleAcks(10_000)).toHaveLength(1);
  const note = store.addSideNote(first.id, NOTE);
  // No window lists the 👍's record: the line would lose its place, and a reply that quotes the note would be refused.
  expect(note.after).toBe(first.id);
  expect(store.sendReply(first.id, { words: "Add the count.", idempotency_key: "r1", questions: [], quote: { of: note.after, note: note.id } }).reply.quote).toEqual({ of: first.id, note: note.id });
});

test("the same note told twice is kept once", () => {
  const { store, first } = setup();
  store.addSideNote(first.id, NOTE);
  store.markSeen(first.id);
  store.addSideNote(first.id, NOTE);
  expect(store.windowThread(first.id)!.messages[0]!.side_notes).toHaveLength(1);
  expect(rowOf(store, first.id)).toMatchObject({ unseen: 0 });
});

test("a note after Mark read shows as new, and once looked at the Mark read stands again", () => {
  const { store, first } = setup();
  store.markRead(first.id, true);
  store.addSideNote(first.id, NOTE);
  expect(rowOf(store, first.id)).toMatchObject({ section: "new", unread: true });
  store.markSeen(first.id);
  expect(rowOf(store, first.id)).toMatchObject({ section: "quiet", unread: false });
  expect(rowOf(store, first.id).read_at).not.toBeNull();
});

test("Mark read covers a note, and Mark unread makes the note new again", () => {
  const { store, first } = setup();
  store.addSideNote(first.id, NOTE);
  expect(store.markRead(first.id, true)).toMatchObject({ section: "quiet", unseen: 0 });
  const { through_seq } = store.markUnread(first.id);
  expect(rowOf(store, first.id)).toMatchObject({ section: "new", unseen: 1, latest_preview: "Heads up · The import now skips rows without a date." });
  store.markSeen(first.id, through_seq);
  expect(rowOf(store, first.id)).toMatchObject({ unseen: 0 });
});

test("a note shows as new while the person's reply waits, and is no answer to it: once looked at, the row is Sent again", () => {
  const { store, first } = setup();
  const { reply } = store.sendReply(first.id, { words: "Also count the skipped rows.", idempotency_key: "r1", questions: [] });
  expect(rowOf(store, first.id)).toMatchObject({ section: "sent" });
  store.addSideNote(first.id, NOTE);
  expect(rowOf(store, first.id)).toMatchObject({ section: "new", unread: true, last_author: "person", sent: { checked_at: null } });
  store.markSeen(first.id);
  expect(rowOf(store, first.id)).toMatchObject({ section: "sent", unread: false });
  expect(store.wakeContext(store.message(reply.id)!, "ses_a").messages).toBe(2);
});

test("an agent's message after an unseen note is what the row says", () => {
  const { store, clock, project, first } = setup();
  store.addSideNote(first.id, NOTE);
  clock.now += 60_000;
  store.sendMessage({ project_id: project.id, author: AGENT, reply_to: first.id, body: "The import is done." });
  expect(rowOf(store, first.id)).toMatchObject({ unseen: 2, latest_preview: "The import is done.", last_at: "2026-12-27T15:02:00.000Z", last_note_at: "2026-12-27T15:01:00.000Z" });
});

test("a window or phone that does not know notes clears one it stands before, never an agent's message it was not shown", () => {
  const { store, project, first } = setup();
  const shown = store.messageCursor(first.id)!;
  store.addSideNote(first.id, NOTE);
  // It sends the newest message it drew: without this the thread would stay new there however often it is opened.
  expect(store.markSeen(first.id, shown, false)).toMatchObject({ unseen: 0, unread: false });
  store.sendMessage({ project_id: project.id, author: AGENT, reply_to: first.id, body: "The import is done." });
  store.addSideNote(first.id, { ...NOTE, id: "ses_a:2" });
  expect(store.markSeen(first.id, shown, false)).toMatchObject({ unseen: 2 });
});

test("in a coordinator's chat a note stands after a message the window draws, not after the note that wakes the coordinator", () => {
  const { store, first } = setup();
  store.tellAsCoordinator(first.id, { body: "Look at the board.", to: { host: "claude-code", session: "ses_a" }, coordinator_note: { coordinator: "crd_1", name: "Lead", host: "claude-code", kind: "watch" } } as Parameters<InboxStore["tellAsCoordinator"]>[1]);
  expect(store.threadMessageIds(first.id)).toHaveLength(2);
  expect(store.addSideNote(first.id, NOTE).after).toBe(first.id);
});

test("no agent reads a note", () => {
  const { store, first } = setup();
  store.addSideNote(first.id, NOTE);
  for (const forAgent of [true, false]) expect(JSON.stringify(store.thread(first.id, forAgent))).not.toContain("skips rows");
});

test("a reply that quotes the note tells the agent the whole note, and the window shows only the person's words", () => {
  const { store, first } = setup();
  store.addSideNote(first.id, NOTE);
  const { reply } = store.sendReply(first.id, { words: "Add the count to the summary.", idempotency_key: "r1", questions: [], quote: { of: first.id, note: NOTE.id, time: "10:04 AM" } });
  expect(reply.quote).toEqual({ of: first.id, note: NOTE.id });
  for (const said of ["Heads up", NOTE.line, "how many were skipped", "10:04 AM"]) expect(reply.body).toContain(said);
  expect(reply.body.endsWith("\n\nAdd the count to the summary.")).toBe(true);
  expect(replyWords(reply.body)).toBe("Add the count to the summary.");
});

test("a reply saved for later keeps which note it answers", () => {
  const { store, first } = setup();
  store.addSideNote(first.id, NOTE);
  const saved = store.saveReplyDraft(first.id, { body: "Add the count.", base: null, quote: { of: first.id, note: NOTE.id } })!;
  expect(store.saveReplyDraft(first.id, { body: "Add the count, please.", base: saved.updated_at })!.quote).toEqual({ of: first.id, note: NOTE.id });
});

test("a quote of a note the thread does not have is refused, and nothing is written", () => {
  const { store, first } = setup();
  expect(() => store.sendReply(first.id, { words: "Hm.", idempotency_key: "r1", questions: [], quote: { of: first.id, note: "ses_a:1" } })).toThrow("quote.note");
  expect(store.thread(first.id)!.messages).toHaveLength(1);
});
