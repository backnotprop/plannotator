/**
 * The Done pile's rule (inbox-done.ts): a thread is done when every PR on it is merged or closed, or every step of
 * its checklist is done or dropped; never by age; a message after the end brings it back (an agent's wrap-up just
 * after aside); and the list's own claims (a question, news, Priority, a snooze, the archive) always win.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_DONE_WRAP_UP_MS, inboxDoneBackAt, inboxDoneCounts, inboxDoneOf, inboxDoneOrder, inboxRowBackFromDone, inboxRowInDone, type InboxDonePull, type InboxRowDone } from "./inbox-done";
import type { InboxListRow } from "./inbox-types";

const T = "2026-12-09T10:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(T) + minutes * 60_000).toISOString();
const pull = (n: number, state: InboxDonePull["state"], readAt: string | null = T): InboxDonePull => ({ pull: `github.com/acme/harbor#${n}`, state, added_at: at(-600), read_at: readAt });
const NOBODY = { agent: null, person: null };

describe("inboxDoneOf: how and when the work ended", () => {
  test("every PR merged or closed ends it, at the last one's end", () => {
    const done = inboxDoneOf([pull(401, "merged", at(-5)), pull(403, "merged", T), pull(405, "closed", at(-30))], null, NOBODY);
    expect(done).toEqual({ at: T, how: { kind: "pulls", merged: ["github.com/acme/harbor#401", "github.com/acme/harbor#403"], closed: ["github.com/acme/harbor#405"] } });
  });

  test("one PR still open, a draft or not read yet: not done", () => {
    for (const state of ["open", "draft", "unknown"] as const) expect(inboxDoneOf([pull(1, "merged"), pull(2, state)], null, NOBODY)).toBeNull();
  });

  test("no PRs and no checklist: not done, however old the thread", () => {
    expect(inboxDoneOf([], null, NOBODY)).toBeNull();
    expect(inboxDoneOf([], [], NOBODY)).toBeNull();
  });

  test("every step done ends it, at the last step", () => {
    const steps = [
      { status: "done", at: at(-20) },
      { status: "done", at: T },
    ];
    expect(inboxDoneOf([], steps, NOBODY)).toEqual({ at: T, how: { kind: "steps", done: 2, total: 2 } });
  });

  test("#5257: a dropped step is 'not now', so a checklist with one does not end the thread by itself", () => {
    // The reported case: three steps done and the two that still needed the person dropped.
    const tidied = [...["done", "done", "done"].map((status) => ({ status, at: at(-2) })), { status: "dropped", at: T }, { status: "dropped", at: T }];
    expect(inboxDoneOf([], tidied, NOBODY)).toBeNull();
  });

  test("#5257: a checklist ending within the wrap-up time after the person wrote does not take the thread away", () => {
    const steps = [{ status: "done", at: T }];
    const wrapUp = INBOX_DONE_WRAP_UP_MS / 60_000;
    expect(inboxDoneOf([], steps, { agent: T, person: at(-1) })).toBeNull();
    expect(inboxDoneOf([], steps, { agent: T, person: at(-(wrapUp + 1)) })?.how.kind).toBe("steps");
    // PRs are a hard signal: the same timing does not hold them back.
    expect(inboxDoneOf([pull(1, "merged", T)], null, { agent: T, person: at(-1) })?.how.kind).toBe("pulls");
  });

  test("a step to do, in progress or waiting: not done; every step dropped: not done", () => {
    for (const status of ["todo", "doing", "waiting"]) expect(inboxDoneOf([], [{ status: "done", at: T }, { status, at: T }], NOBODY)).toBeNull();
    expect(inboxDoneOf([], [{ status: "dropped", at: T }], NOBODY)).toBeNull();
  });

  test("a thread with both PRs and a checklist: a checklist done while a PR is still open is not done", () => {
    expect(inboxDoneOf([pull(7, "open")], [{ status: "done", at: T }], NOBODY)).toBeNull();
  });

  test("a thread with both: every PR merged but one step waiting is not done", () => {
    expect(inboxDoneOf([pull(1, "merged"), pull(2, "merged")], [{ status: "done", at: T }, { status: "waiting", at: T }], NOBODY)).toBeNull();
  });

  test("a thread with both: PRs closed but steps to do or in progress is not done", () => {
    for (const status of ["todo", "doing"]) expect(inboxDoneOf([pull(1, "closed")], [{ status: "done", at: T }, { status, at: T }], NOBODY)).toBeNull();
  });

  test("a thread with both: both ended is done, at the later of the two ends", () => {
    const steps = [{ status: "done", at: at(-30) }];
    expect(inboxDoneOf([pull(1, "merged", at(-5))], steps, NOBODY)).toEqual({ at: at(-5), how: { kind: "pulls", merged: ["github.com/acme/harbor#1"], closed: [] } });
    expect(inboxDoneOf([pull(1, "merged", at(-60))], steps, NOBODY)).toEqual({ at: at(-30), how: { kind: "steps", done: 1, total: 1 } });
  });

  test("a checklist all dropped does not hold back PRs that all ended", () => {
    expect(inboxDoneOf([pull(1, "merged")], [{ status: "dropped", at: T }], NOBODY)?.at).toBe(T);
  });

  test("the person writing after the end brings it back", () => {
    expect(inboxDoneOf([pull(1, "merged")], null, { agent: null, person: at(1) })?.back).toBe(true);
    expect(inboxDoneOf([pull(1, "merged")], null, { agent: null, person: at(-1) })?.back).toBeUndefined();
  });

  test("an agent writing after the end brings it back, but not its wrap-up just after", () => {
    const wrapUp = INBOX_DONE_WRAP_UP_MS / 60_000;
    expect(inboxDoneOf([pull(1, "merged")], null, { agent: at(wrapUp - 1), person: null })?.back).toBeUndefined();
    expect(inboxDoneOf([pull(1, "merged")], null, { agent: at(wrapUp + 1), person: null })?.back).toBe(true);
  });
});

const DONE: InboxRowDone = { at: T, how: { kind: "pulls", merged: ["github.com/acme/harbor#214"], closed: [] } };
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

describe("inboxRowInDone: the list's own claims win", () => {
  test("a done row in Quiet whose agent wrote last is drawn in Done", () => {
    expect(inboxRowInDone(row())).toBe(true);
    expect(inboxRowInDone(row({ sent: null, last_agent_at: at(2) }))).toBe(true);
  });

  test("not done, or back: never in Done", () => {
    expect(inboxRowInDone(row({ done: undefined }))).toBe(false);
    expect(inboxRowInDone(row({ done: { ...DONE, back: true } }))).toBe(false);
  });

  test("an open question or action item keeps it out", () => {
    expect(inboxRowInDone(row({ questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: "Which?", actions: 1 } }))).toBe(false);
  });

  test("news, or a row in New or above, keeps it out", () => {
    expect(inboxRowInDone(row({ unread: true }))).toBe(false);
    expect(inboxRowInDone(row({ section: "new", unseen: 1 }))).toBe(false);
    expect(inboxRowInDone(row({ section: "waiting" }))).toBe(false);
    expect(inboxRowInDone(row({ section: "new" }))).toBe(false);
  });

  test("Priority, a snooze and the archive keep it out", () => {
    expect(inboxRowInDone(row({ priority: { person: true, at: T, ask: null } }))).toBe(false);
    expect(inboxRowInDone(row({ snoozed: { until: at(600), at: T } }))).toBe(false);
    expect(inboxRowInDone(row({ resolved_at: T }))).toBe(false);
  });

  test("a thread being shipped stays in Shipping, even marked done; once its pull request merged it can go", () => {
    const shipIt = { at: T, agent: { host: "t3-code", session: "ses_1" }, instruction_id: "msg_9" };
    const marked = { at: T, how: { kind: "marked" as const, by: "person" as const } };
    expect(inboxRowInDone(row({ ship_it: shipIt, done: marked }))).toBe(false);
    expect(inboxRowInDone(row({ ship_it: { ...shipIt, shipped: { at: T, text: "Merged." } }, done: marked }))).toBe(true);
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

describe("the return from Done: the mark shows for the message that brought it back, while unread", () => {
  const wrapUp = INBOX_DONE_WRAP_UP_MS / 60_000;
  test("inboxDoneBackAt: the first agent message after the wrap-up time", () => {
    const log = [
      { by: "agent" as const, at: at(-30) },
      { by: "agent" as const, at: at(wrapUp - 1) },
      { by: "agent" as const, at: at(wrapUp + 60) },
      { by: "agent" as const, at: at(wrapUp + 600) },
    ];
    expect(inboxDoneBackAt(T, log)).toBe(at(wrapUp + 60));
  });

  test("inboxDoneBackAt: none when the person brought it back, or their request before the end was never answered", () => {
    expect(inboxDoneBackAt(T, [{ by: "person", at: at(5) }, { by: "agent", at: at(wrapUp + 60) }])).toBeNull();
    expect(inboxDoneBackAt(T, [{ by: "agent", at: at(-60) }, { by: "person", at: at(-10) }, { by: "agent", at: at(wrapUp + 60) }])).toBeNull();
    // Answered by the agent's wrap-up: it was in Done, so it came back from there.
    expect(inboxDoneBackAt(T, [{ by: "person", at: at(-10) }, { by: "agent", at: at(2) }, { by: "agent", at: at(wrapUp + 60) }])).toBe(at(wrapUp + 60));
  });

  const back = (extra: Partial<InboxListRow> = {}) =>
    row({ section: "new", unread: true, unseen: 1, last_agent_at: at(90), waiting_since: null, done: { ...DONE, back: true, back_at: at(90) }, ...extra });

  test("shows while the message that brought it back is the latest and unread", () => {
    expect(inboxRowBackFromDone(back())).toBe(true);
  });

  test("gone once read, once the agent writes again (weeks later), or with no agent return", () => {
    expect(inboxRowBackFromDone(back({ unread: false, unseen: 0 }))).toBe(false);
    expect(inboxRowBackFromDone(back({ last_agent_at: at(60 * 24 * 21) }))).toBe(false);
    expect(inboxRowBackFromDone(back({ done: { ...DONE, back: true } }))).toBe(false);
    expect(inboxRowBackFromDone(back({ done: DONE }))).toBe(false);
  });

  test("never on a thread that was not in Done: Priority, the archive, a question asked before the return", () => {
    expect(inboxRowBackFromDone(back({ priority: { person: true, at: T, ask: null } }))).toBe(false);
    expect(inboxRowBackFromDone(back({ resolved_at: at(-5), back_from_archive: true }))).toBe(false);
    expect(inboxRowBackFromDone(back({ waiting_since: at(-120) }))).toBe(false);
    // A question the return itself asks does not hide its mark.
    expect(inboxRowBackFromDone(back({ waiting_since: at(90) }))).toBe(true);
  });
});

describe("the band's order and counts", () => {
  test("the latest to end first", () => {
    const rows = [row({ thread_id: "a", done: { ...DONE, at: at(-60) } }), row({ thread_id: "b", done: DONE }), row({ thread_id: "c", done: { ...DONE, at: at(-1) } })];
    expect(rows.sort(inboxDoneOrder).map((r) => r.thread_id)).toEqual(["b", "c", "a"]);
  });

  test("today counts from local midnight, the week the last seven days", () => {
    const now = new Date(2026, 11, 9, 15, 0);
    const local = (day: number, hour: number) => ({ done: { ...DONE, at: new Date(2026, 11, day, hour).toISOString() } });
    const rows = [local(9, 14), local(9, 1), local(8, 23), local(3, 16), local(2, 14), local(1, 9)];
    expect(inboxDoneCounts(rows, now)).toEqual({ today: 2, week: 4 });
  });
});

describe("Mark done and Not done", () => {
  const mark = (done: boolean, minutes = 0, by: "person" | "agent" = "person") => ({ done, at: at(minutes), by });

  test("Mark done ends a thread with no PRs or checklist, or with a PR still open, at the mark", () => {
    expect(inboxDoneOf([], null, NOBODY, mark(true))).toEqual({ at: T, how: { kind: "marked", by: "person" } });
    expect(inboxDoneOf([pull(1, "open")], [{ status: "todo", at: at(-9) }], NOBODY, mark(true, 0, "agent"))?.how).toEqual({ kind: "marked", by: "agent" });
  });

  test("Not done sets aside an end at or before it; a later end counts again", () => {
    expect(inboxDoneOf([pull(1, "merged", at(-5))], null, NOBODY, mark(false))).toBeNull();
    expect(inboxDoneOf([pull(1, "merged", at(5))], null, NOBODY, mark(false))?.at).toBe(at(5));
  });

  test("the person writing after a mark brings it back at once; an agent's wrap-up within the window does not", () => {
    expect(inboxDoneOf([], null, { agent: null, person: at(1) }, mark(true))?.back).toBe(true);
    expect(inboxDoneOf([], null, { agent: at(5), person: null }, mark(true, 0, "agent"))?.back).toBeUndefined();
    expect(inboxDoneOf([], null, { agent: at(5), person: null }, mark(true))?.back).toBeUndefined();
  });

  test("the person's own Mark done answers their last word; an agent's does not", () => {
    const sent = { section: "sent" as const, sent: { at: at(-60), checked_at: null } };
    expect(inboxRowInDone(row({ ...sent, done: { at: T, how: { kind: "marked", by: "person" } } }))).toBe(true);
    expect(inboxRowInDone(row({ ...sent, done: { at: T, how: { kind: "marked", by: "agent" } } }))).toBe(false);
  });

  test("a question, Priority or a snooze still wins over a person's mark", () => {
    const done: InboxRowDone = { at: T, how: { kind: "marked", by: "person" } };
    expect(inboxRowInDone(row({ done, questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: "Which?" } }))).toBe(false);
    expect(inboxRowInDone(row({ done, priority: { person: true, at: T, ask: null } }))).toBe(false);
    expect(inboxRowInDone(row({ done, snoozed: { until: at(600), at: T } }))).toBe(false);
  });
});
