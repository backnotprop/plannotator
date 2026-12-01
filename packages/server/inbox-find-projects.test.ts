/**
 * Multiple Inboxes: the projects an agent's folder names are found in every Inbox (inbox-find-projects.ts), and an
 * agent's read_thread list of a project held only in another Inbox shows its threads. What can regress: a folder
 * whose project lives only in another Inbox listing nothing ("0 threads") for the agent that wrote there.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxFindProjects } from "./inbox-find-projects";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Tool = { handler: (input: Record<string, unknown>, extra: unknown) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }> };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-find-projects-")));
  roots.push(root);
  const harbor = join(root, "harbor");
  const ledger = join(root, "ledger");
  for (const dir of [harbor, ledger]) mkdirSync(dir, { recursive: true });
  const stores = openInboxStores(join(root, "data"));
  const box = stores.of("box_01M8PV5Z31XYPWTBAVWNMJYG2W");
  const findProjects = createInboxFindProjects({
    stores,
    resolve: async (path) => ({ root: path, folder: path, settled: true, worktree: null }),
    holder: () => null,
  });
  return { stores, box, harbor, ledger, findProjects };
}

describe("an agent's folder in every Inbox", () => {
  test("a folder is one project however many Inboxes keep it: found once, as the first Inbox's", async () => {
    const w = world();
    const onlyThere = w.box.ensureProject({ name: "ledger", root: w.ledger });
    expect((await w.findProjects(w.ledger)).projects.map((p) => p.id)).toEqual([onlyThere.id]);
    const here = w.stores.first.ensureProject({ name: "harbor", root: w.harbor });
    const there = w.box.ensureProject({ name: "harbor", root: w.harbor });
    expect(there.id).toBe(here.id);
    // The person named it otherwise in the other Inbox: the agent's lookup names the first Inbox's, once.
    w.box.renameProject(there.id, "harbor at work");
    expect((await w.findProjects(w.harbor)).projects.map((p) => [p.id, p.name])).toEqual([[here.id, "harbor"]]);
    // Kept by the other Inbox first, then by the first: still one project, the first Inbox's.
    const later = w.stores.first.ensureProject({ name: "ledger", root: w.ledger });
    expect(later.id).toBe(onlyThere.id);
    w.box.renameProject(onlyThere.id, "ledger at work");
    expect((await w.findProjects(w.ledger)).projects.map((p) => [p.id, p.name])).toEqual([[onlyThere.id, "ledger"]]);
  });

  test("read_thread lists a project held only in another Inbox", async () => {
    const w = world();
    const ledger = w.box.ensureProject({ name: "ledger", root: w.ledger });
    const asked = w.box.sendMessage({ project_id: ledger.id, author: { kind: "agent", host: "claude-code", session: "ses_l", name: null }, subject: "Export order", body: "Oldest first?" }).message;
    const context = { store: w.stores.first, stores: w.stores, baseUrl: () => "http://localhost:1/", findProjects: w.findProjects, resolveProject: async () => ledger } as unknown as InboxMcpContext;
    const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
    const listed = await tools.read_thread!.handler({ project_path: w.ledger, agent_session: "ses_l", asked_by: "anyone" }, {});
    expect(listed.isError).toBeUndefined();
    expect((listed.structuredContent!.threads as { thread_id: string }[]).map((row) => row.thread_id)).toEqual([asked.thread_id]);
  });

  test("a folder with no threads of its own names the projects inside it from every Inbox, one line per folder", async () => {
    const w = world();
    const author = { kind: "agent" as const, host: "claude-code", session: "ses_l", name: null };
    const here = w.stores.first.ensureProject({ name: "ledger", root: w.ledger });
    w.stores.first.sendMessage({ project_id: here.id, author, body: "One." });
    const there = w.box.ensureProject({ name: "ledger", root: w.ledger });
    w.box.sendMessage({ project_id: there.id, author, body: "Two." });
    const harbor = w.box.ensureProject({ name: "harbor", root: w.harbor });
    w.box.sendMessage({ project_id: harbor.id, author, body: "Three." });
    const parent = join(w.ledger, "..");
    const context = { store: w.stores.first, stores: w.stores, baseUrl: () => "http://localhost:1/", findProjects: async () => ({ projects: [], unresolved: false }), resolveProject: async () => here } as unknown as InboxMcpContext;
    const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
    const listed = await tools.read_thread!.handler({ project_path: parent, agent_session: "ses_l", asked_by: "anyone" }, {});
    expect(listed.structuredContent!.projects_inside).toEqual([
      { name: "ledger", root: w.ledger, threads: 2 },
      { name: "harbor", root: w.harbor, threads: 1 },
    ]);
  });
});
