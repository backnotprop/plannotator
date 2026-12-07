/**
 * What the window draws a sent reply from (the quiet list, packages/inbox/thread/sentFeedbackRows.ts): the person's own
 * words stored apart at send (`own_words`) and the comments a Send carried on messages' text (`sentMessageAnnotations`).
 * What regresses: the words missing or holding what the Send added, the field reaching an agent, the stored body
 * changing, or the records listing drafts, file comments or another thread's.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "./store";
import { SENT_COMMENT_SHOWN_CHARS, sentCommentShown } from "./sent-comment-rows";
import { SKILL_TEXT, SKILLS_BLOCK } from "../../../tests/helpers/inbox-skills-block";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-sent-feedback-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  const project = store.ensureProject({ name: "harbor", root: dir });
  const author = { kind: "agent" as const, host: "claude-code", session: "s1", name: "Claude Code" };
  return { dir, store, project, author };
}

const comment = (id: string, originalText: string, text: string) => ({ id, type: "COMMENT", blockId: "block-0", startOffset: 0, endOffset: originalText.length, originalText, text, createdA: 1 });

test("a reply keeps the person's own words apart, for the window only; the body the agent reads is unchanged", () => {
  const { dir, store, project, author } = world();
  const asked = store.sendMessage({ project_id: project.id, author, subject: "Berth scheduler fix", body: "Two choices.\n\n:::question\nWhich window?\n\n- [ ] Scheduled\n- [ ] Padded\n:::" }).message;
  const q = store.questionsOf(asked.id)[0]!;
  const { reply } = store.sendReply(asked.id, {
    idempotency_key: "r1",
    words: "  Bob Tully wants this before Thursday.  ",
    questions: [{ key: q.key, revision: 0, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Padded"], note: "Pilots board early." } }] as never,
    feedback: "# Feedback on your messages\n\nmade up",
  });
  // The body still carries everything the Send composed for the agent.
  expect(reply.body).toContain("Bob Tully wants this before Thursday.");
  expect(reply.body).toContain("# Feedback on your messages");
  expect(reply.body).not.toBe("Bob Tully wants this before Thursday.");

  const shown = store.windowThread(asked.thread_id)!.messages.find((m) => m.id === reply.id)!;
  expect(shown.own_words).toBe("Bob Tully wants this before Thursday.");
  expect(shown.body).toBe(reply.body);
  // Never in what an agent reads, nor in the plain thread read the tools return.
  expect(store.agentThread(asked.thread_id)!.messages.find((m) => m.id === reply.id)).not.toHaveProperty("own_words");
  expect(store.thread(asked.thread_id)!.messages.find((m) => m.id === reply.id)).not.toHaveProperty("own_words");
  expect(store.messageWire(reply.id)).not.toHaveProperty("own_words");

  // Stored: it comes back after a restart.
  const again = InboxStore.open(dir);
  expect(again.windowThread(asked.thread_id)!.messages.find((m) => m.id === reply.id)!.own_words).toBe("Bob Tully wants this before Thursday.");
});

test("a reply of answers alone stores empty words; an agent's message and a message the store did not compose have none", () => {
  const { store, project, author } = world();
  const asked = store.sendMessage({ project_id: project.id, author, subject: "S", body: ":::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::" }).message;
  const q = store.questionsOf(asked.id)[0]!;
  const { reply } = store.sendReply(asked.id, { idempotency_key: "r1", questions: [{ key: q.key, revision: 0, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Yes"] } }] as never });
  const thread = store.windowThread(asked.thread_id)!;
  expect(thread.messages.find((m) => m.id === reply.id)!.own_words).toBe("");
  expect(thread.messages.find((m) => m.id === asked.id)).not.toHaveProperty("own_words");
  // A person's message the store did not compose (a thread they started) keeps the body as typed, no field.
  const started = store.startPersonThread({ project_id: asked.project_id, body: "Look at the tide table.", to: { host: "claude-code", session: "s1" }, idempotency_key: "t1" }).message;
  expect(store.windowThread(started.thread_id)!.messages[0]).not.toHaveProperty("own_words");
});

test("the comments a Send carried on messages' text: sent ones only, this thread's, not on files", () => {
  const { store, project, author } = world();
  const a = store.sendMessage({ project_id: project.id, author, subject: "Fix", body: "The scheduler loads the tide table we load at startup." }).message;
  const other = store.sendMessage({ project_id: project.id, author, subject: "Other", body: "Another thread's words." }).message;
  store.saveMessageAnnotation(a.id, comment("ann-1", "the tide table", "Which version?"));
  store.saveMessageAnnotation(a.id, comment("ann-2", "at startup", "Reload it."));
  store.saveMessageAnnotation(other.id, comment("ann-x", "Another", "Not this thread."));
  expect(store.sentMessageAnnotations(a.thread_id)).toEqual([]);

  const { reply } = store.sendReply(a.id, { idempotency_key: "r1", words: "", feedback: "# Feedback on your messages\n\nmade up", annotation_ids: ["ann-1", "ann-2"] });
  // A draft made after the Send is not a sent comment.
  store.saveMessageAnnotation(a.id, comment("ann-3", "loads", "Draft."));

  const sent = store.sentMessageAnnotations(a.thread_id);
  expect(sent.map((r) => r.id)).toEqual(["ann-1", "ann-2"]);
  expect(sent.every((r) => r.sent_reply_id === reply.id && r.message !== undefined)).toBe(true);
  expect(store.earlierAnnotations(a.thread_id)).toEqual([]);
  // The count the window checks them against.
  expect(store.windowThread(a.thread_id)!.messages.find((m) => m.id === reply.id)!.sent_annotations).toBe(2);
  // The files read's one pass gives the same three lists.
  const lists = store.threadAnnotationLists(a.thread_id);
  expect(lists.pending.map((r) => r.id)).toEqual(["ann-3"]);
  expect(lists.onMessages).toEqual(sent);
  expect(lists.earlier).toEqual([]);
  expect(store.pendingAnnotations(a.thread_id)).toEqual(lists.pending);
});

test("words carrying a skills block (Picture it, Guided review, a branch review's ask) store their own words without it; the body keeps it", () => {
  const { store, project, author } = world();
  const asked = store.sendMessage({ project_id: project.id, author, subject: "Berth board", body: "The berth board is ready for a look." }).message;
  const words = `Picture the berth board for Ada Novak.\n\n${SKILLS_BLOCK}`;
  const { reply } = store.sendReply(asked.id, { idempotency_key: "r1", words, questions: [] });
  expect(reply.body).toContain(SKILL_TEXT);
  expect(reply.body.startsWith("Picture the berth board for Ada Novak.")).toBe(true);
  const shown = store.windowThread(asked.thread_id)!.messages.find((m) => m.id === reply.id)!;
  expect(shown.own_words).toBe("Picture the berth board for Ada Novak.");
  expect(shown.body).toBe(reply.body);
});

test("a long sent comment is served cut to what a row shows, flagged; a short one is served as it is", () => {
  const long = "Use the actual arrival when there is one. ".repeat(20);
  const record = { id: "ann-1", project_id: "p", thread_id: "t", message_id: "m", attachment_id: "", path: "m", version: "current", message: { at: "x" }, annotation: { id: "ann-1", originalText: long, text: "Short." }, created_at: "x", updated_at: "x", removed_at: null, sent_reply_id: "r" } as never;
  const shown = sentCommentShown(record);
  expect((shown.annotation.originalText as string).length).toBeLessThanOrEqual(SENT_COMMENT_SHOWN_CHARS);
  expect(long.startsWith(shown.annotation.originalText as string)).toBe(true);
  expect(shown.annotation.text).toBe("Short.");
  expect(shown.shown_cut).toEqual({ quote: true });
  const short = { ...(record as object), annotation: { id: "ann-1", originalText: "the tide table", text: "Short." } } as never;
  expect(sentCommentShown(short)).toBe(short);
});
