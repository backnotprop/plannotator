/**
 * A routine's run divider is not the person's look (inbox-routines.md: a run "left agent words not looked at" ends in
 * New). Each run starts with the routine's prompt written as the person's message; before this, that message counted
 * as a look, so the next run's start marked the previous run's result read and the thread fell to Quiet unopened.
 * Proved on a real store in a temp dir: the row's `unseen`, section and bold; `markSeen` and `markUnread` after a
 * divider; a run that didn't start (no session, no delivery); a replay from disk.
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

const AGENT: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "claude-code", session: "ses_run1", name: null };

function world(dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-run-divider-"))) {
  if (!roots.includes(dir)) roots.push(dir);
  const clock = { now: Date.parse("2026-11-20T09:00:00.000Z") };
  const store = InboxStore.open(dir, { now: () => new Date((clock.now += 1000)) });
  const project = store.ensureProject({ name: "ledger", root: "/work/ledger" });
  /** Run `n`'s divider; `session` null: the run didn't start (no `to`, nothing to deliver). */
  const divider = (n: number, threadId: string | null, session: string | null) => {
    const { message } = store.writeScheduledLine({
      project_id: project.id,
      thread_id: threadId,
      name: "Nightly ledger check",
      body: "Check the ledger exports.",
      key: `sch_1:run:${n}`,
      ...(session ? { to: { host: "claude-code", session } } : {}),
      scheduled_run: { scheduled_id: "sch_1", name: "Nightly ledger check", run: n, due_at: "2026-11-20T09:00:00.000Z", by: "schedule" },
    });
    if (session) store.recordDelivery(message.id, { host: "claude-code", session });
    return message;
  };
  /** Run 1 posts its result; the person does not open the thread. */
  const firstRun = () => {
    const first = divider(1, null, "ses_run1");
    const result = store.sendMessage({ project_id: project.id, author: AGENT, body: "Done: two exports differ.", reply_to: first.id }).message;
    return { thread: first.thread_id, result };
  };
  const row = (threadId: string) => store.listRow(threadId)!;
  return { store, dir, divider, firstRun, row };
}

describe("a routine's run divider is not a look", () => {
  test("the next run's divider leaves the earlier result new and bold, a replay too; opening the thread reads it", () => {
    const w = world();
    const { thread } = w.firstRun();
    w.divider(2, thread, "ses_run2");
    expect(w.row(thread)).toMatchObject({ section: "new", unread: true, unseen: 1 });
    expect(InboxStore.open(w.dir).listRow(thread)).toMatchObject({ section: "new", unread: true, unseen: 1 });
    expect(w.store.markSeen(thread)).toMatchObject({ section: "quiet", unread: false, unseen: 0 });
  });

  test("Mark unread after a divider makes the latest result new again", () => {
    const w = world();
    const { thread } = w.firstRun();
    w.store.markSeen(thread);
    w.divider(2, thread, "ses_run2");
    const undone = w.store.markUnread(thread);
    expect(undone.wrote).toBe(true);
    expect(undone.thread).toMatchObject({ section: "new", unread: true, unseen: 1 });
  });

  test("a run that didn't start, after an unread result, is New with that result (not Sent, which hid it)", () => {
    const w = world();
    const { thread } = w.firstRun();
    const failed = w.divider(2, thread, null);
    const row = w.row(thread);
    expect(row).toMatchObject({ section: "new", unread: true, unseen: 1 });
    // Its delivery mark stays: the row still carries the divider as the person's last word.
    expect(row.sent?.at).toBe(failed.created_at);
  });

  test("in a thread the person had read, the next run's divider brings nothing new", () => {
    const w = world();
    const { thread } = w.firstRun();
    w.store.markSeen(thread);
    w.divider(2, thread, "ses_run2");
    expect(w.row(thread)).toMatchObject({ section: "quiet", unread: false, unseen: 0 });
    w.divider(3, thread, null);
    expect(w.row(thread)).toMatchObject({ section: "sent", unread: false, unseen: 0 });
  });
});
