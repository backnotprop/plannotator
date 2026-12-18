/**
 * Replaced questions in the Inbox store: an agent supersedes an earlier
 * question of its thread (send_message's `supersedes`, or a `Replaces:` line
 * in a newer block). The store keeps it append-only: the superseded
 * question's record gains `superseded_by`; its state is derived.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import { parseInboxQuestionBlocks } from "@plannotator/core/inbox-questions";
import type { InboxAuthor, InboxQuestion } from "@plannotator/core/inbox-types";
import { InboxError, parseInboxLine } from "./schema";
import { InboxStore } from "./store";
import { inboxSupersedeSkipLine } from "./supersede-skips";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function open(): { store: InboxStore; dir: string; project: ReturnType<InboxStore["ensureProject"]> } {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-supersede-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  return { store, dir, project: store.ensureProject({ name: "billing-svc", root: "/work/billing-svc" }) };
}

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };

const WORKER = [
  "I checked the 409 row. Two things before I go on.",
  "",
  ":::question",
  "Which way should the worker go on a Stripe 409?",
  "",
  "Stopped: the retry worker cannot ship without this.",
  "",
  "- [ ] Retry with the same idempotency key",
  "- [ ] Fail the job and send it to the dead-letter queue",
  ":::",
  "",
  ":::question",
  "Ship the retry behind a flag?",
  "",
  "- [ ] Yes",
  "- [ ] No",
  ":::",
].join("\n");

function queueBlock(replaces?: string): string {
  return [
    "You moved the 409 handling into the jobs queue, so this is the one the queue needs.",
    "",
    ":::question",
    ...(replaces ? [`Replaces: ${replaces}`] : []),
    "How many times should the jobs queue retry a Stripe 409?",
    "",
    "Stopped: the queue change cannot merge without this.",
    "",
    "- [ ] 3 times over 10 minutes",
    "- [ ] Once, then dead-letter",
    ":::",
  ].join("\n");
}

function answerFor(q: InboxQuestion, label: string): QuestionAnswer {
  return { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [label] };
}

function setup() {
  const { store, dir, project } = open();
  const first = store.sendMessage({ project_id: project.id, author: AGENT, body: WORKER }).message;
  const [q1, q2] = store.questionsOf(first.id) as [InboxQuestion, InboxQuestion];
  return { store, dir, project, first, q1, q2 };
}

function refusal(run: () => unknown): InboxError {
  try {
    run();
  } catch (error) {
    if (error instanceof InboxError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

function sectionOf(store: InboxStore, threadId: string): string | undefined {
  return store.listSections().find((s) => s.threads.some((t) => t.thread_id === threadId))?.id;
}

describe("superseding a question", () => {
  test("by key: the old question reads superseded by the new message's only question; the other stays open", () => {
    const { store, first, q1, q2 } = setup();
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}`] });
    const newKey = sent.message.questions![0]!.key;
    const [old1, old2] = store.questionsOf(first.id);
    expect(old1!.state).toBe("superseded");
    expect(old1!.superseded_by).toEqual({ message_id: sent.message.id, key: newKey });
    expect(old2!.state).toBe("open");
    expect(old2!.superseded_by).toBeNull();
    expect(sent.message.supersedes).toEqual([`${first.id}/${q1.key}`]);
    expect(store.supersededBy(sent.message.id)).toEqual([`${first.id}/${q1.key}`]);
    expect(q2.key).not.toBe(q1.key);
  });

  test("by message: every open question of it is superseded; with no question in the new message the key is null", () => {
    const { store, first } = setup();
    const sent = store.sendMessage({
      project_id: first.project_id,
      author: AGENT,
      body: "You settled this in our session: neither question applies any more.",
      reply_to: first.id,
      supersedes: [first.id],
    });
    for (const q of store.questionsOf(first.id)) {
      expect(q.state).toBe("superseded");
      expect(q.superseded_by).toEqual({ message_id: sent.message.id, key: null });
    }
  });

  test("a Replaces: line in the new block supersedes as the argument does, and is never the prompt or the card's context", () => {
    const { store, first, q1 } = setup();
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(`${first.id}/${q1.key}`), reply_to: first.id });
    const fresh = sent.message.questions![0]!;
    expect(fresh.prompt).toBe("How many times should the jobs queue retry a Stripe 409?");
    expect(fresh.context ?? "").not.toContain("Replaces");
    expect(fresh.stopped).toBe("the queue change cannot merge without this.");
    expect(store.questionsOf(first.id)[0]!.superseded_by).toEqual({ message_id: sent.message.id, key: fresh.key });
    // Without the argument the message records no `supersedes` of its own.
    expect(store.message(sent.message.id)!.supersedes).toBeUndefined();
  });

  test("a Replaces: line to a picked question: a plain id is refused and nothing is sent; the id at its revision replaces it", () => {
    const { store, first, q1 } = setup();
    store.savePicks(first.id, [{ key: q1.key, revision: 0, answer: answerFor(q1, "Retry with the same idempotency key") }]);
    const before = store.thread(first.thread_id)!.messages.length;
    const error = refusal(() => store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(`${first.id}/${q1.key}`), reply_to: first.id }));
    expect(error.message).toContain(`Replaces: ${first.id}/${q1.key}: the person has picked "Retry with the same idempotency key"`);
    expect(store.thread(first.thread_id)!.messages.length).toBe(before);
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(`${first.id}/${q1.key}@1`), reply_to: first.id });
    const fresh = sent.message.questions![0]!;
    // The id at its revision is read as the Replaces line, never as the new question's prompt.
    expect(fresh.prompt).toBe("How many times should the jobs queue retry a Stripe 409?");
    expect(store.questionsOf(first.id)[0]!.superseded_by).toEqual({ message_id: sent.message.id, key: fresh.key });
    expect(store.questionsOf(first.id)[0]!.answer?.selected).toEqual(["Retry with the same idempotency key"]);
  });

  test("with several new questions, the argument's ids read 'No longer applies' unless a block names them with Replaces:", () => {
    const { store, first, q1, q2 } = setup();
    const body = [queueBlock(`${first.id}/${q1.key}`), "", ":::question", "Keep the flag name?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body, reply_to: first.id, supersedes: [first.id] });
    const [old1, old2] = store.questionsOf(first.id);
    expect(old1!.superseded_by).toEqual({ message_id: sent.message.id, key: sent.message.questions![0]!.key });
    expect(old2!.superseded_by).toEqual({ message_id: sent.message.id, key: null });
    expect(q2.key).toBeDefined();
  });

  test("replay: the store read again from disk gives the same states, and old stores without the fields read as before", () => {
    const { store, dir, first, q1 } = setup();
    store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}`] });
    const reopened = InboxStore.open(dir);
    expect(reopened.thread(first.thread_id)).toEqual(store.thread(first.thread_id));
    expect(reopened.listSections()).toEqual(store.listSections());
    // Append-only: the supersede is one more question line, the first one untouched.
    const projects = join(dir, "inbox", "projects");
    const lines = readdirSync(projects).flatMap((key) =>
      readFileSync(join(projects, key, "questions.jsonl"), "utf8")
        .split("\n")
        .map((raw) => parseInboxLine(raw))
        .filter((line) => line !== null && line.id === `${first.id}/${q1.key}`),
    );
    expect(lines.length).toBe(2);
    expect((lines[0]!.record as { superseded_by?: unknown }).superseded_by).toBeUndefined();
    expect((lines[1]!.record as { superseded_by?: unknown }).superseded_by).toBeTruthy();
  });

  test("an idempotent retry answers the first message and writes nothing; another list under the same key is refused", () => {
    const { store, first, q1 } = setup();
    const input = { project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}`], idempotency_key: "k1" };
    const one = store.sendMessage(input);
    const cursor = store.cursor();
    const two = store.sendMessage(input);
    expect(two.replayed).toBe(true);
    expect(two.message.id).toBe(one.message.id);
    expect(store.cursor()).toBe(cursor);
    expect(() => store.sendMessage({ ...input, supersedes: [first.id] })).toThrow(expect.objectContaining({ code: "idempotency_key_reused" }));
  });
});

describe("refusals: one bad id refuses the whole send and lists the thread's open questions", () => {
  test("an unknown key, a malformed id and a question of another thread", () => {
    const { store, first, q1, q2, project } = setup();
    const other = store.sendMessage({ project_id: project.id, author: { ...AGENT, session: "ses_b" }, body: WORKER }).message;
    const cursor = store.cursor();
    for (const ids of [[`${first.id}/q-00000000`], ["the earlier one"], [`${other.id}/${q1.key}`], [`${first.id}/${q1.key}`, "msg_NOPE"]]) {
      const error = refusal(() => store.sendMessage({ project_id: project.id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: ids }));
      expect(error.code).toBe("invalid_supersedes");
      expect(error.message).toContain(`${first.id}/${q1.key}`);
      expect(error.message).toContain(`${first.id}/${q2.key}`);
      expect((error.details.open_questions as { id: string }[]).map((q) => q.id)).toEqual([`${first.id}/${q1.key}`, `${first.id}/${q2.key}`]);
    }
    // Nothing landed: no message, no question line.
    expect(store.cursor()).toBe(cursor);
    expect(store.thread(first.thread_id)!.messages.length).toBe(1);
  });

  test("a key alone names a question when exactly one open question of the thread has it, else it is refused with the open ids", () => {
    const { store, first, q1, q2 } = setup();
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(q1.key), reply_to: first.id });
    expect(store.questionsOf(first.id)[0]!.superseded_by).toEqual({ message_id: sent.message.id, key: sent.message.questions![0]!.key });
    const again = store.sendMessage({ project_id: first.project_id, author: AGENT, body: WORKER, reply_to: first.id }).message;
    const cursor = store.cursor();
    const error = refusal(() => store.sendMessage({ project_id: first.project_id, author: AGENT, body: "Not that one.", reply_to: first.id, supersedes: [q2.key] }));
    expect(error.code).toBe("invalid_supersedes");
    expect(error.message).toContain(`${first.id}/${q2.key}`);
    expect(error.message).toContain(`${again.id}/${q2.key}`);
    expect(store.cursor()).toBe(cursor);
  });
});

describe("a question no longer open is left as it is and the message is sent", () => {
  function answered() {
    const world = setup();
    const { store, first, q2 } = world;
    store.savePicks(first.id, [{ key: q2.key, revision: 0, answer: answerFor(q2, "Yes") }]);
    store.sendReply(first.id, { idempotency_key: "s1", questions: [{ key: q2.key, revision: 1 }] });
    return world;
  }

  test("supersedes naming an answered question: sent, the answer untouched, and the skip says the new question is open on its own", () => {
    const { store, first, q2 } = answered();
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q2.key}`] });
    const old = store.questionsOf(first.id)[1]!;
    expect(old.state).toBe("sent");
    expect(old.answer?.selected).toEqual(["Yes"]);
    expect(store.supersededBy(sent.message.id)).toEqual([]);
    expect(store.messageWire(sent.message.id)).not.toHaveProperty("supersede_skipped");
    expect(sent.message).not.toHaveProperty("supersede_skipped");
    expect(sent.skipped).toEqual([
      { ref: `${first.id}/${q2.key}`, id: `${first.id}/${q2.key}`, was: "answered", new_question: `${sent.message.id}/${sent.message.questions![0]!.key}` },
    ]);
  });

  test("a Replaces: line naming an answered question by its key alone does the same", () => {
    const { store, first, q2 } = answered();
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(q2.key), reply_to: first.id });
    expect(store.questionsOf(first.id)[1]!.state).toBe("sent");
    expect(sent.message.questions![0]!.state).toBe("open");
    expect(sent.skipped?.map((s) => [s.id, s.was, s.new_question])).toEqual([[`${first.id}/${q2.key}`, "answered", `${sent.message.id}/${sent.message.questions![0]!.key}`]]);
  });

  test("one open and one answered: the open one is replaced, the answered one skipped, and the new question is not alone", () => {
    const { store, first, q1, q2 } = answered();
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}`, `${first.id}/${q2.key}`] });
    const [old1, old2] = store.questionsOf(first.id);
    expect(old1!.superseded_by).toEqual({ message_id: sent.message.id, key: sent.message.questions![0]!.key });
    expect(old2!.state).toBe("sent");
    expect(sent.skipped).toEqual([{ ref: `${first.id}/${q2.key}`, id: `${first.id}/${q2.key}`, was: "answered", new_question: null }]);
  });

  test("in an archived thread: the message is sent, the thread comes back, the closed question is untouched and the skip says so", () => {
    const { store, first, q1 } = setup();
    store.resolveThread(first.id, true);
    const ref = `${first.id}/${q1.key}`;
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: "Picking this up again.", reply_to: first.id, supersedes: [ref, first.id] });
    expect(store.questionsOf(first.id)[0]!.state).toBe("closed");
    expect(store.questionsOf(first.id)[0]!.superseded_by).toBeNull();
    expect(store.listRow(first.thread_id)!.back_from_archive).toBe(true);
    expect(sent.skipped?.map(inboxSupersedeSkipLine)).toEqual([`${ref} was already closed, so it was left as it is.`, `${first.id} has no open question left, so it was left as it is.`]);
  });

  test("each state no longer open reads as it is: the person's skip, a Mark read, a withdrawal; a message with no question stays refused", () => {
    const skipped = setup();
    skipped.store.sendReply(skipped.first.id, { idempotency_key: "s1", skip: [skipped.q1.key] });
    const read = setup();
    read.store.markRead(read.first.thread_id, true);
    const dropped = setup();
    dropped.store.sendMessage({ project_id: dropped.first.project_id, author: AGENT, body: "Not that one.", reply_to: dropped.first.id, supersedes: [`${dropped.first.id}/${dropped.q1.key}`] });
    for (const [world, was] of [[skipped, "skipped"], [read, "closed"], [dropped, "dropped"]] as const) {
      const ref = `${world.first.id}/${world.q1.key}`;
      const sent = world.store.sendMessage({ project_id: world.first.project_id, author: AGENT, body: "Still on it.", reply_to: world.first.id, supersedes: [ref] });
      expect(sent.skipped?.map((s) => [s.id, s.was])).toEqual([[ref, was]]);
    }
    const plain = skipped.store.sendMessage({ project_id: skipped.first.project_id, author: AGENT, body: "CI is green.", reply_to: skipped.first.id }).message;
    const cursor = skipped.store.cursor();
    const error = refusal(() => skipped.store.sendMessage({ project_id: skipped.first.project_id, author: AGENT, body: "x", reply_to: skipped.first.id, supersedes: [plain.id] }));
    expect(error.message).toContain(`${plain.id}: that message has no question.`);
    expect(skipped.store.cursor()).toBe(cursor);
  });

  test("a key alone that only questions no longer open share skips each of them", () => {
    const { store, first, q2 } = setup();
    const again = store.sendMessage({ project_id: first.project_id, author: AGENT, body: WORKER, reply_to: first.id }).message;
    store.resolveThread(first.id, true);
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: "Back on this.", reply_to: first.id, supersedes: [q2.key] });
    expect(sent.skipped?.map((s) => [s.ref, s.id, s.was])).toEqual([
      [q2.key, `${first.id}/${q2.key}`, "closed"],
      [q2.key, `${again.id}/${q2.key}`, "closed"],
    ]);
  });

  test("a whole message whose first record is an action item still names the new question open on its own", () => {
    const { store, project } = open();
    const plan = { id: "att_01JAAAAAAAAAAAAAAAAAAAAAAA", path: "/work/billing/plan.md", named_path: null, name: "plan.md", kind: "markdown" as const, sent_sha256: "0".repeat(64), size: 1, sent_at: "", sent_mtime: "2026-11-09T00:00:00.000Z" };
    const asked = store.sendMessage({
      project_id: project.id,
      author: AGENT,
      body: ":::action\nApprove the deploy on Vercel\n:::",
      attachments: [plan],
      attachment_questions: [{ attachment_id: plan.id, questions: parseInboxQuestionBlocks(":::question\nShip it today?\n\n- [ ] Yes\n- [ ] No\n:::") }],
    }).message;
    expect(store.questionsOf(asked.id).map((q) => q.kind)).toEqual(["action", "single"]);
    store.resolveThread(asked.id, true);
    const sent = store.sendMessage({ project_id: project.id, author: AGENT, body: queueBlock(), reply_to: asked.id, supersedes: [asked.id] });
    expect(sent.skipped).toEqual([{ ref: asked.id, id: asked.id, was: "no_open_question", new_question: `${sent.message.id}/${sent.message.questions![0]!.key}` }]);
  });

  test("already replaced, and a whole message with nothing open, are skipped with their own words", () => {
    const { store, first, q1 } = answered();
    store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}`] });
    const sent = store.sendMessage({ project_id: first.project_id, author: AGENT, body: "Still on it.", reply_to: first.id, supersedes: [`${first.id}/${q1.key}`, first.id] });
    expect(sent.skipped?.map((s) => [s.id, s.was])).toEqual([
      [`${first.id}/${q1.key}`, "replaced"],
      [first.id, "no_open_question"],
    ]);
  });
});

describe("refusals that stay", () => {
  test("two blocks naming the same old question refuse the send", () => {
    const { store, first, q1 } = setup();
    const cursor = store.cursor();
    const ref = `${first.id}/${q1.key}`;
    const body = [queueBlock(ref), "", ":::question", `Replaces: ${ref}`, "Keep the flag name?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
    const error = refusal(() => store.sendMessage({ project_id: first.project_id, author: AGENT, body, reply_to: first.id }));
    expect(error.code).toBe("invalid_supersedes");
    expect(error.message).toContain(`${ref} is named by two questions`);
    expect(store.cursor()).toBe(cursor);
    expect(store.questionsOf(first.id)[0]!.state).toBe("open");
  });

  test("a message that would start a new thread can supersede nothing", () => {
    const { store, first, q1, project } = setup();
    const error = refusal(() =>
      store.sendMessage({ project_id: project.id, author: AGENT, body: queueBlock(), thread: "another thread", supersedes: [`${first.id}/${q1.key}`] }),
    );
    expect(error.code).toBe("invalid_supersedes");
    expect(error.message).toContain(`reply_to ${first.id}`);
  });
});

describe("picks and Send on a superseded question", () => {
  test("a pick saved before stays visible and is never sent; picking it is refused with question_superseded, a Send leaves it out", () => {
    const { store, first, q1, q2 } = setup();
    store.savePicks(first.id, [{ key: q1.key, revision: 0, answer: answerFor(q1, "Fail the job and send it to the dead-letter queue") }]);
    // Replaced on purpose: a picked question is replaced only by a ref naming the revision its pick is at.
    store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}@1`] });
    const old = store.questionsOf(first.id)[0]!;
    expect(old.state).toBe("superseded");
    expect(old.answer?.selected).toEqual(["Fail the job and send it to the dead-letter queue"]);
    const pick = () => store.savePicks(first.id, [{ key: q1.key, revision: old.revision, answer: answerFor(q1, "Retry with the same idempotency key") }]);
    expect(pick).toThrow(expect.objectContaining({ code: "question_superseded" }));
    const send = () => store.sendReply(first.id, { idempotency_key: "s1", questions: [{ key: q1.key, revision: old.revision }] });
    // The owner, 2026-12-17: a stale answer never blocks a Send. Alone, it leaves nothing to send, named.
    expect(send).toThrow(expect.objectContaining({ code: "nothing_to_send", details: { dropped: [{ message_id: first.id, key: q1.key, reason: "superseded" }] } }));
    // The other question still goes, and the reply never lists the superseded one, answered or unanswered.
    store.savePicks(first.id, [{ key: q2.key, revision: 0, answer: answerFor(q2, "Yes") }]);
    const reply = store.sendReply(first.id, { idempotency_key: "s2", questions: [{ key: q2.key, revision: 1 }] });
    expect(reply.reply.body).toContain("Ship the retry behind a flag?");
    expect(reply.reply.body).not.toContain("Which way should the worker go");
    expect(reply.reply.body).not.toContain("dead-letter");
    expect(store.questionsOf(first.id)[0]!.state).toBe("superseded");
  });
});

describe("the list and the subject", () => {
  test("replaced by a stopped question: the row stays in Stopped on you, counting the open questions only", () => {
    const { store, first, q1 } = setup();
    expect(sectionOf(store, first.thread_id)).toBe("stopped");
    store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}`] });
    const row = store.listRow(first.thread_id)!;
    expect(row.section).toBe("stopped");
    expect(row.questions.open).toBe(2);
  });

  test("withdrawn with nothing open: the row leaves Stopped on you for New since you looked, then Quiet once seen", () => {
    const { store, first } = setup();
    store.markSeen(first.thread_id);
    store.sendMessage({ project_id: first.project_id, author: AGENT, body: "Neither applies any more.", reply_to: first.id, supersedes: [first.id] });
    expect(store.listRow(first.thread_id)!.questions.open).toBe(0);
    expect(sectionOf(store, first.thread_id)).toBe("new");
    store.markSeen(first.thread_id);
    expect(sectionOf(store, first.thread_id)).toBe("quiet");
  });

  test("a pick on a superseded question is never 'Answered, not sent'", () => {
    const { store, first, q1, q2 } = setup();
    store.savePicks(first.id, [
      { key: q1.key, revision: 0, answer: answerFor(q1, "Retry with the same idempotency key") },
      { key: q2.key, revision: 0, answer: answerFor(q2, "No") },
    ]);
    store.markSeen(first.thread_id);
    expect(store.listRow(first.thread_id)!.answered_not_sent).toBe(true);
    // The agent withdraws both on purpose (each at the revision its pick is at): both picks are dropped, so nothing waits for Send.
    store.sendMessage({ project_id: first.project_id, author: AGENT, body: "Not that one.", reply_to: first.id, supersedes: [`${first.id}/${q1.key}@1`, `${first.id}/${q2.key}@1`] });
    const row = store.listRow(first.thread_id)!;
    expect(row.answered_not_sent).toBe(false);
    expect(row.questions.picked).toBe(0);
  });

  test("a subject derived from a question follows its replacement; a withdrawal and an agent's subject keep theirs", () => {
    const { store, first, q1 } = setup();
    expect(store.thread(first.thread_id)!.subject).toBe("Which way should the worker go on a Stripe 409?");
    store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}`] });
    expect(store.thread(first.thread_id)!.subject).toBe("How many times should the jobs queue retry a Stripe 409?");
    expect(store.listRow(first.thread_id)!.subject).toBe("How many times should the jobs queue retry a Stripe 409?");

    const withdrawn = setup();
    withdrawn.store.sendMessage({ project_id: withdrawn.first.project_id, author: AGENT, body: "No longer.", reply_to: withdrawn.first.id, supersedes: [withdrawn.first.id] });
    expect(withdrawn.store.thread(withdrawn.first.thread_id)!.subject).toBe("Which way should the worker go on a Stripe 409?");

    const given = open();
    const project = given.store.ensureProject({ name: "x", root: "/work/x" });
    const root = given.store.sendMessage({ project_id: project.id, author: AGENT, body: WORKER, subject: "Stripe 409s" }).message;
    const key = given.store.questionsOf(root.id)[0]!.key;
    given.store.sendMessage({ project_id: project.id, author: AGENT, body: queueBlock(), reply_to: root.id, supersedes: [`${root.id}/${key}`] });
    expect(given.store.thread(root.thread_id)!.subject).toBe("Stripe 409s");
  });

  test("the subject follows a chain of replacements", () => {
    const { store, first, q1 } = setup();
    const second = store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}`] }).message;
    const secondKey = second.questions![0]!.key;
    store.sendMessage({
      project_id: first.project_id,
      author: AGENT,
      body: [":::question", `Replaces: ${second.id}/${secondKey}`, "Retry a 409 at all?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n"),
      reply_to: second.id,
    });
    expect(store.thread(first.thread_id)!.subject).toBe("Retry a 409 at all?");
  });
});

describe("the window's thread (windowThread)", () => {
  test("each message carries the seq of its first line, a reply its sent annotations; thread() is unchanged", () => {
    const { store, first } = setup();
    store.markSeen(first.thread_id);
    const reply = store.sendReply(first.id, { idempotency_key: "k1", words: "Not yet." }).reply;
    const later = store.sendMessage({ project_id: first.project_id, author: AGENT, body: "CI is green.", reply_to: first.id }).message;
    const thread = store.windowThread(first.thread_id)!;
    expect(thread.messages.map((m) => m.seq)).toEqual([store.messageCursor(first.id)!, store.messageCursor(reply.id)!, store.messageCursor(later.id)!]);
    // The look rewrote the root's line (up to the root itself); its seq stays the first line's.
    expect(thread.messages[0]!.person_seen_seq).toBe(thread.messages[0]!.seq);
    expect(thread.messages.map((m) => m.sent_annotations)).toEqual([undefined, 0, undefined]);
    for (const message of store.thread(first.thread_id)!.messages) {
      expect("seq" in message).toBe(false);
      expect("sent_annotations" in message).toBe(false);
    }
  });
});

describe("`<key>@<revision>`: replaced only while the person has not touched it (ops' trial, 2026-12-16)", () => {
  // The picture hint names a question this way: an agent that checked too early must not throw away a pick made since.
  const resend = (world: ReturnType<typeof setup>, ref: string) =>
    world.store.sendMessage({ project_id: world.first.project_id, author: AGENT, body: queueBlock(), reply_to: world.first.id, supersedes: [ref] });

  test("still as sent: replaced, as a plain ref would be", () => {
    const world = setup();
    const sent = resend(world, `${world.first.id}/${world.q1.key}@0`);
    expect(world.store.supersededBy(sent.message.id)).toEqual([`${world.first.id}/${world.q1.key}`]);
    expect(world.store.questionsOf(world.first.id)[0]!.state).toBe("superseded");
  });

  test("picked since: refused, nothing sent, the pick kept, and the refusal says to reply instead", () => {
    const world = setup();
    const { store, first, q1 } = world;
    store.savePicks(first.id, [{ key: q1.key, revision: 0, answer: answerFor(q1, "Retry with the same idempotency key") }]);
    const cursor = store.cursor();
    const error = refusal(() => resend(world, `${first.id}/${q1.key}@0`));
    expect(error.code).toBe("invalid_supersedes");
    expect(error.message).toContain("the person has picked an answer to it since you asked");
    expect(error.message).toContain(`reply_to ${first.id}, without supersedes`);
    expect(store.cursor()).toBe(cursor);
    expect(store.thread(first.thread_id)!.messages.length).toBe(1);
    const kept = store.questionsOf(first.id)[0]!;
    expect(kept.state).toBe("picked");
    expect(kept.answer?.selected).toEqual(["Retry with the same idempotency key"]);
    // The same send as a reply goes through and leaves the pick alone.
    store.sendMessage({ project_id: first.project_id, author: AGENT, body: "The pictures: ![Red pill](/shots/red.png)", reply_to: first.id });
    expect(store.questionsOf(first.id)[0]!.state).toBe("picked");
  });

  test("answered since: refused too, never a second open copy beside the answer", () => {
    const world = setup();
    const { store, first, q2 } = world;
    store.savePicks(first.id, [{ key: q2.key, revision: 0, answer: answerFor(q2, "Yes") }]);
    store.sendReply(first.id, { idempotency_key: "s1", questions: [{ key: q2.key, revision: 1 }] });
    const error = refusal(() => resend(world, `${first.id}/${q2.key}@0`));
    expect(error.message).toContain("the person has answered it since you asked");
    expect(store.thread(first.thread_id)!.messages.filter((m) => m.author.kind === "agent").length).toBe(1);
  });

  test("a plain ref never drops a pick: refused, the pick stays, and the refusal gives the ref that replaces it on purpose (the coordinator, 2026-12-16)", () => {
    const world = setup();
    const { store, first, q1 } = world;
    store.savePicks(first.id, [{ key: q1.key, revision: 0, answer: answerFor(q1, "Retry with the same idempotency key") }]);
    const before = store.thread(first.thread_id)!.messages.length;
    const error = refusal(() => resend(world, `${first.id}/${q1.key}`));
    expect(error.message).toContain(`the person has picked "Retry with the same idempotency key" on ${first.id}/${q1.key} and it may still be sent, so it was not replaced`);
    expect(error.message).toContain(`reply_to ${first.id}, without supersedes`);
    expect(error.message).toContain(`supersedes ["${first.id}/${q1.key}@1"]`);
    expect(store.thread(first.thread_id)!.messages.length).toBe(before);
    expect(store.questionsOf(first.id)[0]!.state).toBe("picked");
    // The whole message named without a key is refused the same way: it holds the pick.
    expect(refusal(() => resend(world, first.id)).message).toContain("may still be sent");
    // The ref the refusal gave replaces it, and the Replaced card keeps the pick.
    resend(world, `${first.id}/${q1.key}@1`);
    const replaced = store.questionsOf(first.id)[0]!;
    expect(replaced.state).toBe("superseded");
    expect(replaced.answer?.selected).toEqual(["Retry with the same idempotency key"]);
  });

  test("a plain ref to a question nobody touched replaces it as before", () => {
    const world = setup();
    resend(world, `${world.first.id}/${world.q1.key}`);
    expect(world.store.questionsOf(world.first.id)[0]!.state).toBe("superseded");
  });

  test("a pick that lands between the agent's read and its resend: the plain resend is refused, the pick stays", () => {
    const world = setup();
    const { store, first, q1 } = world;
    expect(store.questionsOf(first.id)[0]!.state).toBe("open"); // what the agent read
    store.savePicks(first.id, [{ key: q1.key, revision: 0, answer: answerFor(q1, "Fail the job and send it to the dead-letter queue") }]);
    expect(refusal(() => resend(world, `${first.id}/${q1.key}`)).message).toContain("may still be sent");
    expect(store.questionsOf(first.id)[0]!.answer?.selected).toEqual(["Fail the job and send it to the dead-letter queue"]);
  });

  test("only on one question: a message-wide ref takes no revision", () => {
    const world = setup();
    expect(refusal(() => resend(world, `${world.first.id}@0`)).message).toContain("is not an id");
  });
});

describe("`@<revision>`: the refusal claims only what the record shows", () => {
  test("a pick taken back leaves it open at a newer revision: refused, as changed, never as picked", () => {
    const world = setup();
    const { store, first, q1 } = world;
    store.savePicks(first.id, [{ key: q1.key, revision: 0, answer: answerFor(q1, "Retry with the same idempotency key") }]);
    store.savePicks(first.id, [{ key: q1.key, revision: 1, answer: null }]);
    expect(store.questionsOf(first.id)[0]!.state).toBe("open");
    const error = refusal(() =>
      store.sendMessage({ project_id: first.project_id, author: AGENT, body: queueBlock(), reply_to: first.id, supersedes: [`${first.id}/${q1.key}@0`] }),
    );
    expect(error.message).toContain(": it has changed since you asked");
    expect(error.message).not.toContain("picked");
  });
});
