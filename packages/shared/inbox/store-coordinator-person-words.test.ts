/**
 * The coordinator watch's reads of its chat for the person's asks (store `personLastSentAt`, `coordinatorPersonWords`,
 * `messageWrittenAt`), on a real store in a temp dir. Failures to catch: a look whose cost grows with the Inbox (other
 * threads, every annotation) or with the chat's history before the check's window, the goal being 1,000 agents at once;
 * and a card's answers sent with an action item done, no words beside them, read as a new request.
 */
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor, InboxQuestion } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_coord", name: null };
const T0 = Date.parse("2026-12-15T09:00:00.000Z");
const MIN = 60_000;

/** A store with a coordinator's chat of `history` old messages (agent's and the person's), and `others` other threads. */
function world(history: number, others: number) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-person-words-"));
  roots.push(dir);
  const clock = { now: T0 - 3 * 60 * MIN };
  const store = InboxStore.open(dir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "desk", root: "/work/desk" });
  const chat = store.sendMessage({ project_id: project.id, author: AGENT, subject: "Release desk", body: "Ready." }).message;
  for (let i = 0; i < history; i++) {
    clock.now += 1000;
    if (i % 5 === 0) store.sendReply(chat.id, { idempotency_key: `old${i}`, words: `Old request ${i}.`, questions: [] });
    else store.sendMessage({ project_id: project.id, author: AGENT, reply_to: chat.id, body: `Working on it ${i}.` });
  }
  for (let i = 0; i < others; i++) {
    clock.now += 1000;
    const other = store.sendMessage({ project_id: project.id, author: { ...AGENT, session: `ses_o${i}` }, subject: `Worker ${i}`, body: "Started." }).message;
    store.sendReply(other.id, { idempotency_key: `other${i}`, words: "Carry on.", questions: [] });
  }
  clock.now = T0;
  const asked = store.sendReply(chat.id, { idempotency_key: "req", words: "Update the footer year.", questions: [] }).reply;
  clock.now = T0 + MIN;
  store.sendMessage({ project_id: project.id, author: AGENT, reply_to: chat.id, body: "On it." });
  return { store, chat, asked, clock };
}

/** What one look of the watch reads, with every read of a message and of the annotations counted. */
function look(w: ReturnType<typeof world>) {
  const inner = w.store as unknown as { messages: Map<string, unknown>; annotations: Map<string, unknown>; questions: Map<string, unknown> };
  const gets = spyOn(inner.messages, "get");
  const all = [spyOn(inner.messages, "values"), spyOn(inner.annotations, "values"), spyOn(inner.questions, "values")];
  const at = T0 + 6 * MIN;
  const wrote = w.store.personLastSentAt(w.chat.id);
  const words = w.store.coordinatorPersonWords(w.chat.id, T0 - MIN, at - 5 * MIN);
  const asked = w.store.messageWrittenAt(w.chat.id, w.asked.id);
  const out = { wrote, words, asked, gets: gets.mock.calls.length, scans: all.reduce((n, s) => n + s.mock.calls.length, 0) };
  gets.mockRestore();
  for (const s of all) s.mockRestore();
  return out;
}

describe("the watch's reads of a coordinator's chat for the person's asks", () => {
  test("cost the same in a small Inbox and in one with a long chat and many other threads, and never scan the Inbox", () => {
    const small = look(world(5, 1));
    const big = look(world(400, 300));
    for (const one of [small, big]) {
      expect(one.wrote).toBe(new Date(T0).toISOString());
      expect(one.words).toHaveLength(1);
      expect(one.asked).toBe(T0);
      expect(one.scans).toBe(0);
    }
    expect(big.gets).toBe(small.gets);
    expect(big.gets).toBeLessThanOrEqual(10);
  });

  test("each with the chat's agent's first words after it, and none while it has not written", () => {
    const { store, chat, asked, clock } = world(5, 1);
    clock.now = T0 + 9 * MIN;
    store.sendMessage({ project_id: chat.project_id, author: AGENT, reply_to: chat.id, body: "Done." });
    clock.now = T0 + 10 * MIN;
    const late = store.sendReply(chat.id, { idempotency_key: "late", words: "And the header?", questions: [] }).reply;
    expect(store.coordinatorPersonWaits(chat.id, T0 - MIN, T0 + 20 * MIN)).toEqual([
      { id: asked.id, at: T0, answered_at: T0 + MIN },
      { id: late.id, at: T0 + 10 * MIN, answered_at: null },
    ]);
  });

  test("a card's answers sent with an action item done and no words are not the person's words; words beside them are", () => {
    const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-person-words-"));
    roots.push(dir);
    const clock = { now: T0 };
    const store = InboxStore.open(dir, { now: () => new Date(clock.now) });
    const project = store.ensureProject({ name: "web", root: "/work/web" });
    const body = ["Release 4.2 is built.", "", ":::action", "Approve the production deploy on Vercel", ":::", "", ":::question", "Announce it in #releases?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");
    const send = (key: string, words: string) => {
      const asked = store.sendMessage({ project_id: project.id, author: AGENT, body }).message;
      const [action, question] = (["action", "single"] as const).map((kind) => store.questionsOf(asked.id).find((q) => (kind === "action") === (q.kind === "action"))!) as [InboxQuestion, InboxQuestion];
      store.markAction(asked.id, action.key, { outcome: "done", staged: true });
      store.savePicks(asked.id, [{ key: question.key, revision: question.revision, answer: { v: 1, key: question.key, kind: question.kind as "single", prompt: question.prompt, selected: ["Yes"] } }]);
      const picked = store.questionsOf(asked.id).find((q) => q.key === question.key)!;
      return store.sendReply(asked.id, { idempotency_key: key, words, questions: [{ key: question.key, revision: picked.revision }], actions: [{ key: action.key }] }).reply;
    };
    const bare = send("bare", "");
    expect(bare.body.startsWith("Answered 1 question, did 1 action item.\n\n")).toBe(true);
    clock.now += MIN;
    const both = send("both", "Also bump the footer year.");
    expect(store.coordinatorPersonWords(bare.thread_id, T0 - MIN, T0)).toEqual([]);
    expect(store.coordinatorPersonWords(both.thread_id, T0, T0 + 2 * MIN)).toEqual([both.id]);
  });
});
