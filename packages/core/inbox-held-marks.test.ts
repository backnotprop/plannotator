/**
 * The person's marks on a linked computer's threads while they wait to reach it (inbox-held-marks.ts): an archived row
 * back in the list, counts that disagree with it, an Undo that leaves the row changed, or a message from after the press
 * hidden with the thread.
 */
import { expect, test } from "bun:test";
import { inboxRowInDone, type InboxListRow } from "./inbox-types";
import { markSeenAt, newestAtOf, withHeldMarks, type HeldMarkWrite } from "./inbox-held-marks";

type FarRow = InboxListRow & { machine: string };
const T0 = "2026-12-24T10:00:00.000Z";
const T1 = "2026-12-24T10:01:00.000Z";
const T2 = "2026-12-24T10:02:00.000Z";

const row = (id: string, over: Partial<FarRow> = {}): FarRow =>
  ({
    thread_id: id, project_id: "prj_a", project: { id: "prj_a", name: "billing" }, machine: "ibx_b", section: "waiting", unread: true, unseen: 1, read_at: null,
    author: { kind: "agent", host: "claude-code", session: "ses_1", name: null }, last_author: "agent", last_at: T0, created_at: T0, message_count: 1, resolved_at: null,
    questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: "Ship it?" }, waiting_on_person: true, answered_not_sent: false, sent: null, unsent: null, ...over,
  }) as unknown as FarRow;

const list = (rows: FarRow[]) => ({
  rows,
  projects: [{ id: "prj_a", name: "billing", threads: rows.length, unread: rows.filter((r) => r.unread).length, listed: rows.length, archived: 0 }] as Record<string, unknown>[],
  agents: { machine: "ibx_b", agents: [{ id: "ses_1", session: "ses_1", state: "waiting", waiting: rows.length, live: true }], total: 1, ended_today: 0 } as any,
});
const write = (route: string, body: Record<string, unknown> = {}, at = T1, row_at: Record<string, string> = { a: T0, b: T0, c: T0 }): HeldMarkWrite => ({ route, body, queued_at: at, row_at });
const archive = (id: string, resolved = true) => write(`messages/${id}/resolve`, { resolved });
const look = (r: FarRow) => ({ section: r.section, unread: r.unread, archived: r.resolved_at !== null, read: r.read_at !== null });

test("archived rows, and the project's and the agent's counts with them", () => {
  const shown = withHeldMarks(list([row("a"), row("b"), row("c")]), [archive("a"), archive("b")]);
  expect(shown.rows.map((r) => r.resolved_at)).toEqual([T1, T1, null]);
  expect(shown.projects[0]).toMatchObject({ unread: 1, listed: 1, archived: 2 });
  expect(shown.agents.agents[0]).toMatchObject({ waiting: 1, state: "waiting" });
  const none = withHeldMarks(list([row("a")]), [archive("a")]);
  expect(none.agents.agents[0]).toMatchObject({ waiting: 0, state: "idle" });
});

test("an Undo held behind its write leaves the row and the counts exactly as that computer said", () => {
  const said = list([row("a", { section: "holding" }), row("b"), row("c")]);
  expect(withHeldMarks(said, [archive("a"), archive("a", false), write("threads/b/read"), write("threads/b/unread"), write("threads/c/mark-unread"), write("threads/c/mark-unread", { undo: true })])).toBe(said);
});

test("Undo of an archive that landed: the thread is open again before that computer hears it", () => {
  const shown = withHeldMarks(list([row("a", { resolved_at: T0, section: "quiet", unread: false })]), [archive("a", false)]);
  expect(look(shown.rows[0]!)).toEqual({ section: "waiting", unread: false, archived: false, read: false });
});

test("read by the person closes its questions; read by an agent's command leaves them; unread is new again", () => {
  const shown = withHeldMarks(list([row("a"), row("b"), row("c", { read_at: T0, section: "quiet", unread: false, unseen: 0, questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null } })]), [
    write("threads/a/read"),
    write("threads/b/read", { by: { name: "agent" } }),
    write("threads/c/mark-unread"),
  ]);
  expect(shown.rows.map(look)).toEqual([
    { section: "quiet", unread: false, archived: false, read: true },
    { section: "waiting", unread: false, archived: false, read: true },
    { section: "new", unread: true, archived: false, read: false },
  ]);
});

test("a message from after the press brings the thread back; the person's own held reply landing does not", () => {
  const later = withHeldMarks(list([row("a", { last_at: T2 }), row("b", { last_at: T2, last_author: "person" })]), [archive("a"), archive("b")]);
  expect(later.rows.map((r) => r.resolved_at)).toEqual([null, T1]);
});

test("Archive all on a project: every open thread of it that is not snoozed, and nothing newer than the press", () => {
  const rows = [row("a"), row("b", { snoozed: { until: "2999-01-01T00:00:00.000Z" } as any }), row("c", { project: { id: "prj_z", name: "z" } }), row("d", { last_at: T2 })];
  expect(markSeenAt("projects/prj_a/resolve", rows.slice(0, 3))).toEqual({ a: T0 });
  const shown = withHeldMarks(list(rows), [write("projects/prj_a/resolve", { resolved: true })]);
  expect(shown.rows.map((r) => r.resolved_at)).toEqual([T1, null, null, null]);
});

test("a thread back from the archive leaves the list again on Mark read (Archive there), and its Undo brings it back", () => {
  const came = row("a", { resolved_at: T0, back_from_archive: true, agent_after_archive: true });
  expect(withHeldMarks(list([came]), [write("threads/a/read")]).projects[0]).toMatchObject({ archived: 1, listed: 0 });
  expect(withHeldMarks(list([came]), [write("projects/prj_a/resolve", { resolved: true })]).rows[0]!.back_from_archive).toBeUndefined();
  // Read by an agent's command: its question still waits, so it stays.
  expect(withHeldMarks(list([came]), [write("threads/a/read", { by: { name: "agent" } })]).rows[0]!.back_from_archive).toBe(true);
  const landed = row("a", { resolved_at: T0, agent_after_archive: true, read_at: T1, unread: false, unseen: 0, section: "quiet" });
  expect(withHeldMarks(list([landed]), [write("threads/a/unread")]).rows[0]).toMatchObject({ back_from_archive: true, unread: true });
});

test("the time sent is each thread's own, and a message a window may already show counts as known", () => {
  const rows = [row("a"), row("b", { last_at: T2 })];
  const at = markSeenAt("projects/prj_a/resolve", rows)!;
  expect(newestAtOf({ route: "projects/prj_a/resolve", row_at: at })).toEqual({ newest_at: { a: T0, b: T2 } });
  const one = markSeenAt("messages/a/resolve", rows, new Map([["a", T1]]))!;
  expect(newestAtOf({ route: "messages/a/resolve", row_at: one })).toEqual({ newest_at: T1 });
});

test("a Done held for that computer: in Done with its question set aside, given back by its own Undo only, and not over a newer agent message", () => {
  const done = (id: string, press = "press-1", row_at?: Record<string, string>) => write(`threads/${id}/done`, { done: true, press }, T1, row_at);
  const [a, b] = withHeldMarks(list([row("a"), row("b")]), [done("a")]).rows;
  expect([a!, b!].map(inboxRowInDone)).toEqual([true, false]);
  expect(a!.questions.open).toBe(0);
  const said = list([row("a")]);
  expect(withHeldMarks(said, [done("a"), write("threads/a/done", { undo: "press-1" })])).toBe(said);
  expect(inboxRowInDone(withHeldMarks(said, [done("a"), write("threads/a/done", { undo: "press-0" })]).rows[0]!)).toBe(true);
  expect(inboxRowInDone(withHeldMarks(list([row("a", { last_at: T2 })]), [done("a")]).rows[0]!)).toBe(false);
});
