/**
 * resolve_message's `done`, the agent's side, through the MCP handlers (no server): an agent marks its thread done
 * (by "agent", not archived), "false" takes the mark back, and `done` with `resolved` is refused with nothing changed.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxMcpServer, type InboxMcpContext } from "./inbox-mcp";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Result = { content: { text: string }[]; isError?: boolean };
type Tool = { handler: (input: Record<string, unknown>, ctx: unknown) => Promise<Result> };

function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-mcp-done-")));
  roots.push(root);
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "harbor", root: join(root, "harbor") });
  const context = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => project, farThreadMachine: () => null } as unknown as InboxMcpContext;
  const tools = (createInboxMcpServer(context) as unknown as { _registeredTools: Record<string, Tool> })._registeredTools;
  const call = (name: string, input: Record<string, unknown>) => tools[name]!.handler({ project_path: project.root, agent_session: "ses_a", agent_host: "claude-code", ...input }, {});
  return { store, call };
}

test("an agent marks its thread done, not archived, and takes the mark back", async () => {
  const w = world();
  const sent = (await w.call("send_message", { subject: "Dock lights", body: "The winter schedule is in." })) as Result & { structuredContent: { thread_id: string } };
  const id = sent.structuredContent.thread_id;
  const done = await w.call("resolve_message", { message_id: id, done: true });
  expect(done.isError).toBeUndefined();
  expect(w.store.doneMarks().get(id)).toMatchObject({ done: true, by: "agent" });
  expect(w.store.message(id)!.resolved_at).toBeNull();
  await w.call("resolve_message", { message_id: id, done: false });
  expect(w.store.doneMarks().get(id)).toMatchObject({ done: false, by: "agent" });
});

test("done with resolved is refused and changes nothing", async () => {
  const w = world();
  const sent = (await w.call("send_message", { subject: "Dock lights", body: "The winter schedule is in." })) as Result & { structuredContent: { thread_id: string } };
  const id = sent.structuredContent.thread_id;
  const refused = await w.call("resolve_message", { message_id: id, done: true, resolved: true });
  expect(refused.isError).toBe(true);
  expect(w.store.doneMarks().has(id)).toBe(false);
  expect(w.store.message(id)!.resolved_at).toBeNull();
});
