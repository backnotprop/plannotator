/**
 * read_thread given a reply's id as thread_id (agents pass the id their wake
 * showed, which is the reply's, not the thread's) reads that reply's thread
 * instead of answering thread_not_found.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { seedLongThread } from "../../tests/helpers/inbox-long-thread";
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

test("read_thread with a reply's id as thread_id reads the reply's thread, the reply in full", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-read-by-reply-")));
  roots.push(root);
  const project = join(root, "refunds");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const client = new Client({ name: "inbox-read-by-reply-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  // The agent's first message (the thread), the person's reply, the agent's second.
  const seeded = await seedLongThread({ client, port: server.port, project, rounds: 2 });
  const reply = seeded.messageIds[1]!;
  expect(reply).not.toBe(seeded.threadId);

  const read = (await client.callTool({ name: "read_thread", arguments: { thread_id: reply, agent_session: "ses_long" } })) as Result;
  expect(read.isError).toBeFalsy();
  expect(read.structuredContent.thread.thread_id).toBe(seeded.threadId);
  const shown = (read.structuredContent.thread.messages as { id: string }[]).map((m) => m.id);
  expect(shown).toContain(reply);

  // A thread_id this Inbox does not have is still not found.
  const missing = (await client.callTool({ name: "read_thread", arguments: { thread_id: "msg_01JZ8K3TQ4VW7Y9A2B5C6D8E0Z", agent_session: "ses_long" } })) as Result;
  expect(missing.isError).toBe(true);
  expect(missing.content[0]!.text).toStartWith("thread_not_found");
});
