/**
 * The Done list's rule (inbox-done.ts): a thread is done when every PR on it is merged or closed and no step is left,
 * read or unread, whatever an agent writes after; never by its checklist alone, never by age; and never while it needs
 * the person (a question, a step, their words unanswered or the answer unread), its agent runs, or it is put away.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_DONE_WRAP_UP_MS, inboxDoneAnswerUnread, inboxDoneLogOf, inboxDoneOf, inboxDoneOrder, inboxRowInDone, inboxRowMovedToDone, inboxRowOutOfDone, type InboxDonePull, type InboxRowDone } from "./inbox-done";
import type { InboxListRow, InboxMessage } from "./inbox-types";

const T = "2026-12-09T10:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(T) + minutes * 60_000).toISOString();
const pull = (n: number, state: InboxDonePull["state"], readAt: string | null = T): InboxDonePull => ({ pull: `github.com/acme/harbor#${n}`, state, added_at: at(-600), read_at: readAt });
const ended = (n: number, state: InboxDonePull["state"], endedAt = T): InboxDonePull => ({ ...pull(n, state, at(1)), ended_at: endedAt });
const WRAP = INBOX_DONE_WRAP_UP_MS / 60_000;

describe("inboxDoneOf: how and when the work ended", () => {
  test("every PR merged or closed ends it, at the last one's end", () => {
    const done = inboxDoneOf([ended(401, "merged", at(-5)), ended(403, "merged"), ended(405, "closed", at(-30))], null);
    expect(done).toEqual({ at: T, end_known: true, how: { kind: "pulls", merged: ["github.com/acme/harbor#401", "github.com/acme/harbor#403"], closed: ["github.com/acme/harbor#405"] } });
  });

  test("a PR ended when it was merged, not when the Inbox read it hours later; the read counts only while its end is not known", () => {
    const late = { ...pull(1, "merged", at(420)), ended_at: T };
    expect(inboxDoneOf([late], null)).toMatchObject({ at: T, end_known: true });
    const done = inboxDoneOf([late], null)!;
    expect(inboxRowInDone(row({ done, section: "new", unread: true, unseen: 1, last_agent_at: at(240) }))).toBe(false);
  });

  test("while the end is not known, anything unread keeps the thread out: a record from 0.29.60, a forge that gives no time, a linked 0.29.60's row", () => {
    const unread = { section: "new" as const, unread: true, unseen: 1, last_agent_at: at(240) };
    for (const old of [pull(1, "merged", at(420)), { ...pull(1, "merged", at(420)), ended_at: null }]) {
      const done = inboxDoneOf([old], null)!;
      expect(done).toEqual({ at: at(420), how: { kind: "pulls", merged: ["github.com/acme/harbor#1"], closed: [] } });
      expect(inboxRowInDone(row({ done, ...unread }))).toBe(false);
      expect(inboxRowInDone(row({ done }))).toBe(true);
    }
    // Read before a later end that is known: that one is the thread's.
    expect(inboxDoneOf([pull(1, "merged", at(-60)), { ...pull(2, "merged", at(420)), ended_at: T }], null)).toMatchObject({ at: T, end_known: true });
    expect(inboxDoneOf([pull(1, "merged", at(-60))], [{ status: "done", at: T }])).toMatchObject({ at: T, end_known: true });
  });

  test("one PR still open, a draft or not read yet: not done", () => {
    for (const state of ["open", "draft", "unknown"] as const) expect(inboxDoneOf([pull(1, "merged"), pull(2, state)], null)).toBeNull();
  });

  test("no PRs and no checklist: not done, however old the thread", () => {
    expect(inboxDoneOf([], null)).toBeNull();
    expect(inboxDoneOf([], [])).toBeNull();
  });

  test("a finished checklist alone never ends it: a thread the person is still in stays in the list", () => {
    expect(inboxDoneOf([], [{ status: "done", at: at(-20) }, { status: "done", at: T }])).toBeNull();
  });

  test("a thread with both PRs and a checklist: a checklist done while a PR is still open is not done", () => {
    expect(inboxDoneOf([pull(7, "open")], [{ status: "done", at: T }])).toBeNull();
  });

  test("a thread with both: every PR merged but one step waiting is not done", () => {
    expect(inboxDoneOf([pull(1, "merged"), pull(2, "merged")], [{ status: "done", at: T }, { status: "waiting", at: T }])).toBeNull();
  });

  test("a thread with both: PRs closed but steps to do or in progress is not done", () => {
    for (const status of ["todo", "doing"]) expect(inboxDoneOf([pull(1, "closed")], [{ status: "done", at: T }, { status, at: T }])).toBeNull();
  });

  test("a thread with both: both ended is done, at the later of the two ends", () => {
    const steps = [{ status: "done", at: at(-30) }];
    expect(inboxDoneOf([ended(1, "merged", at(-5))], steps)).toEqual({ at: at(-5), end_known: true, how: { kind: "pulls", merged: ["github.com/acme/harbor#1"], closed: [] } });
    expect(inboxDoneOf([ended(1, "merged", at(-60))], steps)).toEqual({ at: at(-30), end_known: true, how: { kind: "steps", done: 1, total: 1 } });
  });

  test("a checklist all dropped does not hold back PRs that all ended", () => {
    expect(inboxDoneOf([pull(1, "merged")], [{ status: "dropped", at: T }])?.at).toBe(T);
  });
});

const DONE: InboxRowDone = { at: T, end_known: true, how: { kind: "pulls", merged: ["github.com/acme/harbor#214"], closed: [] } };
function row(extra: Partial<InboxListRow> = {}): InboxListRow {
  return {
    thread_id: "msg_1",
    section: "quiet",
    unseen: 0,
    unread: false,
    answered_not_sent: false,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    priority: null,
    snoozed: null,
    resolved_at: null,
    sent: null,
    done: DONE,
    ...extra,
  } as InboxListRow;
}

describe("inboxRowInDone", () => {
  test("a done row in Quiet whose agent wrote last is drawn in Done", () => {
    expect(inboxRowInDone(row())).toBe(true);
    expect(inboxRowInDone(row({ sent: null, last_agent_at: at(2) }))).toBe(true);
  });

  test("an agent's closing words belong to the end; what it writes later brings it back until it is read", () => {
    const wrote = { section: "new" as const, unread: true, unseen: 1 };
    expect(inboxRowInDone(row({ ...wrote, last_agent_at: at(WRAP) }))).toBe(true);
    expect(inboxRowInDone(row({ ...wrote, last_agent_at: at(WRAP + 1) }))).toBe(false);
    expect(inboxRowInDone(row({ last_agent_at: at(WRAP + 1) }))).toBe(true);
    expect(inboxRowInDone(row({ ...wrote, last_agent_at: at(-5) }))).toBe(true);
    expect(inboxRowInDone(row({ done: undefined }))).toBe(false);
  });

  test("the answer to the person's own word not read yet keeps it out; read, it is in", () => {
    const answered = { done: { ...DONE, answer_unread: true as const } };
    expect(inboxRowInDone(row({ section: "new", unread: true, unseen: 1, ...answered }))).toBe(false);
    expect(inboxRowInDone(row(answered))).toBe(true);
  });

  test("from an Inbox before the Done list: a checklist alone is not done, anything unread holds it", () => {
    const steps: InboxRowDone = { at: T, how: { kind: "steps", done: 2, total: 2 } };
    expect(inboxRowInDone(row({ done: steps }))).toBe(false);
    expect(inboxRowInDone(row({ done: steps, pulls: { count: 1, headline: { key: "github.com/acme/harbor#214", state: "merged" } } }))).toBe(true);
    expect(inboxRowInDone(row({ section: "new", unread: true, last_agent_at: at(-5), done: { at: T, how: DONE.how } }))).toBe(false);
  });

  test("an open question or action item keeps it out", () => {
    expect(inboxRowInDone(row({ questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: "Which?", actions: 1 } }))).toBe(false);
  });

  test("a section that waits on the person, and words or picks of theirs not sent, keep it out", () => {
    expect(inboxRowInDone(row({ section: "waiting" }))).toBe(false);
    expect(inboxRowInDone(row({ answered_not_sent: true }))).toBe(false);
    expect(inboxRowInDone(row({ unsent: { words: true } as unknown as InboxListRow["unsent"] }))).toBe(false);
  });

  test("a snooze and the archive keep it out", () => {
    expect(inboxRowInDone(row({ snoozed: { until: at(600), at: T } }))).toBe(false);
    expect(inboxRowInDone(row({ resolved_at: T }))).toBe(false);
    expect(inboxRowInDone(row({ resolved_at: T, back_from_archive: true }))).toBe(false);
  });

  test("a step waiting on the person, or its agent running, keeps it out", () => {
    expect(inboxRowInDone(row({ steps_waiting: true }))).toBe(false);
    for (const run of ["starting", "working", "cloning"] as const) expect(inboxRowInDone(row({ run }))).toBe(false);
  });

  test("the person's last word with no answer keeps it out: still queued, or never answered", () => {
    // Sent: the reply is the thread's last message, not read by the agent yet.
    expect(inboxRowInDone(row({ section: "sent", sent: { at: at(-60), checked_at: null } }))).toBe(false);
    // Quiet: the agent read it before the end, but no agent message answered it.
    expect(inboxRowInDone(row({ sent: { at: at(-60), checked_at: at(-59) } }))).toBe(false);
    expect(inboxRowInDone(row({ section: "sent", reask_pending: true }))).toBe(false);
    for (const state of ["queued", "undelivered", "saved", "sending"] as const) {
      const delivery = { kind: "reply", state, reason: "away", send_now: false, message_id: "msg_9", at: null, host: "claude-code", name: null } as InboxListRow["delivery"];
      expect(inboxRowInDone(row({ section: "sent", delivery }))).toBe(false);
    }
    // A 👍 still on its way asks nothing.
    const ack = { kind: "ack", state: "queued", reason: "away", send_now: false, message_id: "msg_9", at: null, host: "claude-code", name: null } as InboxListRow["delivery"];
    expect(inboxRowInDone(row({ delivery: ack }))).toBe(true);
  });
});

describe("the person's own Done", () => {
  const mark = { done: true, at: T };
  const none = { kind: "pulls" as const, merged: [], closed: [] };
  const marked = { done: { at: T, how: none, marked_at: T } };

  test("ends a thread with no work ended, until the next message, the person's or an agent's", () => {
    expect(inboxDoneOf([], null, mark)).toEqual({ at: T, how: none, marked_at: T });
    expect(inboxDoneOf([pull(1, "open")], null, mark, [{ by: "person", at: at(-2) }, { by: "agent", at: at(-1) }])?.marked_at).toBe(T);
    expect(inboxDoneOf([pull(1, "open")], null, mark, [{ by: "agent", at: at(5) }])).toBeNull();
    expect(inboxDoneOf([], null, mark, [{ by: "person", at: at(5) }])).toBeNull();
    expect(inboxDoneOf([pull(1, "merged")], null, mark, [{ by: "person", at: at(5) }])).toEqual({ at: T, how: { kind: "pulls", merged: ["github.com/acme/harbor#1"], closed: [] } });
  });

  test("Not done sets aside the end it saw; work that ends later counts again", () => {
    const not = { done: false, at: T };
    expect(inboxDoneOf([pull(1, "merged", at(-5))], null, not)).toBeNull();
    expect(inboxDoneOf([pull(1, "merged", at(5))], null, not)?.at).toBe(at(5));
  });

  test("holds while the agent runs, over an unanswered last word and words not sent before it; a question, an action item, a plan or a step brings it out", () => {
    expect(inboxRowInDone(row({ ...marked, run: "working", answered_not_sent: true, sent: { at: at(-60), checked_at: null }, section: "sent", unread: true }))).toBe(true);
    expect(inboxRowInDone(row({ ...marked, unsent: { reply_at: at(-1) } as unknown as InboxListRow["unsent"] }))).toBe(true);
    expect(inboxRowInDone(row({ ...marked, unsent: { reply_at: at(1) } as unknown as InboxListRow["unsent"] }))).toBe(false);
    expect(inboxRowInDone(row({ ...marked, questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: "Which?" } }))).toBe(false);
    expect(inboxRowInDone(row({ ...marked, plan_waiting: true }))).toBe(false);
    expect(inboxRowInDone(row({ ...marked, steps_waiting: true }))).toBe(false);
  });

  test("a reply that did not reach the agent brings it back out of Done; one still on its way does not", () => {
    const reply = (state: "undelivered" | "queued" | "sending", kind: "reply" | "ack" = "reply") =>
      ({ kind, state, reason: "no_turn", send_now: false, message_id: "msg_9", at: null, host: "claude-code", name: null }) as InboxListRow["delivery"];
    expect(inboxRowInDone(row({ ...marked, delivery: reply("undelivered") }))).toBe(false);
    for (const state of ["queued", "sending"] as const) expect(inboxRowInDone(row({ ...marked, delivery: reply(state) }))).toBe(true);
    expect(inboxRowInDone(row({ ...marked, delivery: reply("undelivered", "ack") }))).toBe(true);
  });

  test("the row drawn at the press is in Done, off Priority, with nothing open", () => {
    const moved = inboxRowMovedToDone(row({ done: undefined, section: "waiting", unread: true, ranked: true as unknown as InboxListRow["ranked"], snoozed: { until: at(60), at: T }, questions: { open: 2, picked: 0, stopped: true, holds_up: ["the release"], prompt: "Which?" } }), T);
    expect(inboxRowInDone(moved)).toBe(true);
    expect(moved.ranked).toBeUndefined();
    expect(inboxRowInDone(inboxRowOutOfDone(moved))).toBe(false);
  });
});

describe("the answer to the person's last word", () => {
  const agent = { by: "agent" as const, at: T };
  const person = { by: "person" as const, at: T };
  test("unread while their look is before the first answer; one answer read is read", () => {
    expect(inboxDoneAnswerUnread([agent, person, agent], 1)).toBe(true);
    expect(inboxDoneAnswerUnread([agent, person, agent, agent], 2)).toBe(true);
    expect(inboxDoneAnswerUnread([agent, person, agent, agent], 1)).toBe(false);
    expect(inboxDoneAnswerUnread([agent, agent], 2)).toBe(false);
    expect(inboxDoneAnswerUnread([agent, person], 1)).toBe(false);
  });

  test("the opening message, the Inbox's notes and a coordinator's answer in their name are not their word", () => {
    const said = (id: string, kind: "agent" | "person", extra: Partial<InboxMessage> = {}) =>
      ({ id, thread_id: "msg_1", author: kind === "agent" ? { kind, host: "claude-code", session: "ses_1" } : { kind }, body: "words", created_at: T, ...extra }) as InboxMessage;
    const log = (messages: InboxMessage[]) => inboxDoneLogOf(messages).map((entry) => entry.by);
    expect(log([said("a", "person"), said("b", "agent")])).toEqual(["agent"]);
    expect(log([said("a", "agent"), said("n", "person", { set_aside: ["a/q"] }), said("c", "person", { coordinator_note: { kind: "answer" } as InboxMessage["coordinator_note"] }), said("b", "agent")])).toEqual(["agent"]);
    expect(log([said("a", "agent"), said("r", "person"), said("b", "agent")])).toEqual(["person", "agent"]);
  });
});

describe("the order", () => {
  test("the latest to end first", () => {
    const rows = [row({ thread_id: "a", done: { ...DONE, at: at(-60) } }), row({ thread_id: "b", done: DONE }), row({ thread_id: "c", done: { ...DONE, at: at(-1) } })];
    expect(rows.sort(inboxDoneOrder).map((r) => r.thread_id)).toEqual(["b", "c", "a"]);
  });
});
