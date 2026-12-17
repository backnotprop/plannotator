/**
 * Send later through a real Inbox: the person's scheduled reply is nowhere an agent can read before its time, then
 * goes once through the reply route itself (the in-process Send), and a bare call's words wait for the person's OK.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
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

test("a scheduled reply: unseen by the agent until its time, then sent once as the person's reply", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-later-")));
  roots.push(root);
  const folder = join(root, "harbor");
  mkdirSync(folder, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), phones: false });
  servers.push(server);
  const client = new Client({ name: "inbox-later-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Result;
  const asked = await call("send_message", { project_path: folder, agent_session: "ses_fern", body: "Should I bump the API version?" });
  const messageId = asked.structuredContent.message_id as string;
  const threadId = (asked.structuredContent.thread_id as string) ?? messageId;
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: Record<string, unknown>, window = true) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(window ? { Origin: base } : {}) }, body: JSON.stringify({ ...(window ? { serverSession: server.serverSession } : {}), ...body }) });

  const words = "Yes, bump it to v3 tomorrow.";
  const made = await post("/api/inbox/later", { kind: "reply", message_id: messageId, send_at: new Date(Date.now() + 1500).toISOString(), request: { words, questions: [], idempotency_key: "window-key" } });
  expect(made.status).toBe(200);
  const { later } = (await made.json()) as { later: { id: string; state: string } };
  expect(later.state).toBe("waiting");

  // A bare call is a command's: its words wait for the person's OK and never go by themselves.
  const bare = await post("/api/inbox/later", { kind: "reply", message_id: messageId, send_at: new Date(Date.now() + 1000).toISOString(), request: { words: "Sneaky", questions: [] }, by: "Bob Tully" }, false);
  expect(((await bare.json()) as { later: { needs_ok?: boolean } }).later.needs_ok).toBe(true);
  expect((await post(`/api/inbox/later/${((await (await fetch(`${base}/api/inbox/later`)).json()) as { later: { id: string; needs_ok?: boolean }[] }).later.find((l) => l.needs_ok)!.id}`, { op: "ok" }, false)).status).toBe(403);

  // Before its time: not in the thread, not in the agent's read.
  const before = await call("read_thread", { thread_id: threadId, agent_session: "ses_fern", project_path: folder });
  expect(JSON.stringify(before)).not.toContain("bump it to v3");
  expect(server.store.thread(threadId)!.messages.some((m) => m.body.includes("v3"))).toBe(false);

  await Bun.sleep(3500);
  const seen = ((await (await fetch(`${base}/api/inbox/later/${later.id}`)).json()) as { later: unknown }).later;
  expect(JSON.stringify(seen)).toContain('"state":"sent"');
  const sent = server.store.thread(threadId)!.messages.filter((m) => m.author.kind === "person");
  expect(sent.map((m) => m.body)).toEqual([words]);
  const row = ((await (await fetch(`${base}/api/inbox/later/${later.id}`)).json()) as { later: { state: string; sent?: { message_id: string } } }).later;
  expect(row.state).toBe("sent");
  expect(row.sent?.message_id).toBe(sent[0]!.id);
  // Sending it again (a retry, a second check) answers the same message: still one.
  expect((await post(`/api/inbox/later/${later.id}`, { op: "send_now" })).status).toBe(409);
  expect(server.store.thread(threadId)!.messages.filter((m) => m.body === words)).toHaveLength(1);
  expect(server.store.thread(threadId)!.messages.some((m) => m.body === "Sneaky")).toBe(false);
});
