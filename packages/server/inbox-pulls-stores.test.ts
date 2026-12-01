/**
 * Multiple Inboxes: a thread held in an Inbox other than the first has its PRs read and changed through the window's
 * route, a PR's read lands on its couplings in every Inbox, and a reported branch in that thread is a Reviews start
 * (no Inbox running, no forge, no git). What can regress: a 404 for a second Inbox's thread's PRs; a PR read that
 * never lands on a second Inbox's coupling, so its card stays unknown there; a branch report dropped from Reviews
 * because the first Inbox does not list its thread.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseInboxThreadPullRefs, type InboxThreadPullsAnswer } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxBranchReports } from "./inbox-branch-reports";
import { createInboxBranchService } from "./inbox-branch-service";
import { createThreadPullStates, createThreadPullsRoute } from "./inbox-thread-pulls";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const BOX = "box_01KWRP4444444444444444444Z";
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: "Claude Code" };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-pulls-stores-")));
  roots.push(root);
  const dataDir = join(root, "data");
  const stores = openInboxStores(dataDir);
  const box = stores.of(BOX);
  const boxProject = box.ensureProject({ name: "billing", root: "/work/billing" });
  const boxThread = box.sendMessage({ project_id: boxProject.id, author: AGENT, subject: "Invoice retries", body: "Opened the retry PR." }).message;
  const firstProject = stores.first.ensureProject({ name: "notes", root: "/work/notes" });
  const firstThread = stores.first.sendMessage({ project_id: firstProject.id, author: AGENT, subject: "Notes", body: "Same PR." }).message;
  const add = (store: typeof box, threadId: string, ref: string) => {
    const parsed = parseInboxThreadPullRefs([ref], "add");
    if ("error" in parsed) throw new Error(parsed.error);
    store.changeThreadPulls({ thread_id: threadId, add: parsed.refs, by: { kind: "agent", session: "ses_a", host: "claude-code", name: "Claude Code" } });
  };
  return { dataDir, stores, box, boxProject, boxThread, firstThread, add };
}

test("a second Inbox's thread: its PRs route answers, and a PR's read lands on its coupling in every Inbox", async () => {
  const w = world();
  w.add(w.box, w.boxThread.id, "o/r#1");
  w.add(w.stores.first, w.firstThread.id, "o/r#1");
  const states = createThreadPullStates({ store: w.stores.first, stores: w.stores, fixture: () => ({ "o/r#1": { state: "open", checks: "failing" } }) });
  const route = createThreadPullsRoute({
    store: w.stores.first,
    stores: w.stores,
    states,
    serverSession: "srv_1",
    json: (data, status = 200) => Response.json(data, { status }),
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    sessionMismatch: () => null,
  });
  const path = `/api/inbox/threads/${w.boxThread.id}/pulls`;
  const response = (await route.route(new Request(`http://x${path}`), path))!;
  expect(response.status).toBe(200);
  const answer = (await response.json()) as InboxThreadPullsAnswer;
  expect(answer.pulls.map((p) => [p.ref, p.state])).toEqual([["o/r#1", "open"]]);
  // The read is written on both couplings, the second Inbox's and the first's.
  expect(w.box.threadPulls(w.boxThread.id).map((p) => p.state)).toEqual(["open"]);
  expect(w.stores.first.threadPulls(w.firstThread.id).map((p) => p.state)).toEqual(["open"]);
});

test("a branch reported in a second Inbox's thread is a Reviews start named after that thread", async () => {
  const w = world();
  createInboxBranchReports(w.dataDir).put({
    project_id: w.boxProject.id,
    branch: "retries",
    base: "main",
    head: null,
    place: "here",
    remote_url: null,
    summary: null,
    thread_id: w.boxThread.id,
    message_id: w.boxThread.id,
    at: "2026-11-30T10:00:00.000Z",
    first_at: "2026-11-30T10:00:00.000Z",
    reports: 1,
    agent: { host: "claude-code", session: "ses_a", name: null },
    folder: null,
  });
  const runtime = { runGit: async () => ({ stdout: "git version 2.45.0\n", stderr: "", exitCode: 0 }) };
  const service = createInboxBranchService({
    store: w.stores.first,
    stores: w.stores,
    dataDir: w.dataDir,
    runtime: runtime as never,
    on: () => true,
    risk: { assessBranch: () => {}, branchJudgment: () => ({ judgment: null, failed: null }), branchPending: () => false, branchRankable: () => false } as never,
    originOf: () => null,
  });
  const started = await service.started();
  expect([...started.keys()]).toEqual([w.boxThread.id]);
  expect(started.get(w.boxThread.id)?.name).toBe("Invoice retries");
});
