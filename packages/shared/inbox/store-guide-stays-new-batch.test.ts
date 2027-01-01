/**
 * A thread held in New by an unanswered guided review takes every Mark read the window offers on it. What can
 * regress: a project's "Mark all as read" (enabled for it by the window) skipping it, so the person sees "Marked 0
 * threads read" and the row stays; and a 👍 on the guide (which makes a Mark read) leaving it held in New.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markProjectRead } from "./project-batch";
import { InboxStore } from "./store";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function open() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-guide-batch-"));
  roots.push(dir);
  let t = Date.parse("2026-11-30T10:00:00.000Z");
  const store = InboxStore.open(dir, { now: () => new Date((t += 1000)) });
  const project = store.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  return { store, project };
}

const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_fern", name: "Claude Code" };
const GUIDE = { sha256: "a".repeat(64), input_sha256: "b".repeat(64), bytes: 10, title: "Retry change", sections: 2, files: 2, additions: 4, deletions: 1 };

describe("Mark read reaches a thread an unanswered guide holds in New", () => {
  test("a project's Mark all as read takes it when it is the project's only row: Quiet, counted as one", () => {
    const { store, project } = open();
    const root = store.sendMessage({ project_id: project.id, author: AGENT, body: "Here is the guide.", guide: GUIDE }).message;
    store.markSeen(root.thread_id);
    expect(store.listRow(root.thread_id)).toMatchObject({ section: "new", guide_unanswered: true });
    const batch = markProjectRead(store, project.id, "all");
    expect(batch).toEqual({ read: [root.thread_id], looked: [] });
    expect(store.listRow(root.thread_id)).toMatchObject({ section: "quiet", unread: false });
    expect(store.listRow(root.thread_id)!.guide_unanswered).toBeUndefined();
  });

  test("a 👍 on the guide makes a Mark read and clears it; taking the 👍 back holds it in New again", () => {
    const { store, project } = open();
    const root = store.sendMessage({ project_id: project.id, author: AGENT, body: "Here is the guide.", guide: GUIDE }).message;
    store.markSeen(root.thread_id);
    const { thread } = store.ackMessage(root.id, true);
    expect(thread).toMatchObject({ section: "quiet", unread: false });
    expect(thread.guide_unanswered).toBeUndefined();
    expect(store.ackMessage(root.id, false).thread).toMatchObject({ section: "new", unread: false, guide_unanswered: true });
  });
});
