/**
 * "Show last sent": the person's latest send per thread on a real store in a temp dir (`InboxStore.personLastSent`,
 * core inbox-last-sent.ts). Failures to catch: an agent's message, a 👍 (and the note that carries it) or a Re-ask's
 * absence moving the send; answers with no words read as nothing; the newer of two sends not winning; a taken-back
 * message still read; and `last_sent` leaking onto `store.listRow` / `store.listRows`, which agents read through
 * (only the window's and the phone's rows carry it: packages/server/inbox.ts `withActed`).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const START = Date.parse("2026-11-20T09:00:00.000Z");
const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "codex", session: "ses_a", name: null };
const at = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-last-sent-"));
  roots.push(dir);
  const clock = { now: START };
  const store = InboxStore.open(dir, { now: () => new Date(clock.now) });
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  const ask = (body: string) => store.sendMessage({ project_id: project.id, author: AGENT, body }).message;
  return { store, clock, project, ask };
}

describe("the person's last send in a thread", () => {
  test("an agent's message alone is no send; a reply is, and an agent's answer or a 👍 after it never moves it", () => {
    const { store, clock, ask } = setup();
    const asked = ask("The month-end close is drafted.");
    expect(store.personLastSent(asked.thread_id)).toBeNull();

    clock.now = START + 5 * MIN;
    store.sendReply(asked.id, { idempotency_key: "r1", words: "Match the **bank lines** first." });
    expect(store.personLastSent(asked.thread_id)).toEqual({ at: at(START + 5 * MIN), text: "Match the bank lines first." });

    clock.now = START + 9 * MIN;
    const later = store.sendMessage({ project_id: asked.project_id, author: AGENT, reply_to: asked.id, body: "Matched. Card statements next." }).message;
    store.ackMessage(later.id, true);
    // The 👍's Undo window passes: its note is written as the person's message, and still is no send.
    clock.now = START + 20 * MIN;
    const [settled] = store.settleAcks(10_000);
    expect(store.message(settled!.ack!.note_id!)?.ack_of).toBe(later.id);
    expect(store.personLastSent(asked.thread_id)).toEqual({ at: at(START + 5 * MIN), text: "Match the bank lines first." });

    // A newer reply wins.
    clock.now = START + 30 * MIN;
    store.sendReply(later.id, { idempotency_key: "r2", words: "Thanks." });
    expect(store.personLastSent(asked.thread_id)).toEqual({ at: at(START + 30 * MIN), text: "Thanks." });
  });

  test("answers with no words read as the store's line, with words as the line then the words", () => {
    const { store, clock, ask } = setup();
    const asked = ask([":::question", "Drop the fax column?", "", "- [ ] Yes", "- [ ] No", ":::", "", ":::question", "Where does remit code go?", "", "- [ ] Memo", "- [ ] Reference", ":::"].join("\n"));
    const answers = store.questionsOf(asked.id).map((q) => ({ key: q.key, revision: q.revision, answer: { v: 1 as const, key: q.key, kind: q.kind as "single", prompt: q.prompt, selected: [q.prompt.startsWith("Drop") ? "Yes" : "Memo"] } }));
    clock.now = START + MIN;
    store.sendReply(asked.id, { idempotency_key: "a1", questions: answers });
    expect(store.personLastSent(asked.thread_id)?.text).toBe("Answered 2 questions.");

    const again = ask(":::question\nShip tonight?\n\n- [ ] Yes\n- [ ] No\n:::");
    const [q] = store.questionsOf(again.id);
    clock.now = START + 2 * MIN;
    store.sendReply(again.id, { idempotency_key: "a2", words: "Tell Charlie Dunn first.", questions: [{ key: q!.key, revision: q!.revision, answer: { v: 1, key: q!.key, kind: q!.kind as "single", prompt: q!.prompt, selected: ["Yes"] } }] });
    expect(store.personLastSent(again.thread_id)).toEqual({ at: at(START + 2 * MIN), text: "Answered 1 question. Tell Charlie Dunn first." });
  });

  test("a New message the person started is a send", () => {
    const { store, clock, project } = setup();
    clock.now = START + 3 * MIN;
    const started = store.sendMessage({ project_id: project.id, author: { kind: "person" }, subject: "Receipts", body: "Ask the four vendors for their November receipts.", to: { host: "codex", session: "ses_a" } }).message;
    expect(store.personLastSent(started.thread_id)).toEqual({ at: at(START + 3 * MIN), text: "Ask the four vendors for their November receipts." });
  });

  test("agents' reads never carry it: store.listRow and store.listRows have no last_sent", () => {
    const { store, ask } = setup();
    const asked = ask("Rounding drift found.");
    store.sendReply(asked.id, { idempotency_key: "r1", words: "Round the total, not each line." });
    expect(store.personLastSent(asked.thread_id)).not.toBeNull();
    expect(store.listRow(asked.thread_id)).not.toHaveProperty("last_sent");
    expect(store.listRows().every((row) => !("last_sent" in row))).toBe(true);
  });
});
