/**
 * Multiple Inboxes: the project menu's Rename… and Settings → Storage's Delete (inbox-projects-stores.ts) change every
 * Inbox's copy of a project, with no Inbox running. What can regress: a rename the first Inbox keeps while another
 * Inbox's copy keeps the old name, "No project" for a project only another Inbox keeps, or a Delete that leaves the
 * project's threads in another Inbox.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { deleteProjectEverywhere, renameProjectEverywhere } from "./inbox-projects-stores";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const agent = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: null };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-projects-stores-")));
  roots.push(root);
  const stores = openInboxStores(join(root, "data"));
  stores.first.ensureProject({ name: "harbor", root: "/work/harbor" });
  const work = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const project = work.ensureProject({ name: "harbor", root: "/work/harbor" });
  const only = work.ensureProject({ name: "ledger", root: "/work/ledger" });
  const thread = work.sendMessage({ project_id: project.id, author: agent, subject: "Auth", body: "the plan" }).message.thread_id;
  return { stores, work, project, only, thread };
}

test("Rename… names every Inbox's copy of the project, and a project only another Inbox keeps is renamed there", () => {
  const { stores, work, project, only } = world();
  renameProjectEverywhere(stores, project.id, "Harbor app");
  expect([stores.first.project(project.id)!.display_name, work.project(project.id)!.display_name]).toEqual(["Harbor app", "Harbor app"]);
  expect(renameProjectEverywhere(stores, only.id, "Books").display_name).toBe("Books");
  expect(work.project(only.id)!.display_name).toBe("Books");
});

test("Storage's Delete removes the project and its threads from every Inbox that keeps it", () => {
  const { stores, work, project, thread } = world();
  deleteProjectEverywhere(stores, project.id);
  expect([stores.first.project(project.id), work.project(project.id), work.message(thread)]).toEqual([null, null, null]);
});
