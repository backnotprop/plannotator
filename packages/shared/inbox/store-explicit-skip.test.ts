/**
 * A Send skips a question only when the person chose to ("Skip them"), and one
 * Send to one agent session is ONE reply, even when its answers are on several
 * of that session's messages (approval "inbox-explicit-skip", 2026-10-21).
 *
 * The owner's case that led to it: one Claude Code session posted 8 messages
 * holding 11 questions; the person answered the newest one and pressed Send;
 * the old rule skipped the other 10, in 8 replies, and the agent acted on the
 * first before it saw the answer. Proved on a real store in a temp dir.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import type { InboxAuthor, InboxMessage, InboxQuestion } from "@plannotator/core/inbox-types";
import { inboxStillOpenRevise } from "@plannotator/core/inbox-questions";
import { InboxStore } from "./store";
import { coordinatorEventsSince } from "./coordinator-watch";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const A: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };
const B: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "pi", session: "ses_b", name: null };

const question = (prompt: string) => [":::question", prompt, "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
const asking = (...prompts: string[]) => prompts.map(question).join("\n\n");

function open() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-explicit-skip-"));
  roots.push(dir);
  let tick = Date.parse("2026-10-21T15:56:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((tick += 1000)) });
  const project = store.ensureProject({ name: "plannotator", root: "/work/plannotator" });
  return { store, project };
}

/** The owner's thread: one session, 8 messages, 11 questions (4 in the first, 1 in each of the others). */
function ownersThread() {
  const { store, project } = open();
  const root = store.sendMessage({ project_id: project.id, author: A, body: asking("Build #1057 as shown?", "Keep the old toolbar?", "Ship behind a flag?", "Add a setting?") }).message;
  const messages: InboxMessage[] = [root];
  for (const prompt of ["Merge New chat (#2046)?", "Merge Code Font (#855)?", "Merge Enter saves (#2048)?", "Merge the five outside PRs?", "Merge Live versions (#2049)?", "Merge N / Shift+N (#1550)?", "Upload the new install scripts now?"]) {
    messages.push(store.sendMessage({ project_id: project.id, author: A, reply_to: root.id, body: question(prompt) }).message);
  }
  return { store, project, root, messages };
}

const pick = (q: InboxQuestion, label = "Yes"): QuestionAnswer => ({ v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [label] });
const allStates = (store: InboxStore, messages: readonly InboxMessage[]) => messages.flatMap((m) => store.questionsOf(m.id).map((q) => q.state));

describe("the owner's case", () => {
  test("answer 1 of 11 and Send: one reply, the other 10 stay open, and the reply says 10", () => {
    const { store, messages } = ownersThread();
    const last = messages.at(-1)!;
    const q = store.questionsOf(last.id)[0]!;
    const result = store.sendReply(last.id, { idempotency_key: "k-1", questions: [{ key: q.key, revision: 0, answer: pick(q, "Yes") }] });
    const replies = store.thread(messages[0]!.id)!.messages.filter((m) => m.author.kind === "person");
    expect(replies).toHaveLength(1);
    expect(allStates(store, messages).filter((s) => s === "open")).toHaveLength(10);
    expect(allStates(store, messages).filter((s) => s === "sent")).toHaveLength(1);
    const parts = result.reply.body.split("\n\n");
    expect(parts[0]).toBe("Answered 1 question.");
    expect(parts[1]).toBe(`You have 10 other questions open in this thread. They stay open; the person will answer them in the Inbox. Don't re-ask them. ${inboxStillOpenRevise(10)}`);
    expect(result.reply.body).not.toContain("Skipped");
    expect(store.pendingReplies("ses_a").map((m) => m.id)).toEqual([result.reply.id]);
  });

  test("answers on 3 of the session's messages: exactly one reply (one wake), each answer under its message's id", () => {
    const { store, messages } = ownersThread();
    const [first, second, last] = [messages[0]!, messages[1]!, messages.at(-1)!];
    const q1 = store.questionsOf(first.id)[2]!;
    const q2 = store.questionsOf(second.id)[0]!;
    const q3 = store.questionsOf(last.id)[0]!;
    // Saved picks first, as the window does; then one Send naming each message.
    store.savePicks(first.id, [{ key: q1.key, revision: 0, answer: pick(q1, "No") }]);
    store.savePicks(second.id, [{ key: q2.key, revision: 0, answer: pick(q2) }]);
    store.savePicks(last.id, [{ key: q3.key, revision: 0, answer: pick(q3) }]);
    const result = store.sendReply(last.id, {
      idempotency_key: "k-1",
      words: "Go.",
      questions: [
        { message_id: first.id, key: q1.key, revision: 1 },
        { message_id: second.id, key: q2.key, revision: 1 },
        { key: q3.key, revision: 1 },
      ],
    });
    expect(store.pendingReplies("ses_a")).toHaveLength(1);
    expect(result.reply.reply_to).toBe(last.id);
    const body = result.reply.body;
    const parts = body.split("\n\n");
    expect(parts[0]).toBe("Answered 3 questions.");
    expect(parts[1]).toBe("Go.");
    expect(parts[2]).toBe(`You have 8 other questions open in this thread. They stay open; the person will answer them in the Inbox. Don't re-ask them. ${inboxStillOpenRevise(8)}`);
    expect(body).toContain("## Answers to your questions");
    // In thread order, each message by its id, its questions numbered as its cards are.
    const at = [first, second, last].map((m) => body.indexOf(`### Your message ${m.id}`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(body).toContain(`### Your message ${first.id}\n\n1 of 4 questions answered.\n\n#### Q3. Ship behind a flag? (line 16)\nAnswer: No`);
    for (const [m, q] of [[first, q1], [second, q2], [last, q3]] as const) {
      expect(store.questionsOf(m.id).find((x) => x.key === q.key)).toMatchObject({ state: "sent", sent_reply_id: result.reply.id });
    }
    // Replay with the same key: the same reply, nothing new.
    const again = store.sendReply(last.id, { idempotency_key: "k-1", questions: [] });
    expect(again).toMatchObject({ replayed: true, reply: { id: result.reply.id } });
    expect(store.thread(first.id)!.messages.filter((m) => m.author.kind === "person")).toHaveLength(1);
  });

  test("Skip them across messages: only the listed questions are skipped, in the same one reply", () => {
    const { store, messages } = ownersThread();
    const [first, second, last] = [messages[0]!, messages[1]!, messages.at(-1)!];
    const firstQs = store.questionsOf(first.id);
    const q3 = store.questionsOf(last.id)[0]!;
    const result = store.sendReply(last.id, {
      idempotency_key: "k-1",
      questions: [{ key: q3.key, revision: 0, answer: pick(q3) }],
      skip: [...firstQs.map((q) => ({ message_id: first.id, key: q.key })), { message_id: second.id, key: store.questionsOf(second.id)[0]!.key }],
    });
    expect(result.reply.body.split("\n\n")[0]).toBe("Answered 1 question, skipped 5.");
    expect(result.reply.body).toContain("You have 5 other questions open in this thread.");
    expect(store.questionsOf(first.id).every((q) => q.state === "sent" && q.answer?.skipped && q.answer.by_reply)).toBe(true);
    expect(allStates(store, messages).filter((s) => s === "open")).toHaveLength(5);
    expect(store.pendingReplies("ses_a")).toHaveLength(1);
  });

  test("a question that lands after the person pressed Skip them is never skipped: it is not in the list", () => {
    const { store, project, messages } = ownersThread();
    const first = messages[0]!;
    const listed = store.questionsOf(first.id).map((q) => q.key);
    const late = store.sendMessage({ project_id: project.id, author: A, reply_to: first.id, body: question("One more thing?") }).message;
    store.sendReply(first.id, { idempotency_key: "k-1", skip: listed });
    expect(store.questionsOf(late.id)[0]!.state).toBe("open");
  });
});

describe("what one reply may carry", () => {
  test("an answer on another session's message is refused, and nothing is written", () => {
    const { store, project } = open();
    const a = store.sendMessage({ project_id: project.id, author: A, body: question("A's question?") }).message;
    const b = store.sendMessage({ project_id: project.id, author: B, reply_to: a.id, body: question("B's question?") }).message;
    const qa = store.questionsOf(a.id)[0]!;
    const qb = store.questionsOf(b.id)[0]!;
    expect(() =>
      store.sendReply(a.id, {
        idempotency_key: "k-1",
        questions: [{ key: qa.key, revision: 0, answer: pick(qa) }, { message_id: b.id, key: qb.key, revision: 0, answer: pick(qb) }],
      }),
    ).toThrow(expect.objectContaining({ code: "validation_error" }));
    expect(() => store.sendReply(a.id, { idempotency_key: "k-2", skip: [{ message_id: b.id, key: qb.key }] })).toThrow(expect.objectContaining({ code: "validation_error" }));
    expect([...store.questionsOf(a.id), ...store.questionsOf(b.id)].map((q) => q.state)).toEqual(["open", "open"]);
    expect(store.thread(a.id)!.messages).toHaveLength(2);
  });

  test("two sessions in one thread: one reply each", () => {
    const { store, project } = open();
    const a = store.sendMessage({ project_id: project.id, author: A, body: question("A's question?") }).message;
    const b = store.sendMessage({ project_id: project.id, author: B, reply_to: a.id, body: question("B's question?") }).message;
    const qa = store.questionsOf(a.id)[0]!;
    const qb = store.questionsOf(b.id)[0]!;
    store.sendReply(a.id, { idempotency_key: "k-a", questions: [{ key: qa.key, revision: 0, answer: pick(qa) }] });
    store.sendReply(b.id, { idempotency_key: "k-b", questions: [{ key: qb.key, revision: 0, answer: pick(qb) }] });
    expect(store.pendingReplies("ses_a")).toHaveLength(1);
    expect(store.pendingReplies("ses_b")).toHaveLength(1);
  });

  test("a message of another thread is refused", () => {
    const { store, project } = open();
    const a = store.sendMessage({ project_id: project.id, author: A, body: question("Here?") }).message;
    const other = store.sendMessage({ project_id: project.id, author: A, thread: "elsewhere", body: question("There?") }).message;
    expect(other.thread_id).not.toBe(a.thread_id);
    const q = store.questionsOf(other.id)[0]!;
    expect(() => store.sendReply(a.id, { idempotency_key: "k-1", questions: [{ message_id: other.id, key: q.key, revision: 0, answer: pick(q) }] })).toThrow(
      expect.objectContaining({ code: "validation_error" }),
    );
  });

  test("a stale revision on one of the messages refuses the whole reply, and nothing is written", () => {
    const { store, messages } = ownersThread();
    const [first, last] = [messages[0]!, messages.at(-1)!];
    const q1 = store.questionsOf(first.id)[0]!;
    const q3 = store.questionsOf(last.id)[0]!;
    store.savePicks(first.id, [{ key: q1.key, revision: 0, answer: pick(q1) }]);
    expect(() =>
      store.sendReply(last.id, {
        idempotency_key: "k-1",
        questions: [{ key: q3.key, revision: 0, answer: pick(q3) }, { message_id: first.id, key: q1.key, revision: 0 }],
      }),
    ).toThrow(expect.objectContaining({ code: "question_revision_conflict" }));
    expect(allStates(store, messages).filter((s) => s !== "open")).toEqual(["picked"]);
    expect(store.thread(first.id)!.messages.filter((m) => m.author.kind === "person")).toHaveLength(0);
  });

  test("survives a reopen from disk: the same reply, the same questions sent", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-explicit-skip-"));
    roots.push(dir);
    const store = InboxStore.open(dir);
    const project = store.ensureProject({ name: "p", root: "/work/p" });
    const a1 = store.sendMessage({ project_id: project.id, author: A, body: question("One?") }).message;
    const a2 = store.sendMessage({ project_id: project.id, author: A, reply_to: a1.id, body: question("Two?") }).message;
    const [q1, q2] = [store.questionsOf(a1.id)[0]!, store.questionsOf(a2.id)[0]!];
    const sent = store.sendReply(a2.id, { idempotency_key: "k-1", questions: [{ message_id: a1.id, key: q1.key, revision: 0, answer: pick(q1) }, { key: q2.key, revision: 0, answer: pick(q2) }] });
    const again = InboxStore.open(dir);
    expect(again.questionsOf(a1.id)[0]).toMatchObject({ state: "sent", sent_reply_id: sent.reply.id });
    expect(again.questionsOf(a2.id)[0]).toMatchObject({ state: "sent", sent_reply_id: sent.reply.id });
    expect(again.pendingReplies("ses_a").map((m) => m.body)).toEqual([sent.reply.body]);
  });
});

describe("Skip on a card closes the question at once (skip_now)", () => {
  const skip = (q: InboxQuestion): QuestionAnswer => ({ v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [], skipped: true });
  const skipNow = (store: InboxStore, messageId: string, q: InboxQuestion) => store.savePicks(messageId, [{ key: q.key, revision: q.revision, answer: skip(q) }], { unsentOnly: true, skipNow: true });
  const replies = (store: InboxStore, id: string) => store.thread(id)!.messages.filter((m) => m.author.kind === "person");

  test("closes it with no reply and no wake; the others stay open and a later Send carries the answered one and the skip once", () => {
    const { store, project } = open();
    const asked = store.sendMessage({ project_id: project.id, author: A, body: asking("Rename fern-api's client?", "Keep the v1 routes?") }).message;
    const [q1, q2] = store.questionsOf(asked.id);
    expect(skipNow(store, asked.id, q1!)[0]).toMatchObject({ state: "sent", sent_reply_id: null, answer: { skipped: true } });
    expect(replies(store, asked.id)).toHaveLength(0);
    expect(store.pendingReplies("ses_a")).toEqual([]);
    expect(store.openQuestionsOf(asked.thread_id).map((q) => q.prompt)).toEqual(["Keep the v1 routes?"]);
    // Send carries only the answered one; the skip goes with it once, as a skip, never as an answer of the draft.
    store.savePicks(asked.id, [{ key: q2!.key, revision: 0, answer: pick(q2!) }]);
    const first = store.sendReply(asked.id, { idempotency_key: "k-1", questions: [{ key: q2!.key, revision: 1 }] }).reply;
    expect(first.body.split("\n\n")[0]).toBe("Answered 1 question, skipped 1.");
    expect(store.questionsOf(asked.id)[0]).toMatchObject({ state: "sent", sent_reply_id: first.id });
    const second = store.sendReply(asked.id, { idempotency_key: "k-2", words: "Thanks." }).reply;
    expect(second.body).not.toContain("kipped");
    expect(store.pendingReplies("ses_a")).toHaveLength(2);
  });

  test("a question its agent is stopped on is sent as one reply of its own: one wake", () => {
    const { store, project } = open();
    const body = [":::question", "Deploy harbor now?", "", "- [ ] Yes", "- [ ] No", "", "Stopped: the deploy waits on this", ":::"].join("\n");
    const asked = store.sendMessage({ project_id: project.id, author: A, body }).message;
    const q = store.questionsOf(asked.id)[0]!;
    expect(q.stopped).toBe("the deploy waits on this");
    store.savePicks(asked.id, [{ key: q.key, revision: q.revision, answer: skip(q) }], { unsentOnly: true, skipNow: true, sentFrom: { kind: "phone" } });
    const sent = replies(store, asked.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.sent_from).toEqual({ kind: "phone" });
    expect(sent[0]!.body.split("\n\n")[0]).toBe("Skipped 1 question.");
    expect(store.questionsOf(asked.id)[0]).toMatchObject({ state: "sent", sent_reply_id: sent[0]!.id });
    expect(store.pendingReplies("ses_a").map((m) => m.id)).toEqual([sent[0]!.id]);
  });

  test("Undo opens it again, and a Send after it says it is open, not skipped", () => {
    const { store, project } = open();
    const asked = store.sendMessage({ project_id: project.id, author: A, body: asking("Rename fern-api's client?", "Keep the v1 routes?") }).message;
    const [q1, q2] = store.questionsOf(asked.id);
    const closed = skipNow(store, asked.id, q1!)[0]!;
    // The window's Undo: no answer, without unsent_only (a sent question takes a pick again).
    expect(store.savePicks(asked.id, [{ key: q1!.key, revision: closed.revision, answer: null }])[0]).toMatchObject({ state: "open", answer: null });
    const reply = store.sendReply(asked.id, { idempotency_key: "k-1", questions: [{ key: q2!.key, revision: 0, answer: pick(q2!) }] }).reply;
    expect(reply.body.split("\n\n")[0]).toBe("Answered 1 question.");
    expect(store.openQuestionsOf(asked.thread_id).map((q) => q.prompt)).toEqual(["Rename fern-api's client?"]);
  });

  test("Take back of the reply that carried it leaves it closed and untold, so the next Send carries it again", () => {
    const { store, project } = open();
    const asked = store.sendMessage({ project_id: project.id, author: A, body: asking("Rename fern-api's client?") }).message;
    skipNow(store, asked.id, store.questionsOf(asked.id)[0]!);
    const first = store.sendReply(asked.id, { idempotency_key: "k-1", words: "Thanks." }).reply;
    expect(store.questionsOf(asked.id)[0]).toMatchObject({ state: "sent", sent_reply_id: first.id });
    store.takeBack(first.id);
    expect(store.questionsOf(asked.id)[0]).toMatchObject({ state: "sent", sent_reply_id: null, answer: { skipped: true } });
    const again = store.sendReply(asked.id, { idempotency_key: "k-2", words: "Thanks again." }).reply;
    expect(store.questionsOf(asked.id)[0]).toMatchObject({ state: "sent", sent_reply_id: again.id });
  });

  test("the coordinator's wait --on answered does not count it; an answer it does", () => {
    const { store, project } = open();
    const asked = store.sendMessage({ project_id: project.id, author: A, body: asking("Rename fern-api's client?", "Keep the v1 routes?") }).message;
    const [q1, q2] = store.questionsOf(asked.id);
    const answered = () => {
      const t = { entry: { thread_id: asked.thread_id, added_at: asked.created_at, how: "started" }, thread: store.thread(asked.thread_id), row: null, owner: null, agent: null, agentHere: false, steps: null } as never;
      return coordinatorEventsSince(t, null, 0, Date.now()).filter((hit) => hit.event === "answered");
    };
    skipNow(store, asked.id, q1!);
    expect(answered()).toEqual([]);
    store.sendReply(asked.id, { idempotency_key: "k-1", questions: [{ key: q2!.key, revision: 0, answer: pick(q2!) }] });
    expect(answered().length).toBeGreaterThan(0);
  });
});
