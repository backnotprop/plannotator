/**
 * A Send never fails whole for one answer that names no question any more (the owner's coordinator chat,
 * 2026-12-17: a card's stale key, "No question q-… on message …", blocked every Send in the thread, words
 * included). The owner: "we need a way for the system to recover itself whenever that happens so that other
 * users don't get blocked." An answer to a question the message does not have, or to one a newer question
 * replaced, is left out and named in the result; the words and every other answer go. A Send of nothing but
 * such answers writes nothing and refuses nothing (`nothing_to_send`, the answers named). A Skip of a key the
 * message does not have is left out too.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import type { InboxAuthor, InboxQuestion } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_a", name: null };
const TWO = [
  "Two choices.",
  "",
  ":::question",
  "Ship the ledger export today?",
  "- [ ] Yes, today",
  "- [ ] Wait",
  ":::",
  "",
  ":::question",
  "Keep the old docs redirects?",
  "- [ ] Keep them",
  "- [ ] Drop them",
  ":::",
].join("\n");

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-stale-answer-"));
  roots.push(dir);
  const store = InboxStore.open(dir, { now: () => new Date("2026-12-17T03:00:00.000Z") });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const asked = store.sendMessage({ project_id: project.id, author: AGENT, body: TWO }).message;
  const [ship, docs] = store.questionsOf(asked.id) as [InboxQuestion, InboxQuestion];
  return { store, project, asked, ship, docs };
}

const pick = (q: Pick<InboxQuestion, "key" | "kind" | "prompt">, label: string): QuestionAnswer => ({ v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [label] });

describe("a Send with one answer that names no question", () => {
  test("a key the message never had: the words and the other answer go, the stale one is named", () => {
    const { store, asked, ship } = setup();
    const stale = { key: "q-b2feae36", kind: "single" as const, prompt: "Merge the question cards like this?" };
    const result = store.sendReply(asked.id, {
      idempotency_key: "k-1",
      words: "Go ahead.",
      questions: [
        { key: ship.key, revision: 0, answer: pick(ship, "Yes, today") },
        { key: stale.key, revision: 0, answer: pick(stale, "Yes, like this") },
      ],
    });
    expect(result.reply.body).toContain("Go ahead.");
    expect(result.questions.find((q) => q.key === ship.key)!.state).toBe("sent");
    expect(result.dropped).toEqual([{ message_id: asked.id, key: "q-b2feae36", reason: "not_found" }]);
  });

  test("a question a newer one replaced: its answer stays out, the rest goes", () => {
    const { store, project, asked, ship, docs } = setup();
    store.sendMessage({ project_id: project.id, author: AGENT, reply_to: asked.id, body: ":::question\nKeep the old docs redirects for a month?\n- [ ] Yes\n- [ ] No\n:::", supersedes: [`${asked.id}/${docs.key}`] });
    const result = store.sendReply(asked.id, {
      idempotency_key: "k-1",
      questions: [
        { key: ship.key, revision: 0, answer: pick(ship, "Wait") },
        { key: docs.key, revision: 0, answer: pick(docs, "Keep them") },
      ],
    });
    expect(result.questions.find((q) => q.key === ship.key)!.state).toBe("sent");
    expect(result.dropped).toEqual([{ message_id: asked.id, key: docs.key, reason: "superseded" }]);
  });

  test("nothing else to send: no reply is written and nothing is refused", () => {
    const { store, asked } = setup();
    const stale = { key: "q-b2feae36", kind: "single" as const, prompt: "Merge the question cards like this?" };
    let caught: unknown;
    try {
      store.sendReply(asked.id, { idempotency_key: "k-1", questions: [{ key: stale.key, revision: 0, answer: pick(stale, "Yes, like this") }] });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: "nothing_to_send", details: { dropped: [{ message_id: asked.id, key: "q-b2feae36", reason: "not_found" }] } });
    expect(store.threadMessages(asked.thread_id)).toHaveLength(1);
  });

  test("a Skip of a key the message does not have is left out; the other skip goes", () => {
    const { store, asked, ship } = setup();
    const result = store.sendReply(asked.id, { idempotency_key: "k-1", skip: [ship.key, "q-b2feae36"] });
    expect(result.reply.body.split("\n")[0]).toBe("Skipped 1 question.");
  });
});
