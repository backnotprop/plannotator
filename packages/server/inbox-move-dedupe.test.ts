/**
 * Multiple Inboxes: a thread caught mid-move (copied into the new Inbox, not yet removed from the old: a crash or a
 * failed eviction before the next start) is counted once by every merged reader, from the Inbox that holds it.
 *
 * The failures this guards: the phone badge counting the thread twice, and a waiting reply handed to its agent twice
 * (once from each store).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { farWakeStore } from "./inbox-far-host-wakes";
import { createInboxFarWakes } from "./inbox-far-wakes";
import { launchStoreOf, pendingRepliesEverywhere } from "./inbox-launch-stores";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";
import { everyInboxRows } from "./inbox-window-route";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SESSION = "ses_dedupe";
const agent: InboxAuthor = { kind: "agent", host: "claude-code", session: SESSION, name: null };
const WORK = `box_01KWRK${"0".repeat(20)}`;

function midMove() {
  const dataDir = mkdtempSync(join(tmpdir(), "plannotator-move-dedupe-"));
  roots.push(dataDir);
  const stores = openInboxStores(dataDir);
  const first = stores.first;
  const fern = first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
  const asked = first.sendMessage({ project_id: fern.id, author: agent, body: "Ship it?", subject: "Ship" }).message;
  first.sendReply(asked.id, { words: "Yes.", idempotency_key: "r1" });
  const other = first.sendMessage({ project_id: fern.id, author: agent, body: "other", subject: "Other" }).message;
  expect(() =>
    stores.moveThread(asked.id, WORK, {
      fault: (stage) => {
        if (stage === "copied") throw new Error("crash");
      },
    }),
  ).toThrow("crash");
  // Both stores have the thread now.
  expect(first.isThreadRoot(asked.id) && stores.opened(WORK)!.isThreadRoot(asked.id)).toBe(true);
  return { dataDir, stores, thread: asked.id, other: other.id, project: fern };
}

type Tool = { handler: (input: Record<string, unknown>, extra: unknown) => Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }> };

describe("a thread caught mid-move", () => {
  test("the badge's rows list it once", () => {
    const { stores, thread, other } = midMove();
    const ids = everyInboxRows(stores, "badge").map((row) => row.thread_id);
    expect(ids.filter((id) => id === thread)).toHaveLength(1);
    expect(ids).toContain(other);
  });

  test("its waiting reply is handed to the agent once", () => {
    const { stores, thread } = midMove();
    const pending = pendingRepliesEverywhere(stores, new Set([SESSION])).get(SESSION) ?? [];
    expect(pending.filter((item) => item.thread_id === thread)).toHaveLength(1);
  });

  test("the launch store's and the far-wake store's merged waiting replies say it once", () => {
    const { dataDir, stores, thread } = midMove();
    expect(launchStoreOf(stores).pendingReplies(SESSION).filter((item) => item.thread_id === thread)).toHaveLength(1);
    const far = farWakeStore(stores.first, createInboxFarWakes({ dataDir }), () => {}, stores);
    expect((far.store.pendingRepliesFor(new Set([SESSION])).get(SESSION) ?? []).filter((item) => item.thread_id === thread)).toHaveLength(1);
  });

  test("an agent's read_thread list and a folder's projects inside count it once", async () => {
    const { stores, thread, project } = midMove();
    const context = { store: stores.first, stores, baseUrl: () => "http://localhost:1/", findProjects: async (path: string) => ({ projects: path === project.root ? [project] : [], unresolved: false }), resolveProject: async () => project } as unknown as InboxMcpContext;
    const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
    const listed = await tools.read_thread!.handler({ project_path: project.root, agent_session: SESSION, asked_by: "anyone" }, {});
    expect((listed.structuredContent!.threads as { thread_id: string }[]).filter((row) => row.thread_id === thread)).toHaveLength(1);
    const inside = await tools.read_thread!.handler({ project_path: "/work", agent_session: SESSION, asked_by: "anyone" }, {});
    expect(inside.structuredContent!.projects_inside).toEqual([{ name: "fern-api", root: project.root, threads: 2 }]);
  });

  test("the launch store's launched roots say a launched thread caught mid-move once", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "plannotator-move-dedupe-launch-"));
    roots.push(dataDir);
    const stores = openInboxStores(dataDir);
    const project = stores.first.ensureProject({ name: "fern-api", root: "/work/fern-api" });
    const started = stores.first.startPersonThread({ project_id: project.id, body: "Fix the build.", to: { host: "codex", session: "launch:k1" }, idempotency_key: "k1", launch: { id: "k1", agent: "codex", session_ref: null, folder: "/work/fern-api", scratch: false, started_at: new Date().toISOString() } }).message;
    expect(() =>
      stores.moveThread(started.thread_id, WORK, {
        fault: (stage) => {
          if (stage === "copied") throw new Error("crash");
        },
      }),
    ).toThrow("crash");
    expect(stores.opened(WORK)!.launchedRoots().map((m) => m.id)).toEqual([started.id]);
    expect(launchStoreOf(stores).launchedRoots().filter((m) => m.id === started.id)).toHaveLength(1);
  });
});
