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

test.if(INBOX_CARD_ACTION_ON)("a New card made with a priority carries it in its first line, replays under its key, and a bad priority makes no card", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-level-")));
  roots.push(root);
  const folder = join(root, "app");
  mkdirSync(folder, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), phones: false, board: true });
  servers.push(server);
  const client = new Client({ name: "inbox-priority-create-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const agent = { project_path: folder, agent_session: "ses_a", agent_host: "claude-code", agent_name: "Claude Code" };
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Result;
  await call("send_message", { project_path: folder, agent_session: "ses_seed", body: "seed" });
  const anchor = await call("card", { ...agent, op: "create", title: "Pricing page" });
  const project = anchor.structuredContent.card.project_id as string;

  const create = (body: Record<string, unknown>) =>
    fetch(`http://127.0.0.1:${server.port}/api/inbox/cards`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const made = await create({ project, title: "Pricing page", column: "backlog", priority: "high", idempotency_key: "pricing-key" });
  expect(made.status).toBe(200);
  const card = ((await made.json()) as { card: { id: string; priority: string } }).card;
  expect(card.priority).toBe("high");
  // Part of the create: the card's history has no separate priority line.
  expect(server.store.cardHistory(card.id).filter((entry) => entry.kind === "priority")).toEqual([]);
  const replay = await create({ project, title: "Pricing page", column: "backlog", priority: "high", idempotency_key: "pricing-key" });
  expect(((await replay.json()) as { replayed: boolean }).replayed).toBe(true);
  expect(server.store.card(card.id)!.priority).toBe("high");
  // A bad priority is refused before anything is written: its key stays free, so a good create makes the card.
  expect((await create({ project, title: "Bad priority", column: "backlog", priority: "critical", idempotency_key: "bad-key" })).status).toBe(422);
  const good = await create({ project, title: "Bad priority", column: "backlog", priority: "low", idempotency_key: "bad-key" });
  expect(good.status).toBe(200);
  const goodCard = ((await good.json()) as { card: { id: string; priority: string }; replayed: boolean }).card;
  expect(((await (await create({ project, title: "Bad priority", column: "backlog", priority: "low", idempotency_key: "bad-key" })).json()) as { replayed: boolean }).replayed).toBe(true);
  expect(goodCard.priority).toBe("low");
});
