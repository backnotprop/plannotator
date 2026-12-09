/**
 * The Done pile's rule (inbox-done.ts): a thread is done when every PR on it is merged or closed, or every step of
 * its checklist is done or dropped; never by age; a message after the end brings it back (an agent's wrap-up just
 * after aside); and the list's own claims (a question, news, Priority, a snooze, the archive) always win.
 */
import { describe, expect, test } from "bun:test";
import { INBOX_DONE_WRAP_UP_MS, inboxDoneCounts, inboxDoneOf, inboxDoneOrder, inboxRowInDone, type InboxDonePull, type InboxRowDone } from "./inbox-done";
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

  test("every step done or dropped ends it; dropped steps are not counted", () => {
    const steps = [
      { status: "done", at: at(-20) },
      { status: "dropped", at: at(-10) },
      { status: "done", at: T },
    ];
    expect(inboxDoneOf([], steps, NOBODY)).toEqual({ at: T, how: { kind: "steps", done: 2, total: 2 } });
  });

  test("a step to do, in progress or waiting: not done; every step dropped: not done", () => {
    for (const status of ["todo", "doing", "waiting"]) expect(inboxDoneOf([], [{ status: "done", at: T }, { status, at: T }], NOBODY)).toBeNull();
    expect(inboxDoneOf([], [{ status: "dropped", at: T }], NOBODY)).toBeNull();
  });

  test("either signal is enough: a checklist done while a PR is still open", () => {
    expect(inboxDoneOf([pull(7, "open")], [{ status: "done", at: T }], NOBODY)?.how).toEqual({ kind: "steps", done: 1, total: 1 });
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
    done: DONE,
    ...extra,
  } as InboxListRow;
}

describe("inboxRowInDone: the list's own claims win", () => {
  test("a done row in Quiet or Sent is drawn in Done", () => {
    expect(inboxRowInDone(row())).toBe(true);
    expect(inboxRowInDone(row({ section: "sent" }))).toBe(true);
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
