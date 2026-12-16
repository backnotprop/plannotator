/**
 * Last sent: the person's latest send per thread on a real store in a temp dir (`InboxStore.personLastSent`,
 * core inbox-last-sent.ts). Failures to catch: an agent's message, a 👍 (and the note that carries it) or a Re-ask's
 * absence moving the send; answers with no words read as nothing; a reply that only carries comments read as nothing
 * (then the window showed the agent's later words) or as the Inbox's feedback words; the newer of two sends not winning; a taken-back
 * message still read; the Inbox's `:::run` / `:::secret` note read as a send; a list read with nothing changed walking
 * the messages again, or a new send not read; and `last_sent` leaking onto `store.listRow` / `store.listRows`, which agents read through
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

  test("a reply that only comments on the agent's message, with a question left open, reads as the comment, also after the agent answers it", () => {
    const { store, clock, ask } = setup();
    const asked = ask("A correction to the history table.\n\n:::question\nShip it now?\n\n- [ ] Yes\n- [ ] No\n:::");
    store.saveMessageAnnotation(asked.id, { id: "ann-1", blockId: "block-0", startOffset: 2, endOffset: 12, type: "COMMENT", text: "Newest first, please.", originalText: "correction", createdA: 1 });
    clock.now = START + MIN;
    const feedback = '# Feedback on your messages\n\nThe following feedback is on the text of your messages in this thread.\n\n## Feedback on your message\n\n### 1. Feedback on: "correction"\n> Newest first, please.\n\n---';
    store.sendReply(asked.id, { idempotency_key: "c1", feedback, annotation_ids: ["ann-1"] });
    expect(store.personLastSent(asked.thread_id)).toEqual({ at: at(START + MIN), text: "Newest first, please." });
    clock.now = START + 5 * MIN;
    store.sendMessage({ project_id: asked.project_id, author: AGENT, reply_to: asked.id, body: "Agreed, and it is going: newest first." });
    expect(store.personLastSent(asked.thread_id)).toEqual({ at: at(START + MIN), text: "Newest first, please." });
  });

  test("a comments-only reply's row line is its comment, read from one index per list build; a newer one updates it", () => {
    const { store, clock, ask } = setup();
    const threads = [ask("A correction to the history table."), ask("The totals are rounded per line.")];
    const feedback = "# Feedback on your messages\n\nThe following feedback is on the text of your messages in this thread, one section per message.\n\n---";
    const commentOnly = (t: { id: string }, id: string, text: string) => {
      store.saveMessageAnnotation(t.id, { id, blockId: "block-0", startOffset: 2, endOffset: 12, type: "COMMENT", text, originalText: "correction", createdA: 1 });
      clock.now += MIN;
      store.sendReply(t.id, { idempotency_key: id, feedback, annotation_ids: [id] });
    };
    commentOnly(threads[0]!, "ann-0", "Newest first, please.");
    commentOnly(threads[1]!, "ann-1", "Round the total.");
    const preview = (id: string) => store.listRows().find((row) => row.thread_id === id)?.latest_preview;
    // One pass over the records for the whole list, not one per comments-only row.
    const annotations = (store as unknown as { annotations: Map<string, unknown> }).annotations;
    const values = annotations.values.bind(annotations);
    let passes = 0;
    annotations.values = () => (passes++, values());
    try {
      store.listRows();
      expect(passes).toBe(1);
    } finally {
      annotations.values = values;
    }
    expect(preview(threads[0]!.thread_id)).toBe("You: Newest first, please.");
    expect(preview(threads[1]!.thread_id)).toBe("You: Round the total.");
    // A comment sent later in the same thread: the next list read has it (the index is built per read, never kept).
    commentOnly(threads[0]!, "ann-2", "Drop the fax column.");
    expect(preview(threads[0]!.thread_id)).toBe("You: Drop the fax column.");
    expect(preview(threads[1]!.thread_id)).toBe("You: Round the total.");
  });

  test("a New message the person started is a send", () => {
    const { store, clock, project } = setup();
    clock.now = START + 3 * MIN;
    const started = store.sendMessage({ project_id: project.id, author: { kind: "person" }, subject: "Receipts", body: "Ask the four vendors for their November receipts.", to: { host: "codex", session: "ses_a" } }).message;
    expect(store.personLastSent(started.thread_id)).toEqual({ at: at(START + 3 * MIN), text: "Ask the four vendors for their November receipts." });
  });

  test("a reply the person took back is not their last send: the one before it is, or none", () => {
    const { store, clock, ask } = setup();
    const asked = ask("The month-end close is drafted.");
    clock.now = START + MIN;
    const first = store.sendReply(asked.id, { idempotency_key: "r1", words: "Match the bank lines first." }).reply!;
    clock.now = START + 2 * MIN;
    const second = store.sendReply(asked.id, { idempotency_key: "r2", words: "Actually, cards first." }).reply!;
    expect(store.personLastSent(asked.thread_id)?.text).toBe("Actually, cards first.");
    store.takeBack(second.id);
    expect(store.personLastSent(asked.thread_id)).toEqual({ at: at(START + MIN), text: "Match the bank lines first." });
    store.takeBack(first.id);
    expect(store.personLastSent(asked.thread_id)).toBeNull();
  });

  test("the Inbox's note of a :::run's result or a saved :::secret is not a send", () => {
    const { store, clock, ask } = setup();
    const asked = ask("Run the migration check.");
    clock.now = START + MIN;
    store.sendReply(asked.id, { idempotency_key: "r1", words: "Running it now." });
    clock.now = START + 10 * MIN;
    const note = store.appendPersonNote(asked.id, 'Command you asked the person to run: "Check", in ~/ledger.\nIt exited with code 0.');
    expect(note.run_note).toBe(true);
    expect(store.personLastSent(asked.thread_id)).toEqual({ at: at(START + MIN), text: "Running it now." });
  });

  test("a list read with nothing changed reads no message again; a new send in the thread is read at once", () => {
    const { store, clock, ask } = setup();
    const threads = [ask("One."), ask("Two."), ask("Three.")];
    clock.now = START + MIN;
    for (const [i, t] of threads.entries()) store.sendReply(t.id, { idempotency_key: `r${i}`, words: `Reply ${i}.` });
    for (const t of threads) store.personLastSent(t.thread_id);
    // Count the store's message reads from here on.
    const messages = (store as unknown as { messages: Map<string, unknown> }).messages;
    const get = messages.get.bind(messages);
    let reads = 0;
    messages.get = (id: string) => (reads++, get(id));
    try {
      expect(threads.map((t) => store.personLastSent(t.thread_id)?.text)).toEqual(["Reply 0.", "Reply 1.", "Reply 2."]);
      expect(reads).toBe(0);
      clock.now = START + 2 * MIN;
      store.sendReply(threads[1]!.id, { idempotency_key: "again", words: "Second thoughts." });
      reads = 0;
      expect(threads.map((t) => store.personLastSent(t.thread_id)?.text)).toEqual(["Reply 0.", "Second thoughts.", "Reply 2."]);
      // Only the changed thread was read again.
      expect(reads).toBeGreaterThan(0);
      reads = 0;
      store.personLastSent(threads[0]!.thread_id);
      store.personLastSent(threads[2]!.thread_id);
      expect(reads).toBe(0);
    } finally {
      messages.get = get;
    }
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
