/**
 * The list row's `done` (inbox-done-row.ts): from the stored PR records and the thread's newest checklist, with the
 * person's last send (`last_sent`) and the latest agent message bringing it back. No Inbox is started.
 */
import { expect, test } from "bun:test";
import type { InboxListRow, InboxMessage, InboxSteps, InboxThreadPull } from "@plannotator/core/inbox-types";
import { inboxDoneLogOf as doneLogOf } from "@plannotator/core/inbox-types";
import { doneRowDecorator } from "./inbox-done-row";

const T = "2026-12-09T10:00:00.000Z";
const later = (minutes: number) => new Date(Date.parse(T) + minutes * 60_000).toISOString();

function pull(thread: string, n: number, state: InboxThreadPull["state"]): InboxThreadPull {
  const key = `github.com/acme/harbor#${n}`;
  return { id: `${thread}:${key}`, project_id: "prj_1", thread_id: thread, pull: key, url: `https://github.com/acme/harbor/pull/${n}`, added_by: { kind: "person" }, added_at: later(-120), state, title: null, base: null, head: null, read_at: T };
}
function steps(thread: string, statuses: string[], updated: string): InboxSteps {
  return {
    id: `stp_${thread}_${updated}`,
    project_id: "prj_1",
    thread_id: thread,
    agent: { kind: "agent", host: "claude-code", session: "ses_1", name: null },
    steps: statuses.map((status, i) => ({ step: `Step ${i}`, status: status as InboxSteps["steps"][number]["status"], note: null, at: updated })),
    updated_at: updated,
  };
}
const row = (thread: string, extra: Partial<InboxListRow> = {}) => ({ thread_id: thread, last_agent_at: later(-30), ...extra }) as InboxListRow;

test("a thread whose PRs all merged carries how and when", () => {
  const withDone = doneRowDecorator([pull("msg_a", 214, "merged")], null);
  expect(withDone(row("msg_a")).done).toEqual({ at: T, how: { kind: "pulls", merged: ["github.com/acme/harbor#214"], closed: [] } });
});

test("a thread with no PRs and no checklist, or a PR still open, carries none", () => {
  const withDone = doneRowDecorator([pull("msg_b", 1, "open"), pull("msg_b", 2, "merged")], null);
  expect(withDone(row("msg_a")).done).toBeUndefined();
  expect(withDone(row("msg_b")).done).toBeUndefined();
});

test("the newest checklist decides, and only while the Checklist switch is on", () => {
  const lists = [steps("msg_c", ["done", "todo"], later(-60)), steps("msg_c", ["done", "done"], later(-10))];
  const merged = [pull("msg_c", 214, "merged")];
  expect(doneRowDecorator(merged, lists)(row("msg_c")).done).toBeDefined();
  expect(doneRowDecorator(merged, lists.slice(0, 1))(row("msg_c")).done).toBeUndefined();
  expect(doneRowDecorator(merged, null)(row("msg_c")).done).toBeDefined();
});

test("the person's send after the end brings it back", () => {
  const withDone = doneRowDecorator([pull("msg_a", 214, "merged")], null);
  expect(withDone(row("msg_a", { last_sent: { at: later(5), text: "One more thing" } } as Partial<InboxListRow>)).done?.back).toBe(true);
});

function message(id: string, kind: "agent" | "person", at: string, extra: Partial<InboxMessage> = {}): InboxMessage {
  const author = kind === "agent" ? { kind, host: "claude-code", session: "ses_1" } : { kind };
  return { id, thread_id: "msg_a", author, created_at: at, ...extra } as InboxMessage;
}

test("an agent's return carries the time of the message that brought it back, read from the thread's own messages", () => {
  const log = [message("msg_a", "agent", later(-60)), message("msg_r", "agent", later(60)), message("msg_s", "agent", later(24 * 60 * 21))];
  const withDone = doneRowDecorator([pull("msg_a", 214, "merged")], null, (id) => (id === "msg_a" ? doneLogOf(log) : []));
  const done = withDone(row("msg_a", { last_agent_at: later(24 * 60 * 21) })).done;
  expect(done?.back).toBe(true);
  // The first agent message after the end's wrap-up, not the latest: weeks later its mark is gone (core inboxRowBackFromDone).
  expect(done?.back_at).toBe(later(60));
});

test("the Inbox's own notes are not a return; a person's return carries no agent time", () => {
  expect(doneLogOf([message("msg_n", "person", later(30), { set_aside: ["msg_a"] }), message("msg_r", "agent", later(60))])).toEqual([{ by: "agent", at: later(60) }]);
  const log = [message("msg_p", "person", later(5)), message("msg_r", "agent", later(60))];
  const withDone = doneRowDecorator([pull("msg_a", 214, "merged")], null, () => doneLogOf(log));
  const done = withDone(row("msg_a", { last_agent_at: later(60), last_sent: { at: later(5), text: "One more thing" } } as Partial<InboxListRow>)).done;
  expect(done?.back).toBe(true);
  expect(done?.back_at).toBeUndefined();
});
