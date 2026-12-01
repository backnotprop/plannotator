/**
 * Multiple Inboxes: an agent's call about one thread runs on that thread's own Inbox.
 *
 * The failures this guards: a reply_to, a read_thread or a resolve_message naming a thread in a second Inbox
 * answered "not found" (or went to another computer), or wrote into the first Inbox's store; and a new thread
 * leaving the first Inbox before placement exists.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";

type Result = { content: { text: string }[]; isError?: boolean; structuredContent?: Record<string, any> };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const WORK = `box_01KWRK${"0".repeat(20)}`;

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-mcp-stores-")));
  roots.push(root);
  const projectRoot = join(root, "harbor");
  mkdirSync(projectRoot, { recursive: true });
  const stores = openInboxStores(join(root, "data"));
  const project = stores.first.ensureProject({ name: "harbor", root: projectRoot });
  const work = stores.of(WORK);
  const workProject = work.ensureProject({ name: "harbor", root: projectRoot });
  const context = { store: stores.first, stores, baseUrl: () => "http://localhost:1/", resolveProject: async () => project } as unknown as InboxMcpContext;
  const tools = () => (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  // A thread the agent started that the person moved into Work (written there directly: there is no move yet).
  const asked = work.sendMessage({ project_id: workProject.id, author: { kind: "agent", host: "claude-code", session: "ses_harbor", name: "Builder" }, subject: "Retry order", body: "Backoff or fixed?" }).message;
  work.sendReply(asked.id, { words: "Backoff, capped at a minute.", idempotency_key: "r1" });
  return { stores, work, project, projectRoot, tools, asked };
}

test("read_thread, a reply_to and resolve_message reach a thread in a second Inbox and write only there", async () => {
  const w = world();
  const firstBefore = w.stores.first.changesSince(0).length;

  const read = await w.tools().read_thread!.handler({ thread_id: w.asked.id, agent_session: "ses_harbor" }, {});
  expect(read.isError).toBeUndefined();
  expect(read.content[0]!.text).toContain("Backoff, capped at a minute.");

  const sent = await w.tools().send_message!.handler({ reply_to: w.asked.id, body: "Going with backoff.", project_path: w.projectRoot, agent_session: "ses_harbor", agent_host: "claude-code" }, {});
  expect(sent.isError).toBeUndefined();
  expect(sent.structuredContent!.thread_id).toBe(w.asked.id);
  expect(w.work.message(String(sent.structuredContent!.message_id))?.body).toBe("Going with backoff.");

  const resolved = await w.tools().resolve_message!.handler({ message_id: String(sent.structuredContent!.message_id) }, {});
  expect(resolved.isError).toBeUndefined();
  expect(w.work.message(w.asked.id)?.resolved_at).not.toBeNull();
  // Nothing of it was written in the first Inbox.
  expect(w.stores.first.changesSince(0).length).toBe(firstBefore);
});

test("a new thread still starts in the first Inbox (placement is a later step)", async () => {
  const w = world();
  const sent = await w.tools().send_message!.handler({ subject: "Deploy window", body: "Friday or Monday?", project_path: w.projectRoot, agent_session: "ses_new", agent_host: "claude-code" }, {});
  expect(sent.isError).toBeUndefined();
  expect(w.stores.first.message(String(sent.structuredContent!.message_id))).not.toBeNull();
  expect(w.work.message(String(sent.structuredContent!.message_id))).toBeNull();
});
