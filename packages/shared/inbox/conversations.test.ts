/**
 * The unified conversation list's rules: one row per thread in one order, unread and attention independent of each
 * other, filters and counters over the whole set, and cursor pages that neither repeat nor skip a row while the
 * list changes between two requests.
 */
import { describe, expect, test } from "bun:test";
import type { InboxListRow } from "@plannotator/core/inbox-types";
import {
  inboxAttentionOf,
  inboxAttentionWords,
  inboxConversationCursor,
  inboxConversationCursorParts,
  inboxConversationPage,
  inboxConversationRows,
  inboxNeedsAttention,
} from "./conversations";

const NOW = new Date("2026-12-01T12:00:00Z");

function row(id: string, at: string, over: Record<string, unknown> = {}): InboxListRow {
  return {
    thread_id: id,
    project: { id: "prj_a", name: "alpha" },
    last_at: at,
    unread: false,
    resolved_at: null,
    answered_not_sent: false,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    author: { kind: "agent", host: "claude-code" },
    ...over,
  } as unknown as InboxListRow;
}
const open = (n: number) => ({ questions: { open: n, picked: 0, stopped: false, holds_up: [], prompt: null } });
const ids = (rows: readonly InboxListRow[]) => rows.map((r) => r.thread_id);

describe("order and membership", () => {
  test("every thread is one row, newest message first, ties on the thread id, whatever its section", () => {
    const rows = [row("t_b", "2026-12-01T10:00:00Z", { section: "quiet" }), row("t_a", "2026-12-01T10:00:00Z", { section: "waiting" }), row("t_c", "2026-12-01T11:00:00Z", { section: "sent" })];
    expect(ids(inboxConversationRows(rows, {}, NOW))).toEqual(["t_c", "t_a", "t_b"]);
  });

  test("archived rows are out, a row that came back from the archive is in, a running snooze is out", () => {
    const rows = [
      row("t_arch", "2026-12-01T10:00:00Z", { resolved_at: "2026-12-01T09:00:00Z" }),
      row("t_back", "2026-12-01T10:30:00Z", { resolved_at: "2026-12-01T09:00:00Z", back_from_archive: true }),
      row("t_snz", "2026-12-01T10:40:00Z", { snoozed: { until: "2026-12-02T00:00:00Z" } }),
      row("t_open", "2026-12-01T10:50:00Z"),
    ];
    expect(ids(inboxConversationRows(rows, {}, NOW))).toEqual(["t_open", "t_back"]);
  });

  test("a project or an agent narrows the set", () => {
    const rows = [row("t_1", "2026-12-01T10:00:00Z"), row("t_2", "2026-12-01T11:00:00Z", { project: { id: "prj_b", name: "beta" }, author: { kind: "agent", host: "codex" } })];
    expect(ids(inboxConversationRows(rows, { project: "prj_b" }, NOW))).toEqual(["t_2"]);
    expect(ids(inboxConversationRows(rows, { agent: "claude-code" }, NOW))).toEqual(["t_1"]);
    expect(ids(inboxConversationRows(rows, { project: "prj_a", agent: "codex" }, NOW))).toEqual([]);
  });
});

describe("unread and attention are independent", () => {
  test("a read thread with an open question still needs attention; an unread one with none does not", () => {
    const readButOpen = row("t_r", "2026-12-01T10:00:00Z", { unread: false, ...open(1) });
    const unreadNoAsk = row("t_u", "2026-12-01T10:00:00Z", { unread: true });
    expect(inboxNeedsAttention(readButOpen)).toBe(true);
    expect(inboxNeedsAttention(unreadNoAsk)).toBe(false);
    expect(inboxAttentionWords(inboxAttentionOf(readButOpen))).toBe("Needs attention");
  });

  test("the chip counts decisions, then names a review, then unsent answers", () => {
    expect(inboxAttentionWords(inboxAttentionOf(row("a", "x", open(3))))).toBe("3 decisions pending");
    expect(inboxAttentionWords(inboxAttentionOf(row("a", "x", { guide_unanswered: true })))).toBe("Review requested");
    expect(inboxAttentionWords(inboxAttentionOf(row("a", "x", { answered_not_sent: true })))).toBe("Response not sent");
    expect(inboxAttentionWords(inboxAttentionOf(row("a", "x")))).toBeNull();
  });

  test("answering the last question clears attention without removing the row; a later question brings it back", () => {
    const asked = row("t_1", "2026-12-01T10:00:00Z", { unread: true, ...open(1) });
    const answered = row("t_1", "2026-12-01T10:05:00Z", { unread: false, ...open(0) });
    const again = row("t_1", "2026-12-01T10:30:00Z", { unread: true, ...open(1) });
    for (const state of [asked, answered, again]) expect(ids(inboxConversationRows([state], {}, NOW))).toEqual(["t_1"]);
    expect([asked, answered, again].map(inboxNeedsAttention)).toEqual([true, false, true]);
  });
});

describe("filters and counters", () => {
  const rows = [
    row("t_1", "2026-12-01T11:00:00Z", { unread: true, ...open(1) }),
    row("t_2", "2026-12-01T10:00:00Z", { unread: false, ...open(2) }),
    row("t_3", "2026-12-01T09:00:00Z", { unread: true }),
    row("t_4", "2026-12-01T08:00:00Z"),
  ];

  test("Unread, Needs attention and their counts over the whole set; the filter does not narrow the counters", () => {
    const unread = inboxConversationPage(rows, { filter: "unread" }, NOW);
    expect(ids(unread.rows)).toEqual(["t_1", "t_3"]);
    expect(unread.counts).toMatchObject({ all: 4, unread: 2, attention: 2 });
    const attention = inboxConversationPage(rows, { filter: "attention" }, NOW);
    expect(ids(attention.rows)).toEqual(["t_1", "t_2"]);
    expect(attention.total).toBe(2);
    expect(attention.counts).toMatchObject({ all: 4, unread: 2, attention: 2 });
  });

  test("the project and agent menus list every project and agent with their counts", () => {
    const mixed = [...rows, row("t_5", "2026-12-01T07:00:00Z", { project: { id: "prj_b", name: "beta" }, author: { kind: "agent", host: "codex" } })];
    const page = inboxConversationPage(mixed, { project: "prj_b" }, NOW);
    expect(page.counts.all).toBe(1);
    expect(page.counts.projects).toEqual([
      { id: "prj_a", name: "alpha", count: 4 },
      { id: "prj_b", name: "beta", count: 1 },
    ]);
    expect(page.counts.agents).toEqual([
      { host: "claude-code", count: 4 },
      { host: "codex", count: 1 },
    ]);
  });
});

describe("cursor pages", () => {
  const stamp = (i: number) => `2026-12-01T${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00Z`;
  const many = Array.from({ length: 95 }, (_, i) => row(`t_${String(i).padStart(3, "0")}`, stamp(i)));

  test("pages are bounded, in order, and together are every row once", () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = inboxConversationPage(many, { cursor, limit: 40 }, NOW);
      expect(page.rows.length).toBeLessThanOrEqual(40);
      expect(page.total).toBe(95);
      seen.push(...ids(page.rows));
      cursor = page.next_cursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(ids(inboxConversationRows(many, {}, NOW)));
    expect(new Set(seen).size).toBe(95);
  });

  test("identical timestamps still page without a repeat or a gap", () => {
    const same = Array.from({ length: 10 }, (_, i) => row(`t_${i}`, "2026-12-01T10:00:00Z"));
    const first = inboxConversationPage(same, { limit: 4 }, NOW);
    const second = inboxConversationPage(same, { limit: 4, cursor: first.next_cursor }, NOW);
    const third = inboxConversationPage(same, { limit: 4, cursor: second.next_cursor }, NOW);
    expect([...ids(first.rows), ...ids(second.rows), ...ids(third.rows)]).toEqual(["t_0", "t_1", "t_2", "t_3", "t_4", "t_5", "t_6", "t_7", "t_8", "t_9"]);
    expect(third.next_cursor).toBeNull();
  });

  test("a message that arrives between two pages moves its thread to the top: nothing repeats, nothing behind the cursor is skipped", () => {
    const first = inboxConversationPage(many, { limit: 40 }, NOW);
    // The oldest thread (not yet paged) gets a new message and jumps to the top; a paged one is archived.
    const moved = many.map((r) => (r.thread_id === "t_000" ? ({ ...r, last_at: "2026-12-01T23:59:00Z" } as InboxListRow) : r.thread_id === first.rows[3]!.thread_id ? ({ ...r, resolved_at: "2026-12-01T20:00:00Z" } as InboxListRow) : r));
    const second = inboxConversationPage(moved, { limit: 40, cursor: first.next_cursor }, NOW);
    const firstIds = new Set(ids(first.rows));
    expect(ids(second.rows).filter((id) => firstIds.has(id))).toEqual([]);
    // Every row that was behind the cursor is still delivered (t_000 left that part: it is at the top now).
    const expected = ids(first.rows.length ? inboxConversationRows(many, {}, NOW).slice(40) : []).filter((id) => id !== "t_000");
    expect(ids(second.rows)).toEqual(expected.slice(0, 40));
  });

  test("a changed filter starts again from the top with its own total", () => {
    const some = many.map((r, i) => (i % 5 === 0 ? ({ ...r, unread: true } as InboxListRow) : r));
    const page = inboxConversationPage(some, { filter: "unread", limit: 10 }, NOW);
    expect(page.total).toBe(19);
    expect(page.rows.every((r) => r.unread)).toBe(true);
  });

  test("a cursor is opaque but reads back; a foreign string is no cursor and starts at the top", () => {
    const cursor = inboxConversationCursor({ last_at: "2026-12-01T10:00:00Z", thread_id: "t_1" });
    expect(inboxConversationCursorParts(cursor)).toEqual({ last_at: "2026-12-01T10:00:00Z", thread_id: "t_1" });
    expect(inboxConversationCursorParts("not-a-cursor")).toBeNull();
    expect(ids(inboxConversationPage(many, { cursor: "not-a-cursor", limit: 3 }, NOW).rows)).toEqual(ids(inboxConversationRows(many, {}, NOW)).slice(0, 3));
  });
});
