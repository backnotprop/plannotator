/**
 * The archived set (owner ruling 2026-10-12): which rows count as archived and
 * their order in Settings' Archived block. If an archived row were missed it
 * would vanish from the window entirely (out of the list, not in Settings);
 * if the order were unstable, "Show more" could skip or repeat rows.
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow, InboxSectionId } from "@plannotator/core/inbox-types";
import { inboxArchivedRows, inboxRowArchived, inboxRowShownOnly, inboxRowUnread, inboxSectionOf, inboxSectionWhileRoutineRuns } from "./list";

const row = (thread_id: string, resolved_at: string | null, back_from_archive?: boolean): InboxListRow =>
  ({ thread_id, resolved_at, ...(back_from_archive === undefined ? {} : { back_from_archive }) }) as InboxListRow;
const facts = (over: Record<string, unknown>) =>
  ({ resolved_at: null, questions: { open: 0, stopped: false, holds_up: [] }, answered_not_sent: false, sent: null, unseen: 0, ...over }) as unknown as Parameters<typeof inboxSectionOf>[0];

describe("the archived set", () => {
  test("archived means resolved; it still places in Quiet for callers that keep it in the list", () => {
    expect(inboxRowArchived(row("a", "2026-10-12T10:00:00Z"))).toBe(true);
    expect(inboxRowArchived(row("b", null))).toBe(false);
    expect(inboxSectionOf(facts({ resolved_at: "2026-10-12T10:00:00Z", questions: { open: 1, stopped: true, holds_up: [] }, unseen: 2 }))).toBe("quiet");
  });

  // The failure this guards: an agent's reply_to reply into an archived thread
  // stayed hidden in Settings, where the person never looks for news.
  test("an agent message after the archive makes it news again: placed like an open thread, not archived", () => {
    const at = "2026-10-12T10:00:00Z";
    expect(inboxRowArchived(row("a", at, true))).toBe(false);
    expect(inboxRowArchived(row("b", at, false))).toBe(true);
    expect(inboxSectionOf(facts({ resolved_at: at, back_from_archive: true, unseen: 1 }))).toBe("new");
    expect(inboxSectionOf(facts({ resolved_at: at, back_from_archive: true, questions: { open: 1, stopped: true, holds_up: [] }, unseen: 1 }))).toBe("stopped");
    expect(inboxSectionOf(facts({ resolved_at: at, back_from_archive: true, questions: { open: 1, stopped: false, holds_up: [] }, unseen: 1 }))).toBe("waiting");
    // Once the person looked, it rests in Quiet in the list (still not archived).
    expect(inboxSectionOf(facts({ resolved_at: at, back_from_archive: true }))).toBe("quiet");
    expect(inboxArchivedRows([row("a", at, true), row("b", at, false)]).map((r) => r.thread_id)).toEqual(["b"]);
  });

  test("only archived rows, newest archived first, ties on the thread id", () => {
    const rows = [
      row("msg_c", "2026-10-12T09:00:00Z"),
      row("msg_open", null),
      row("msg_b", "2026-10-12T11:00:00Z"),
      row("msg_a", "2026-10-12T11:00:00Z"),
    ];
    expect(inboxArchivedRows(rows).map((r) => r.thread_id)).toEqual(["msg_a", "msg_b", "msg_c"]);
  });
});

describe("unsent work and Re-ask", () => {
  const words = { reply_at: "2026-10-20T10:00:00Z", picks: 0, comments: 0 };
  test("a thread holding unsent work stays out of Quiet, a Mark read included", () => {
    expect(inboxSectionOf(facts({ unsent: words }))).toBe("new");
    expect(inboxSectionOf(facts({ unsent: words, read_at: "2026-10-20T10:01:00Z" }))).toBe("new");
    expect(inboxSectionOf(facts({ unsent: null }))).toBe("quiet");
  });
  test("a Re-ask that waits goes first: Sent (Quiet after a Mark read), whatever the draft", () => {
    expect(inboxSectionOf(facts({ unsent: words, reask_pending: true, questions: { open: 2, stopped: true, holds_up: [] } }))).toBe("sent");
    expect(inboxSectionOf(facts({ unsent: words, reask_pending: true, read_at: "2026-10-20T10:01:00Z" }))).toBe("quiet");
  });
  test("archived wins over unsent work", () => {
    expect(inboxSectionOf(facts({ unsent: words, resolved_at: "2026-10-20T10:02:00Z" }))).toBe("quiet");
  });
});

describe("a guided review not answered (the owner's pick: in New, not bold, in no count)", () => {
  const guide = { guide_unanswered: true };
  test("a floor: only a row that would be Quiet moves to New", () => {
    expect(inboxSectionOf(facts({ ...guide }))).toBe("new");
    expect(inboxSectionOf(facts({ guide_unanswered: false }))).toBe("quiet");
    // Never a demotion: an open question, a reply the agent has not read, a Re-ask that waits keep their place.
    expect(inboxSectionOf(facts({ ...guide, questions: { open: 1, stopped: false, holds_up: [] } }))).toBe("waiting");
    expect(inboxSectionOf(facts({ ...guide, sent: { checked_at: null } }))).toBe("sent");
    expect(inboxSectionOf(facts({ ...guide, reask_pending: true }))).toBe("sent");
  });
  test("Mark read and the archive win", () => {
    expect(inboxSectionOf(facts({ ...guide, read_at: "2026-11-30T10:00:00Z" }))).toBe("quiet");
    expect(inboxSectionOf(facts({ ...guide, resolved_at: "2026-11-30T10:00:00Z" }))).toBe("quiet");
  });
  test("not bold while nothing new arrived; bold again for agent news or picks waiting for Send", () => {
    const bold = (unseen: number, answeredNotSent: boolean) => inboxRowUnread("new", unseen, inboxRowShownOnly("new", unseen, answeredNotSent, null, true));
    expect(bold(0, false)).toBe(false);
    expect(bold(1, false)).toBe(true);
    expect(bold(0, true)).toBe(true);
    // Without the guide a row in New with nothing unsent is news, as before.
    expect(inboxRowUnread("new", 0, inboxRowShownOnly("new", 0, false, null, undefined))).toBe(true);
  });
});

describe("a routine's run going (the owner, 2026-11-24: under New until the run ends)", () => {
  const placed = (section: InboxSectionId, resolved_at: string | null = null, back_from_archive?: boolean) =>
    inboxSectionWhileRoutineRuns({ section, resolved_at, ...(back_from_archive === undefined ? {} : { back_from_archive }) });
  test("Sent and Quiet come up to New; New stays", () => {
    expect([placed("sent"), placed("quiet"), placed("new")]).toEqual(["new", "new", "new"]);
  });
  test("a section that needs the person more keeps it: New is a floor, never a demotion", () => {
    expect([placed("stopped"), placed("holding"), placed("waiting")]).toEqual(["stopped", "holding", "waiting"]);
  });
  test("an archived thread stays archived; one that came back is lifted like an open one", () => {
    expect(placed("quiet", "2026-11-24T10:00:00Z")).toBe("quiet");
    expect(placed("quiet", "2026-11-24T10:00:00Z", true)).toBe("new");
  });
});
