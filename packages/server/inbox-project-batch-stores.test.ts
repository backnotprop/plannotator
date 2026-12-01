/**
 * Multiple Inboxes: the project menu's Mark all as read and Archive all (inbox-project-batch-stores.ts) run in each
 * Inbox store keeping the project, with no Inbox running. What can regress: a batch on the Inbox shown changing nothing
 * because its threads live in another store, a project only another Inbox keeps answering "No project", or an Undo
 * that skips a thread it should bring back.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { archiveProjectEverywhere, markProjectReadEverywhere, unarchiveProjectEverywhere, unmarkProjectReadEverywhere } from "./inbox-project-batch-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = "box_01M8PV5Z31XYPWTBAVWNMJYG2W";
const agent = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world(inFirst = true) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-batch-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  const firstProject = inFirst ? stores.first.ensureProject({ name: "harbor", root: "/work/harbor" }) : null;
  const work = stores.of(WORK);
  const project = work.ensureProject({ name: "harbor", root: "/work/harbor" });
  if (firstProject) expect(firstProject.id).toBe(project.id);
  const here = firstProject ? stores.first.sendMessage({ project_id: project.id, author: agent, subject: "Docs", body: "the docs" }).message.thread_id : null;
  const there = work.sendMessage({ project_id: project.id, author: agent, subject: "Auth", body: "the plan" }).message.thread_id;
  const inboxOfThread = (threadId: string) => (stores.ofThread(threadId) === work ? WORK : INBOX_FIRST_ID);
  return { stores, work, project, here, there, inboxOfThread };
}

test("Mark all as read in the Inbox shown marks that Inbox's threads, in its store, and no other Inbox's; its Undo brings them back", () => {
  const { stores, work, project, here, there, inboxOfThread } = world();
  const batch = markProjectReadEverywhere(stores, project.id, { inbox: WORK, inboxOfThread });
  expect(batch).toEqual({ read: [there], looked: [] });
  expect(work.listRow(there)!.unread).toBe(false);
  expect(stores.first.listRow(here!)!.unread).toBe(true);
  expect(unmarkProjectReadEverywhere(stores, project.id, batch.read, batch.looked)).toEqual({ done: [there], skipped: [] });
  expect(work.listRow(there)!.unread).toBe(true);
});

test("with no Inbox named, Mark all as read takes every Inbox's threads of the project", () => {
  const { stores, work, project, here, there, inboxOfThread } = world();
  const batch = markProjectReadEverywhere(stores, project.id, { inbox: "all", inboxOfThread });
  expect(new Set(batch.read)).toEqual(new Set([here!, there]));
  expect([stores.first.listRow(here!)!.unread, work.listRow(there)!.unread]).toEqual([false, false]);
});

test("Archive all on a project only another Inbox keeps archives its threads there, and its Undo opens them again", () => {
  const { stores, work, project, there, inboxOfThread } = world(false);
  const batch = archiveProjectEverywhere(stores, project.id, { inbox: WORK, inboxOfThread });
  expect(batch).toEqual({ resolved: [there], read: [] });
  expect(work.listRow(there)!.resolved_at).not.toBeNull();
  expect(unarchiveProjectEverywhere(stores, project.id, batch)).toEqual({ done: [there], skipped: [] });
  expect(work.listRow(there)!.resolved_at).toBeNull();
});
