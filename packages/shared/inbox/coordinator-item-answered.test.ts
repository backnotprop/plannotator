/**
 * A coordinator's `answered` items (coordinator-item-read.ts) say what was decided, not only that something was: the
 * person's pick, words and note, a skip, an answer in their reply's words, the coordinator's own answer with its why, and
 * a take-back. What regresses if one fails: a coordinator that has to open each thread to learn how the person decides
 * (the person, 2026-12-16: "every decision needs to be logged so that the coordinator has access to it"), its own
 * answers missing from that record, a take-back it is never told of, or an answer given again after one that is lost.
 */
import { describe, expect, test } from "bun:test";
import type { InboxThread } from "@plannotator/core/inbox-types";
import type { CoordinatorItemInput, CoordinatorItemKind } from "./coordinator-items";
import { coordinatorItemsOf } from "./coordinator-item-read";
import { itemLine } from "./coordinator-item-words";
import type { CoordinatorThreadIn } from "./coordinator-view";
import { coordinatorWatchRead } from "./coordinator-watch";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const MIN = 60_000;
const at = (minAgo: number) => new Date(NOW - minAgo * MIN).toISOString();
const AGENT = { kind: "agent", host: "codex", session: "ses_w", name: "Codex" };
const PERSON = { kind: "person" };
const COORDINATOR = { id: "coo_01DESK", name: "Release desk" };

type Q = Record<string, unknown>;
const question = (extra: Q = {}): Q => ({ message_id: "msg_ask", key: "q1", kind: "single", prompt: "Round half up or half even?", stopped: null, state: "open", answer: null, revision: 0, sent_revision: 0, picked_by: null, picked_at: null, sent_reply_id: null, superseded_by: null, ...extra });
const answer = (more: Q) => ({ v: 1, key: "q1", kind: "single", prompt: "Round half up or half even?", selected: [], ...more });
/** Sent by the reply `msg_reply`, 5 minutes ago. */
const sent = (a: Q, extra: Q = {}): Q => question({ state: "sent", answer: answer(a), revision: 1, sent_revision: 1, picked_by: { id: "person", name: null }, picked_at: at(6), sent_reply_id: "msg_reply", ...extra });

function held(q: Q, reply: Q | null = { id: "msg_reply", author: PERSON, body: "" }): CoordinatorThreadIn {
  const messages = [
    { id: "msg_ask", seq: 1, author: AGENT, body: "Which rounding?", created_at: at(30), questions: [q] },
    ...(reply ? [{ seq: 2, created_at: at(5), ...reply }] : []),
  ].map((m) => ({ thread_id: "msg_led", ...m }));
  const thread = { thread_id: "msg_led", project: { name: "ledger" }, subject: null, thread_name: "Ledger rounding", messages } as unknown as InboxThread;
  return { entry: { thread_id: "msg_led", how: "started", from_message_id: null, added_at: at(60) }, thread, row: null, owner: { host: "codex", session: "ses_w" }, agent: null, agentHere: true, steps: null };
}

/** What one look adds, given the items the coordinator already has (`kind key`). */
function look(t: CoordinatorThreadIn, had: readonly string[] = []): CoordinatorItemInput[] {
  const has = new Set(had);
  return coordinatorItemsOf(t, { read: coordinatorWatchRead(t, null, NOW), run: null, now: NOW, endedAt: undefined, has: (kind: CoordinatorItemKind, key: string) => has.has(`${kind} ${key}`), carried: () => false }).filter((i) => i.kind === "answered");
}
const lineOf = (item: CoordinatorItemInput) => itemLine({ ...item, n: 7, state: "new" }, NOW);

describe("the person's answer is in the item", () => {
  test("their pick and note; the key stays the question's, so an answer kept before this build is not told again", () => {
    const [item] = look(held(sent({ selected: ["Half even"], note: "The ledger spec says so." })));
    expect(item).toMatchObject({ key: "msg_ask/q1", detail: "Round half up or half even?" });
    expect(item!.by).toBeUndefined();
    expect(lineOf(item!)).toBe('i7 answered, 5 min ago: "Ledger rounding" (Codex, ledger) the person answered "Round half up or half even?": "Half even". Note: "The ledger spec says so."');
    expect(look(held(sent({ selected: ["Half even"] })), ["answered msg_ask/q1"])).toEqual([]);
  });

  test("several picks, an Other, a written answer, a skip, and an answer in their reply's words each read as what they were", () => {
    const said = (a: Q, extra: Q = {}) => look(held(sent(a, extra)))[0]!.answer;
    expect(said({ selected: ["macOS", "Linux"] })).toBe('"macOS", "Linux"');
    expect(said({ selected: [], other: "Round to the cent first" })).toBe('"Round to the cent first"');
    expect(said({ selected: [], text: "Harbor 2" }, { kind: "text" })).toBe('"Harbor 2"');
    expect(said({ selected: [], skipped: true, by_reply: true, note: "Not now." })).toBe('skipped. Note: "Not now."');
    const inReply = question({ state: "answered_in_reply", answered_in_reply: { reply_id: "msg_reply", message_id: "msg_ask", quote: "half even, like the bank", at: at(5) } });
    expect(look(held(inReply))[0]!.answer).toBe('in their reply: "half even, like the bank"');
  });

  test("third-party words cannot end the quote or add a line", () => {
    const [item] = look(held(sent({ selected: ['Half "even"'], note: "line one\nline two" })));
    expect(lineOf(item!)).toEndWith('the person answered "Round half up or half even?": "Half \\"even\\"". Note: "line one line two".');
  });
});

describe("the coordinator's own answer", () => {
  test("is an item too, marked as its own, with the why it gave", () => {
    const own = sent({ selected: ["Half even"] }, { picked_by: COORDINATOR });
    const reply = { id: "msg_reply", author: PERSON, body: "", coordinator_note: { coordinator: COORDINATOR.id, name: COORDINATOR.name, host: "claude-code", kind: "answer", why: "The ledger spec says banker's rounding." } };
    const [item] = look(held(own, reply));
    expect(item).toMatchObject({ key: "msg_ask/q1", by: "you" });
    expect(lineOf(item!)).toEndWith(`you answered for the person "Round half up or half even?": "Half even" because "The ledger spec says banker's rounding."`);
  });

  test("an answer given before the why was kept reads without one", () => {
    const own = sent({ selected: ["Half even"] }, { picked_by: COORDINATOR });
    const [item] = look(held(own, { id: "msg_reply", author: PERSON, body: "", coordinator_note: { coordinator: COORDINATOR.id, name: COORDINATOR.name, host: "claude-code", kind: "answer" } }));
    expect(lineOf(item!)).toEndWith('you answered for the person "Round half up or half even?": "Half even".');
  });
});

describe("a take-back", () => {
  // Taken back, the reply leaves the thread and the question reads picked again: its pick kept, one revision on.
  const takenBack = question({ state: "picked", answer: answer({ selected: ["Half even"] }), revision: 2, sent_revision: 0, picked_by: { id: "person", name: null }, picked_at: at(6) });

  test("of an answer it was told of is one item, told once", () => {
    const [item] = look(held(takenBack, null), ["answered msg_ask/q1"]);
    expect(item).toMatchObject({ key: "msg_ask/q1 taken back 1", at: NOW });
    expect(lineOf(item!)).toEndWith('the person took back their answer to "Round half up or half even?" It waits on them again.');
    expect(look(held(takenBack, null), ["answered msg_ask/q1", "answered msg_ask/q1 taken back 1"])).toEqual([]);
  });

  test("of an answer it never heard of is nothing", () => {
    expect(look(held(takenBack, null))).toEqual([]);
  });

  test("then answered again: the new answer is told, and a second take-back too", () => {
    const again = sent({ selected: ["Half up"] }, { revision: 3, sent_revision: 3 });
    const told = ["answered msg_ask/q1", "answered msg_ask/q1 taken back 1"];
    const [item] = look(held(again), told);
    expect(item).toMatchObject({ key: "msg_ask/q1 again 1", answer: '"Half up"' });
    expect(look(held(takenBack, null), [...told, "answered msg_ask/q1 again 1"])[0]).toMatchObject({ key: "msg_ask/q1 taken back 2" });
  });
});
