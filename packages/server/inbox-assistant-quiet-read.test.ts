/**
 * The Inbox assistant's own reads (its run's session, `quietReaders` in inbox-mcp.ts) change nothing in the person's
 * Inbox: no "saw it" on a 👍, no reply read or settled, no row moving. Another session's same read does, which is what
 * makes the check mean something. No Inbox is started: the MCP server is built, never served.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const roots: string[] = [];
// Anything keyed under the data folder goes to a sandbox one, never the real one.
let savedDataDir: string | undefined;
let dataDir = "";
beforeAll(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-assistant-quiet-data-")));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
});
afterAll(() => {
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const ASSISTANT = "run-assistant";

/** A thread whose agent has ended: the person replied and gave its message a 👍, settled; nobody has read either yet. */
async function stage(quiet: boolean) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-assistant-quiet-")));
  roots.push(root);
  const projectRoot = join(root, "harbor");
  mkdirSync(projectRoot, { recursive: true });
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "harbor", root: projectRoot });
  const context = {
    store,
    baseUrl: () => "http://localhost:1/",
    resolveProject: async () => project,
    ...(quiet ? { quietReaders: () => new Set([ASSISTANT]) } : {}),
  } as unknown as InboxMcpContext;
  const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  const sent = await tools.send_message!.handler({ project_path: projectRoot, agent_session: "ses_builder", agent_host: "claude-code", agent_name: "Builder", subject: "Checkout flake", body: "Fixed the iframe wait." }, {});
  const threadId = String(sent.structuredContent!.thread_id);
  const asked = String(sent.structuredContent!.message_id);
  store.sendReply(threadId, { words: "Thanks, watch two more runs.", idempotency_key: "reply-1" });
  store.ackMessage(asked, true);
  store.settleAcks(-1);
  return { store, tools, threadId, projectRoot };
}

const snapshot = (store: InboxStore, threadId: string) => JSON.stringify({ thread: store.thread(threadId), row: store.listRow(threadId) });

describe("the Inbox assistant's reads", () => {
  for (const format of [undefined, "full"] as const) {
    test(`read_thread${format ? " (full)" : ""} by the assistant's session moves nothing; the same read by another session does`, async () => {
      const read = (s: Awaited<ReturnType<typeof stage>>) => s.tools.read_thread!.handler({ thread_id: s.threadId, agent_session: ASSISTANT, agent_host: "claude-code", ...(format ? { format } : {}) }, {});

      const quiet = await stage(true);
      const before = snapshot(quiet.store, quiet.threadId);
      const shown = await read(quiet);
      expect(shown.isError).toBeUndefined();
      expect(JSON.stringify(shown)).toContain("Thanks, watch two more runs.");
      expect(snapshot(quiet.store, quiet.threadId)).toBe(before);
      // Listing the project's threads moves nothing either.
      expect((await quiet.tools.read_thread!.handler({ project_path: quiet.projectRoot, agent_session: ASSISTANT, asked_by: "anyone" }, {})).isError).toBeUndefined();
      expect(snapshot(quiet.store, quiet.threadId)).toBe(before);

      const loud = await stage(false);
      const was = snapshot(loud.store, loud.threadId);
      await read(loud);
      expect(snapshot(loud.store, loud.threadId)).not.toBe(was);
    });
  }
});
