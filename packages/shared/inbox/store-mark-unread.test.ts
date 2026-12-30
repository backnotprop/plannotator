/**
 * Mark unread (the owner's ask, 2026-10-31: "I need a way to mark a message
 * unread"): the store's rules, proved on a real store in a temp dir, a replay
 * from disk included. The latest agent message is new again, so the row is
 * New and bold; on a thread marked read the Mark read no longer stands and
 * what it set aside is reopened, a 👍 on it kept (the owner, 2026-12-01); a
 * look capped at `through_seq` puts the look back; nothing is written to the
 * thread but the reopened note an agent told of a set-aside question gets;
 * nothing is written at all where there is nothing to make unread.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { markProjectRead, unmarkProjectRead } from "./project-batch";
import { InboxError } from "./schema";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function open(dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-markunread-"))) {
  if (!roots.includes(dir)) roots.push(dir);
  const clock = { now: Date.parse("2026-10-31T15:00:00.000Z") };
  const store = InboxStore.open(dir, { now: () => new Date(clock.now) });
  return { store, dir, clock };
}

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };
const QUESTION = ["Which layout should the invoice list use?", "", ":::question", "Which layout?", "", "- [ ] Cards", "- [ ] A dense table", ":::"].join("\n");

function setup(dir?: string) {
  const opened = open(dir);
  const project = opened.store.ensureProject({ name: "billing", root: "/work/billing" });
  const first = opened.store.sendMessage({ project_id: project.id, author: AGENT, body: "Started on the invoice list." }).message;
  const update = opened.store.sendMessage({ project_id: project.id, author: AGENT, body: "Update: the list renders now.", reply_to: first.id }).message;
  return { ...opened, project, first, update };
}

const rowOf = (store: InboxStore, threadId: string) => store.listRows().find((r) => r.thread_id === threadId)!;

/** A thread with one question, marked read: the question closed, the row in Quiet. */
function markedRead() {
  const opened = setup();
  const asked = opened.store.sendMessage({ project_id: opened.project.id, author: { ...AGENT, session: "ses_b" }, body: QUESTION }).message;
  opened.store.markRead(asked.id, true);
  expect(rowOf(opened.store, asked.id)).toMatchObject({ section: "quiet", read_at: "2026-10-31T15:00:00.000Z" });
  return { ...opened, asked };
}

const questionStates = (store: InboxStore, threadId: string) => store.questionsOf(threadId).map((q) => q.state);

test("a reply undone is no look: opening the thread marks it read again", () => {
  const { store, first, update } = setup();
  const { reply } = store.sendReply(update.id, { words: "Looks good.", idempotency_key: "k1", questions: [] });
  store.takeBack(reply.id);
  expect(rowOf(store, first.id)).toMatchObject({ unread: true });
  store.markSeen(first.id);
  expect(rowOf(store, first.id)).toMatchObject({ unread: false, unseen: 0 });
});

describe("Mark unread", () => {
  test("a thread read by opening it goes back to New, bold, with only its latest agent message new; a replay keeps it", () => {
    const { store, dir, first } = setup();
    store.markSeen(first.id);
    expect(rowOf(store, first.id)).toMatchObject({ section: "quiet", unread: false, unseen: 0 });

    const { thread: row, wrote } = store.markUnread(first.id);
    expect(wrote).toBe(true);
    expect(row).toMatchObject({ section: "new", unread: true, unseen: 1, read_at: null, sent: null });
    // Nothing sent: no message written to the thread.
    expect(store.thread(first.id)!.messages).toHaveLength(2);

    const again = InboxStore.open(dir);
    expect(rowOf(again, first.id)).toMatchObject({ section: "new", unread: true, unseen: 1 });
    // The next look reads it again.
    expect(again.markSeen(first.id)).toMatchObject({ section: "quiet", unread: false });
  });

  test("an opened thread whose questions still wait stays in Waiting on you, bold, its questions and counts as they were", () => {
    const { store, dir, project } = setup();
    const two = [QUESTION, "", ":::question", "Ship it today?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
    const asked = store.sendMessage({ project_id: project.id, author: { ...AGENT, session: "ses_b" }, body: two }).message;
    store.markSeen(asked.id);
    const opened = rowOf(store, asked.id);
    expect(opened).toMatchObject({ section: "waiting", unread: false, unseen: 0, read_at: null });
    expect(opened.questions.open).toBe(2);
    const states = questionStates(store, asked.id);
    expect(states).toEqual(["open", "open"]);

    const { thread: row, wrote } = store.markUnread(asked.id);
    expect(wrote).toBe(true);
    // Only the look moves: same group, same questions and counts, bold again, nothing written to the thread.
    expect(row).toMatchObject({ section: "waiting", unread: true, unseen: 1, read_at: null, sent: null });
    expect(row.questions).toEqual(opened.questions);
    expect(row.waiting_on_person).toBe(opened.waiting_on_person);
    expect(questionStates(store, asked.id)).toEqual(states);
    expect(store.thread(asked.id)!.messages).toHaveLength(1);
    expect(rowOf(InboxStore.open(dir), asked.id)).toMatchObject({ section: "waiting", unread: true, unseen: 1 });
    // The next look reads it again, still waiting on its questions.
    expect(store.markSeen(asked.id)).toMatchObject({ section: "waiting", unread: false, unseen: 0 });
  });

  test("on a thread marked read the Mark read no longer stands: bold again, its question reopened, a replay included", () => {
    const { store, dir, asked, clock } = markedRead();

    const { thread: row, wrote } = store.markUnread(asked.id);
    expect(wrote).toBe(true);
    expect(row).toMatchObject({ read_at: null, section: "waiting", unread: true, unseen: 1 });
    expect(questionStates(store, asked.id)).toEqual(["open"]);
    expect(store.message(asked.id)!.person_read_seq ?? null).toBeNull();
    expect(rowOf(InboxStore.open(dir), asked.id)).toMatchObject({ read_at: null, section: "waiting", unread: true });

    // Nothing was set aside any more, so the agent is told nothing, and the next look does not make it read.
    clock.now += 10_000;
    expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
    expect(store.markSeen(asked.id)).toMatchObject({ read_at: null, section: "waiting", unread: false });
  });

  test("a thread with no question marked read comes back to New, bold", () => {
    const { store, first } = setup();
    store.markRead(first.id, true);
    expect(rowOf(store, first.id)).toMatchObject({ section: "quiet", unread: false });
    // Never opened before its Mark read: both its messages are news again, as they were.
    expect(store.markUnread(first.id).thread).toMatchObject({ read_at: null, section: "new", unread: true, unseen: 2 });
  });

  const reopenedNotes = (store: InboxStore, threadId: string) => store.thread(threadId)!.messages.filter((m) => (m.reopened?.length ?? 0) > 0);
  const setAsideNotes = (store: InboxStore, threadId: string) => store.thread(threadId)!.messages.filter((m) => (m.set_aside?.length ?? 0) > 0);

  test("once the agent was told the question was set aside, Mark unread tells it the question is open again, after its Undo window", () => {
    const { store, asked, clock } = markedRead();
    store.tellSetAside(asked.id, 0);
    store.markUnread(asked.id);
    expect(questionStates(store, asked.id)).toEqual(["open"]);
    expect(rowOf(store, asked.id)).toMatchObject({ read_at: null, unread: true });
    // Held while the notice's Undo can still take it back.
    expect(reopenedNotes(store, asked.id)).toHaveLength(0);
    expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
    clock.now += 10_000;
    expect(store.setAsideDue(10_000)).toContain(asked.id);
    expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(1);
    expect(reopenedNotes(store, asked.id)).toHaveLength(1);
    // Told once.
    clock.now += 10_000;
    expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
    expect(store.setAsideDue(10_000)).not.toContain(asked.id);
  });

  test("Mark unread then its Undo on a thread whose agent was told: the agent is told nothing, then or later", () => {
    const { store, asked, clock } = markedRead();
    store.tellSetAside(asked.id, 0);
    const notes = store.thread(asked.id)!.messages.length;
    store.markUnread(asked.id);
    clock.now += 3_000;
    expect(store.undoMarkUnread(asked.id).wrote).toBe(true);
    clock.now += 60_000;
    expect(store.setAsideDue(10_000)).not.toContain(asked.id);
    expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
    expect(store.thread(asked.id)!.messages).toHaveLength(notes);
    expect(reopenedNotes(store, asked.id)).toHaveLength(0);
    expect(setAsideNotes(store, asked.id)).toHaveLength(1);
    expect(questionStates(store, asked.id)).toEqual(["closed"]);
  });

  describe("the held reopened note", () => {
    const TWO = [QUESTION, "", ":::question", "Ship it today?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
    /** The agent asked (two questions with `two`), the thread was marked read and the agent told; then Mark unread. */
    const toldThenUnread = (two = false, dir?: string) => {
      const opened = setup(dir);
      const asked = opened.store.sendMessage({ project_id: opened.project.id, author: { ...AGENT, session: "ses_b" }, body: two ? TWO : QUESTION }).message;
      opened.store.markRead(asked.id, true);
      opened.store.tellSetAside(asked.id, 0);
      opened.store.markUnread(asked.id);
      return { ...opened, asked };
    };
    const answer = (store: InboxStore, askedId: string, index: number, key: string) => {
      const q = store.questionsOf(askedId)[index]!;
      store.sendReply(askedId, { idempotency_key: key, questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [index === 0 ? "Cards" : "Yes"] } }] });
    };

    test("the person answers and sends inside the window: the answer goes, and no reopened note ever follows it", () => {
      const { store, asked, clock } = toldThenUnread();
      clock.now += 3_000;
      answer(store, asked.id, 0, "r1");
      expect(questionStates(store, asked.id)).toEqual(["sent"]);
      clock.now += 10_000;
      expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
      expect(reopenedNotes(store, asked.id)).toHaveLength(0);
      // The hold is dropped: nothing is owed later either.
      expect(store.message(asked.id)!.reopen_held_at).toBeUndefined();
      expect(store.setAsideDue(10_000)).not.toContain(asked.id);
    });

    test("one of two questions answered inside the window: the reopened note names only the other", () => {
      const { store, asked, clock } = toldThenUnread(true);
      answer(store, asked.id, 0, "r1");
      clock.now += 10_000;
      const notes = store.tellSetAside(asked.id, 10_000);
      expect(notes).toHaveLength(1);
      expect(notes[0]!.reopened).toEqual([`${asked.id}/${store.questionsOf(asked.id)[1]!.key}`]);
    });

    test("a stop inside the window: the next start still sends it after the window, and nothing after an Undo or an answer", () => {
      const restart = (dir: string, at: number) => InboxStore.open(dir, { now: () => new Date(at) });
      const plain = toldThenUnread();
      plain.clock.now += 3_000;
      const later = restart(plain.dir, plain.clock.now);
      expect(later.setAsideDue(10_000)).not.toContain(plain.asked.id);
      // The server's start-up sweep: due ones now, the rest once their window passes.
      expect(later.setAsideDue(0)).toContain(plain.asked.id);
      const afterWindow = restart(plain.dir, plain.clock.now + 10_000);
      expect(afterWindow.setAsideDue(10_000)).toContain(plain.asked.id);
      expect(afterWindow.tellSetAside(plain.asked.id, 10_000)).toHaveLength(1);
      expect(reopenedNotes(afterWindow, plain.asked.id)).toHaveLength(1);

      const undone = toldThenUnread();
      expect(undone.store.undoMarkUnread(undone.asked.id).wrote).toBe(true);
      const undoneLater = restart(undone.dir, undone.clock.now + 20_000);
      expect(undoneLater.setAsideDue(0)).not.toContain(undone.asked.id);
      expect(undoneLater.tellSetAside(undone.asked.id, 10_000)).toHaveLength(0);

      const answered = toldThenUnread();
      answer(answered.store, answered.asked.id, 0, "r1");
      const answeredLater = restart(answered.dir, answered.clock.now + 20_000);
      expect(answeredLater.tellSetAside(answered.asked.id, 10_000)).toHaveLength(0);
      expect(reopenedNotes(answeredLater, answered.asked.id)).toHaveLength(0);
    });

    test("a clock stepped back inside the window: the hold stays and its note goes once the window has passed", () => {
      const { store, asked, clock } = toldThenUnread();
      clock.now -= 60_000;
      expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
      expect(store.message(asked.id)!.reopen_held_at).toBeDefined();
      clock.now += 60_000 + 10_000;
      expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(1);
      expect(reopenedNotes(store, asked.id)).toHaveLength(1);
    });

    test("Mark read again inside the window: the agent is told nothing at all, and the hold is dropped", () => {
      const { store, asked, clock } = toldThenUnread();
      const messages = store.thread(asked.id)!.messages.length;
      clock.now += 3_000;
      store.markRead(asked.id, true);
      clock.now += 10_000;
      expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
      expect(store.message(asked.id)!.reopen_held_at).toBeUndefined();
      clock.now += 60_000;
      expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
      expect(store.thread(asked.id)!.messages).toHaveLength(messages);
      expect(questionStates(store, asked.id)).toEqual(["closed"]);
    });

    test("Mark unread, Mark read, Mark unread again: one reopened note at most, once the last window has passed", () => {
      const { store, asked, clock } = toldThenUnread();
      clock.now += 3_000;
      store.markRead(asked.id, true);
      clock.now += 3_000;
      store.markUnread(asked.id);
      // The first Mark unread's window has passed, the second's has not.
      clock.now += 5_000;
      expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
      clock.now += 5_000;
      expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(1);
      clock.now += 60_000;
      expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
      expect(reopenedNotes(store, asked.id)).toHaveLength(1);
      expect(setAsideNotes(store, asked.id)).toHaveLength(1);
    });

    test("archived inside the window: nothing while archived; Unarchive sends what is still owed", () => {
      const { store, asked, clock } = toldThenUnread();
      clock.now += 3_000;
      store.resolveThread(asked.id, true);
      clock.now += 20_000;
      expect(store.setAsideDue(10_000)).not.toContain(asked.id);
      expect(store.tellSetAside(asked.id, 10_000)).toHaveLength(0);
      store.resolveThread(asked.id, false);
      expect(store.setAsideDue(10_000)).toContain(asked.id);
      const notes = store.tellSetAside(asked.id, 10_000);
      expect(notes).toHaveLength(1);
      expect(notes[0]!.reopened).toEqual([`${asked.id}/${store.questionsOf(asked.id)[0]!.key}`]);
      expect(questionStates(store, asked.id)).toEqual(["open"]);
    });
  });

  test("Mark unread's Undo puts back the same Mark read exactly: its seq and time, the look, what it closed, a 👍 tied to it, a snooze", () => {
    const { store, dir, asked, clock } = markedRead();
    const root = store.message(asked.id)!;
    const setAside = store.questionsOf(asked.id).map((q) => q.state);
    const until = new Date(clock.now + 86_400_000).toISOString();
    store.setSnooze(asked.id, until);
    const before = rowOf(store, asked.id);
    const snoozed = () => store.snoozes().filter((s) => s.thread_id === asked.id);
    expect(snoozed()).toHaveLength(1);
    const snooze = snoozed();
    const question = store.questionsOf(asked.id)[0]!;

    clock.now += 2_000;
    store.markUnread(asked.id);
    expect(rowOf(store, asked.id)).toMatchObject({ read_at: null, unread: true });
    clock.now += 2_000;
    expect(store.undoMarkUnread(asked.id)).toMatchObject({ wrote: true, thread: { read_at: before.read_at, unread: before.unread, unseen: before.unseen, section: before.section } });

    const now = store.message(asked.id)!;
    expect(now.person_read_seq).toBe(root.person_read_seq);
    expect(now.person_read_at).toBe(root.person_read_at);
    expect(now.person_seen_seq).toBe(root.person_seen_seq);
    expect(now.person_seen_before_read).toBe(root.person_seen_before_read);
    expect(store.questionsOf(asked.id).map((q) => q.state)).toEqual(setAside);
    expect(question.state).toBe("closed");
    expect(snoozed()).toEqual(snooze);
    // A replay agrees, and E (Move back) still reopens what that Mark read closed.
    expect(rowOf(InboxStore.open(dir), asked.id)).toMatchObject({ read_at: before.read_at });
    store.markRead(asked.id, false);
    expect(questionStates(store, asked.id)).toEqual(["open"]);
  });

  test("Mark unread's Undo on a read a 👍 made: the 👍 is tied to that read again, so taking it back ends the read as before", () => {
    const { store, first, update } = setup();
    store.ackMessage(update.id, true);
    const readSeq = store.message(first.id)!.person_read_seq;
    expect(store.message(update.id)!.ack?.read_seq).toBe(readSeq);
    store.markUnread(first.id);
    expect(store.undoMarkUnread(first.id).wrote).toBe(true);
    expect(store.message(first.id)!.person_read_seq).toBe(readSeq);
    expect(rowOf(store, first.id).read_at).not.toBeNull();
    store.ackMessage(update.id, false);
    expect(rowOf(store, first.id).read_at).toBeNull();
  });

  test("Mark unread's Undo writes nothing once the thread changed, or with nothing of its own to undo", () => {
    const { store, asked, project } = markedRead();
    expect(store.undoMarkUnread(asked.id).wrote).toBe(false);
    store.markUnread(asked.id);
    store.sendMessage({ project_id: project.id, author: { ...AGENT, session: "ses_b" }, body: "Also: the export button works.", reply_to: asked.id });
    expect(store.undoMarkUnread(asked.id)).toMatchObject({ wrote: false, thread: { read_at: null } });
    // Only once.
    const fresh = markedRead();
    fresh.store.markUnread(fresh.asked.id);
    expect(fresh.store.undoMarkUnread(fresh.asked.id).wrote).toBe(true);
    expect(fresh.store.undoMarkUnread(fresh.asked.id).wrote).toBe(false);
  });

  test("a 👍 that marked the thread read stays: Mark unread does not take it back", () => {
    const { store, first, update } = setup();
    store.ackMessage(update.id, true);
    expect(rowOf(store, first.id).read_at).not.toBeNull();
    store.markUnread(first.id);
    expect(store.message(update.id)!.ack).not.toBeNull();
    expect(rowOf(store, first.id)).toMatchObject({ read_at: null, section: "new", unread: true });
    // The person can still take it back themselves.
    store.ackMessage(update.id, false);
    expect(store.message(update.id)!.ack ?? null).toBeNull();
  });

  test("a Mark read after a Mark unread is a new Mark read: it closes the question again", () => {
    const { store, asked } = markedRead();
    const readSeq = store.message(asked.id)!.person_read_seq;
    store.markUnread(asked.id);
    expect(store.markRead(asked.id, true)).toMatchObject({ section: "quiet", unread: false });
    expect(store.message(asked.id)!.person_read_seq).not.toBe(readSeq);
    expect(questionStates(store, asked.id)).toEqual(["closed"]);
  });

  test("Mark unread on a thread marked read reopens its question, so a 👍 waits on it: refused until a Mark read sets it aside again", () => {
    const { store, project, asked } = markedRead();
    store.markUnread(asked.id);
    const done = store.sendMessage({ project_id: project.id, author: { ...AGENT, session: "ses_b" }, body: "Done.", reply_to: asked.id }).message;
    expect(() => store.ackMessage(done.id, true)).toThrow(expect.objectContaining({ code: "question_open" }));
    store.markRead(asked.id, true);
    store.ackMessage(done.id, true);
    expect(store.message(done.id)!.ack).not.toBeNull();
  });

  test("Mark read on a row whose Mark read stands gives the look back alone; taking the look back again leaves that Mark read and its question closed", () => {
    const { store, asked } = markedRead();
    const { person_read_seq, person_read_at } = store.message(asked.id)!;
    // An older Inbox's Mark unread (or Mark all as read's Undo) left the Mark read standing with its look taken back.
    store.takeLookBack(asked.id);
    expect(rowOf(store, asked.id)).toMatchObject({ section: "new", unread: true, read_at: person_read_at });
    expect(store.markRead(asked.id, true)).toMatchObject({ section: "quiet", unread: false, read_at: person_read_at });
    expect(store.message(asked.id)!.person_read_seq).toBe(person_read_seq);
    expect(store.takeLookBack(asked.id)).toMatchObject({ wrote: true, thread: { section: "new", unread: true, read_at: person_read_at } });
    expect(questionStates(store, asked.id)).toEqual(["closed"]);
  });

  test("Mark all as read takes a row whose look was taken back as a look; its Undo takes the look back again, never a Move back", () => {
    const { store, project, first, asked } = markedRead();
    store.markSeen(first.id);
    // An older Inbox's Mark unread left the Mark read standing with its look taken back.
    store.takeLookBack(asked.id);
    const batch = markProjectRead(store, project.id, "all");
    expect(batch).toEqual({ read: [], looked: [asked.id] });
    expect(rowOf(store, asked.id)).toMatchObject({ section: "quiet", unread: false });
    unmarkProjectRead(store, project.id, batch.read, batch.looked);
    expect(rowOf(store, asked.id)).toMatchObject({ section: "new", unread: true });
    expect(questionStates(store, asked.id)).toEqual(["closed"]);
  });

  describe("Undo (a look capped at `through_seq`)", () => {
    const mirror = (store: InboxStore, id: string) => {
      const { person_seen_seq, person_read_seq, person_read_at, person_seen_before_read } = store.message(id)!;
      return { person_seen_seq, person_read_seq, person_read_at, person_seen_before_read };
    };

    test("puts back exactly what was there on a thread read by opening it", () => {
      const { store, first } = setup();
      store.markSeen(first.id);
      const before = mirror(store, first.id);
      const { through_seq } = store.markUnread(first.id);
      store.markSeen(first.id, through_seq);
      expect(mirror(store, first.id)).toEqual(before);
      expect(rowOf(store, first.id)).toMatchObject({ section: "quiet", unread: false });
    });

    test("on a thread that was marked read, the look and then a Mark read (the window's Undo) read it again", () => {
      const { store, asked } = markedRead();
      const { through_seq } = store.markUnread(asked.id);
      store.markSeen(asked.id, through_seq);
      store.markRead(asked.id, true);
      expect(rowOf(store, asked.id)).toMatchObject({ section: "quiet", unread: false });
      expect(rowOf(store, asked.id).read_at).not.toBeNull();
      expect(questionStates(store, asked.id)).toEqual(["closed"]);
    });

    test("a question that arrived during the toast stays open and new, on a thread that was marked read", () => {
      const { store, project, asked } = markedRead();
      const { through_seq } = store.markUnread(asked.id);
      const next = store.sendMessage({ project_id: project.id, author: { ...AGENT, session: "ses_b" }, body: QUESTION, reply_to: asked.id }).message;

      store.markSeen(asked.id, through_seq);
      expect(questionStates(store, next.id)).toEqual(["open"]);
      expect(rowOf(store, asked.id)).toMatchObject({ section: "waiting", unread: true, unseen: 1 });
    });

    test("a message that arrived during the toast stays new, on a thread read by opening it", () => {
      const { store, project, first, update } = setup();
      store.markSeen(first.id);
      const { through_seq } = store.markUnread(first.id);
      store.sendMessage({ project_id: project.id, author: AGENT, body: "Update: the totals are in.", reply_to: update.id });

      store.markSeen(first.id, through_seq);
      expect(rowOf(store, first.id)).toMatchObject({ section: "new", unread: true, unseen: 1 });
    });
  });

  test("writes nothing, and says so, where there is nothing to make unread", () => {
    const { store, project, first, update } = setup();
    // Already new.
    let cursor = store.cursor();
    expect(store.markUnread(first.id)).toMatchObject({ wrote: false, thread: { section: "new", unread: true } });
    expect(store.cursor()).toBe(cursor);
    // The person's reply after the latest agent message (a reply is a look): Sent stays Sent.
    store.sendReply(update.id, { words: "Looks right.", idempotency_key: "k1", questions: [] });
    cursor = store.cursor();
    expect(store.markUnread(first.id)).toMatchObject({ wrote: false, thread: { section: "sent", unread: false } });
    expect(store.cursor()).toBe(cursor);
    // A thread the person started, no agent message yet.
    const mine = store.startPersonThread({ project_id: project.id, body: "Can you look at the totals?", to: { host: "claude-code", session: "ses_a" }, idempotency_key: "p1" }).message;
    cursor = store.cursor();
    expect(store.markUnread(mine.id).wrote).toBe(false);
    expect(store.cursor()).toBe(cursor);
  });

  test("a second Mark unread on a thread marked read writes nothing", () => {
    const { store, asked } = markedRead();
    store.markUnread(asked.id);
    const cursor = store.cursor();
    expect(store.markUnread(asked.id).wrote).toBe(false);
    expect(store.cursor()).toBe(cursor);
  });

  test("an archived thread refuses, one that came back too; an unknown one is not found", () => {
    const { store, project, first, update } = setup();
    store.resolveThread(first.id, true);
    const refused = (id: string) => {
      try {
        store.markUnread(id);
      } catch (cause) {
        return (cause as InboxError).code;
      }
      return null;
    };
    expect(refused(first.id)).toBe("thread_resolved");
    store.sendMessage({ project_id: project.id, author: AGENT, body: "Back with news.", reply_to: update.id });
    expect(refused(first.id)).toBe("thread_resolved");
    expect(refused("msg_nope")).toBe("thread_not_found");
  });
});
