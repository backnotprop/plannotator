import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_CARD_ACTION_ON } from "@plannotator/core/inbox-types";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Result = { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, any> };

test.if(INBOX_CARD_ACTION_ON)("the person sets a card's priority through the window's route; an agent's card calls never show it", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-level-")));
  roots.push(root);
  const folder = join(root, "app");
  mkdirSync(folder, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), phones: false, board: true });
  servers.push(server);
  const client = new Client({ name: "inbox-priority-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const agent = { project_path: folder, agent_session: "ses_a", agent_host: "claude-code", agent_name: "Claude Code" };
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Result;
  await call("send_message", { project_path: folder, agent_session: "ses_seed", body: "seed" });
  const made = await call("card", { ...agent, op: "create", title: "Pricing page" });
  const id = made.structuredContent.card.id as string;

  const post = (body: Record<string, unknown>) =>
    // The person's press in the window: its Origin and the page's session (a bare call is an agent's).
    fetch(`http://127.0.0.1:${server.port}/api/inbox/cards/${id}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${server.port}` }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const set = await post({ op: "priority", priority: "urgent" });
  expect(set.status).toBe(200);
  expect(((await set.json()) as { card: { priority: string } }).card.priority).toBe("urgent");
  expect((await post({ op: "priority", priority: "soon" })).status).toBe(422);
  expect((await post({ op: "priority" })).status).toBe(422);

  const sneaky = await call("card", { ...agent, op: "say", card_id: id, say: "low now", priority: "low" });
  expect(server.store.card(id)!.priority).toBe("urgent");
  if (sneaky.isError) expect(server.store.card(id)!.said).toBeNull();
  const said = await call("card", { ...agent, op: "say", card_id: id, say: "copy is in" });
  const listed = await call("card", { ...agent, op: "list" });
  for (const result of [said, listed]) {
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.structuredContent)).not.toContain("priority");
    expect(JSON.stringify(result.content)).not.toMatch(/urgent|priority/i);
  }
  expect(server.store.card(id)!.priority).toBe("urgent");
});
