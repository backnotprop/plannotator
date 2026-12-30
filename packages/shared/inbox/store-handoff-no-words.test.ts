/**
 * "Hand off" from the reply's "to" list (packages/inbox/thread/handOffPick.ts): the Send hands the whole thread to an
 * agent that never wrote there, with no words typed. Before, the store refused a reply with no words, answers or files
 * ("words: write a reply…"), so the hand-off never went. What it guards, on a real store in a temp dir:
 * - the hand-off with no words is written, held for the Undo window, then goes to the new agent, and the old one gets
 *   its one stop notice;
 * - a reply still waiting for the old agent (sent before, not yet delivered) is not lost;
 * - the old agent's open question stays open, and its later answer goes to the new agent;
 * - Undo takes it all back: the next reply goes to the old agent again.
 * - a plain reply with no words is still refused.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import { inboxSentFromLine, type InboxAuthor, type InboxSentFrom } from "@plannotator/core/inbox-types";
import { INBOX_HANDOFF_INSTRUCTION, INBOX_HANDOFF_NO_NOTE_INSTRUCTION, inboxWakeText } from "./connection";
import { InboxStore } from "./store";
import { inboxBodyForAgent } from "./uploads";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const OLD: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_harbor", name: null };
const NEW = { host: "claude-code", session: "ses_fern" };
const HANDOFF = { to: NEW, label: "Claude Code (fern-api)", from: { host: OLD.host, session: OLD.session, wakes: true, label: "Claude Code (harbor)" } };

/** The old agent asked a question in harbor; the fern-api session never wrote there. */
function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-handoff-no-words-"));
  roots.push(dir);
  let tick = Date.parse("2026-12-15T09:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((tick += 1000)) });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const body = ["Triage for today: 3 new issues.", "", ":::question", "Take the gateway work this week?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
  const asked = store.sendMessage({ project_id: project.id, author: OLD, body, wakes: true }).message;
  return { store, asked, question: store.questionsOf(asked.id)[0]! };
}
const pending = (store: InboxStore, session: string) => store.pendingReplies(session, { tags: true }).map((m) => m.id);

describe("a hand-off with no words", () => {
  test("is written, held for Undo, then goes to the new agent; the old one gets only its stop notice", () => {
    const { store, asked } = world();
    const reply = store.sendReply(asked.id, { idempotency_key: "h1", words: "", handoff: HANDOFF }).reply;
    expect(reply.handoff?.from?.session).toBe(OLD.session);
    expect(reply.to?.session).toBe(NEW.session);
    expect(pending(store, NEW.session)).not.toContain(reply.id);
    store.settleHandoffs(0);
    expect(pending(store, NEW.session)).toEqual([reply.id]);
    const notice = store.pendingReplies(OLD.session, { tags: true }).filter((m) => m.id === reply.id);
    expect(notice).toHaveLength(1);
    expect(store.isOwner(notice[0]!, OLD.session)).toBe(false);
  });

  test("a reply still waiting for the old agent stays waiting for it", () => {
    const { store, asked } = world();
    const waiting = store.sendReply(asked.id, { idempotency_key: "r1", words: "Start with #412." }).reply;
    store.sendReply(asked.id, { idempotency_key: "h1", words: "", handoff: HANDOFF });
    store.settleHandoffs(0);
    expect(pending(store, OLD.session)).toContain(waiting.id);
  });

  test("the old agent's open question stays open, and its answer goes to the new agent", () => {
    const { store, asked, question } = world();
    store.sendReply(asked.id, { idempotency_key: "h1", words: "", handoff: HANDOFF });
    store.settleHandoffs(0);
    expect(store.questionsOf(asked.id)[0]!.answer ?? null).toBeNull();
    const answer: QuestionAnswer = { v: 1, key: question.key, kind: question.kind, prompt: question.prompt, selected: ["Yes"] };
    const reply = store.sendReply(asked.id, { idempotency_key: "a1", questions: [{ key: question.key, revision: 0, answer }] }).reply;
    expect(pending(store, NEW.session)).toContain(reply.id);
    expect(pending(store, OLD.session)).not.toContain(reply.id);
  });

  test("Undo takes it back: the next reply goes to the old agent", () => {
    const { store, asked } = world();
    const handed = store.sendReply(asked.id, { idempotency_key: "h1", words: "", handoff: HANDOFF }).reply;
    store.undoHandoff(handed.id);
    store.settleHandoffs(0);
    expect(pending(store, NEW.session)).toEqual([]);
    const next = store.sendReply(asked.id, { idempotency_key: "r2", words: "Back to you." }).reply;
    expect(pending(store, OLD.session)).toContain(next.id);
    expect(pending(store, NEW.session)).not.toContain(next.id);
  });

  test("a plain reply with no words is still refused", () => {
    const { store, asked } = world();
    expect(() => store.sendReply(asked.id, { idempotency_key: "p1", words: "" })).toThrow(/write a reply/);
  });
});

/**
 * Sent from this computer, from a linked computer, or from a phone over Tailscale: the line saying where is the Inbox's,
 * added to what the agent reads, never words of the person's. Whether they wrote anything is read from what they sent,
 * so the wake still says "no note" (the line follows it), and Undo still takes the whole reply back.
 */
describe("a hand-off with no words, wherever it was sent from", () => {
  const senders: [string, InboxSentFrom | undefined][] = [
    ["this computer", undefined],
    ["a linked computer", { kind: "machine", name: "Studio" }],
    ["a phone over Tailscale", { kind: "tailnet" }],
  ];
  /** The wake as the server builds it (inbox.ts `replyCommandOf`): the agent's body, `no_note` from what they sent. */
  const wakeOf = (store: InboxStore, id: string) => {
    const reply = store.message(id)!;
    const body = inboxBodyForAgent(reply);
    return { text: inboxWakeText({ type: "reply", id, thread_id: reply.thread_id, reply_to: reply.reply_to, subject: "harbor", url: "http://x", body, handoff: { from: "Claude Code", ...(store.carriesTheirWords(reply) ? {} : { no_note: true as const }) } }), line: inboxSentFromLine(reply) };
  };

  for (const [where, sent_from] of senders) {
    test(`from ${where}: the wake says there is no note, and where it was sent from follows`, () => {
      const { store, asked } = world();
      const reply = store.sendReply(asked.id, { idempotency_key: "h1", words: "", handoff: HANDOFF, ...(sent_from ? { sent_from } : {}) }).reply;
      const { text, line } = wakeOf(store, reply.id);
      expect(text.split("\n")[1]).toBe(INBOX_HANDOFF_NO_NOTE_INSTRUCTION);
      if (sent_from) expect(text.indexOf(line)).toBeGreaterThan(text.indexOf(INBOX_HANDOFF_NO_NOTE_INSTRUCTION));
      else expect(line).toBe("");
      store.undoHandoff(reply.id);
      expect(store.message(reply.id)!.taken_back_at).toBeTruthy();
    });

    test(`from ${where}, with words: their reply follows, and Undo keeps it`, () => {
      const { store, asked } = world();
      const reply = store.sendReply(asked.id, { idempotency_key: "h1", words: "Yours now.", handoff: HANDOFF, ...(sent_from ? { sent_from } : {}) }).reply;
      expect(wakeOf(store, reply.id).text.split("\n")[1]).toBe(INBOX_HANDOFF_INSTRUCTION);
      store.undoHandoff(reply.id);
      expect(store.message(reply.id)!.taken_back_at).toBeFalsy();
    });
  }
});

/**
 * Undo of a hand-off with words to an agent on a linked computer: the reply goes as an Ask, and the agent it was handed
 * to is tagged in it. Before, that tag lost its computer, so the thread's computer never sent its wake there (the far
 * wake goes to the sessions `farSessions` names) and the person's words never reached that agent.
 */
describe("Undo of a hand-off with words, to an agent on a linked computer", () => {
  const LAPTOP = "ibx_01JZ8Q9X7K2M3N4P5R6S7T8V9W";
  for (const [agent, host] of [["Pi", "pi"], ["Claude Code", "claude-code"], ["Codex", "codex"]] as const) {
    test(`${agent}: the Ask still reaches it there`, () => {
      const { store, asked } = world();
      const far = { host, session: "ses_far_agent", machine: LAPTOP };
      const reply = store.sendReply(asked.id, { idempotency_key: "h1", words: "Look at the retry budget first.", handoff: { ...HANDOFF, to: far, label: agent } }).reply;
      store.undoHandoff(reply.id);
      store.settleHandoffs(0);
      expect(store.farSessions(asked.thread_id).get(far.session)).toEqual({ machine: LAPTOP, host });
      expect(pending(store, far.session)).toContain(reply.id);
      expect(store.message(reply.id)!.body).toContain("Look at the retry budget first.");
    });
  }
});

/**
 * Picked answers sent with a hand-off away from the agent that asked: the answers are recorded (its card shows them
 * answered) and go with the thread to the agent that has it now; the one that asked gets only its stop notice.
 */
describe("a hand-off carrying answers to the handed-away agent's question", () => {
  test("the answers go to the new owner with the thread; the old one is only told it was handed away", () => {
    const { store, asked, question } = world();
    const answer: QuestionAnswer = { v: 1, key: question.key, kind: question.kind, prompt: question.prompt, selected: ["Yes"] };
    const reply = store.sendReply(asked.id, { idempotency_key: "h1", words: "", handoff: HANDOFF, questions: [{ key: question.key, revision: 0, answer }] }).reply;
    store.settleHandoffs(0);
    expect(store.questionsOf(asked.id)[0]!.answer?.selected).toEqual(["Yes"]);
    expect(pending(store, NEW.session)).toContain(reply.id);
    expect(inboxBodyForAgent(store.message(reply.id)!)).toContain("Yes");
    const notice = store.pendingReplies(OLD.session, { tags: true }).filter((m) => m.id === reply.id);
    expect(notice.every((m) => !store.isOwner(m, OLD.session))).toBe(true);
    // With answers, the wake is the hand-off with the person's reply (not "no note").
    expect(store.carriesTheirWords(store.message(reply.id)!)).toBe(true);
  });
});
