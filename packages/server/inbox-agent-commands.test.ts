/**
 * Agent commands (INBOX_COMMANDS_POLL_FIELD): a `run` command the person picks goes only to a connection that lists it,
 * comes back as the session's "Ran /<name>" message, and is refused at Send when the session can't run it. The names
 * here are made up: the Inbox routes whatever a connection reports. The connection is plain HTTP with the registry's token.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxMessage, InboxThread } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_COMMANDS_WANTED_FIELD, parseInboxBridgeCommands, type InboxAgentCommand } from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const RUN: InboxAgentCommand = { name: "frobnicate", description: "Prints the frob table.", kind: "run" };
const SKILL: InboxAgentCommand = { name: "tidy-up", description: "A bundled skill.", kind: "skill" };

/** The Inbox, session `ses-a` live with `commands`, and one message from it to reply to. */
async function world(commands: InboxAgentCommand[] | undefined) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-commands-")));
  roots.push(root);
  const project = join(root, "shop");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), autoSendSweepMs: 40 });
  servers.push(server);
  const client = new Client({ name: "inbox-commands-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const fields = commands ? { commands } : {};
  await poll(server, project, fields);
  const result = (await client.callTool({ name: "send_message", arguments: { project_path: project, body: "Done with the first pass.", agent_session: "ses-a", agent_host: "claude-code" } })) as {
    structuredContent: { thread_id: string; message_id: string };
  };
  return { server, project, sent: result.structuredContent };
}

const base = (server: InboxServer) => `http://127.0.0.1:${server.port}`;

async function bridge(server: InboxServer, path: string, body: Record<string, unknown>) {
  return fetch(`${base(server)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify({ session: "ses-a", host: "claude-code", ...body }),
  });
}

async function poll(server: InboxServer, project: string, fields: Record<string, unknown> = {}) {
  const response = await bridge(server, INBOX_BRIDGE_POLL_PATH, { waitMs: 0, project_path: project, started_at: Date.now(), busy: false, tags: true, ...fields });
  expect(response.status).toBe(200);
  const text = await response.text();
  return { commands: parseInboxBridgeCommands(text), wanted: (JSON.parse(text) as Record<string, unknown>)[INBOX_COMMANDS_WANTED_FIELD] === true };
}

function reply(server: InboxServer, messageId: string, body: Record<string, unknown>) {
  return fetch(`${base(server)}/api/inbox/messages/${messageId}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: "k1", questions: [], ...body }),
  });
}

const thread = async (server: InboxServer, id: string) => ((await (await fetch(`${base(server)}/api/inbox/threads/${id}`)).json()) as { thread: InboxThread }).thread;
const resultOf = (messages: InboxMessage[]) => messages.find((message) => message.command_result);

test("a run command goes to the connection that lists it, and its output comes back as the session's message", async () => {
  const { server, project, sent } = await world([RUN, SKILL]);
  const sentReply = await reply(server, sent.message_id, { words: "/frobnicate wide", command: { name: "frobnicate", args: "wide" } });
  expect(sentReply.status).toBe(200);
  const { reply: written } = (await sentReply.json()) as { reply: InboxMessage };

  const handed = (await poll(server, project)).commands;
  expect(handed.map((command) => ({ id: command.id, command: command.command, now: command.now }))).toEqual([{ id: written.id, command: { name: "frobnicate", args: "wide" }, now: undefined }]);

  const output = await bridge(server, INBOX_BRIDGE_EVENT_PATH, { type: "command_output", id: written.id, ok: true, text: "frob | 12" });
  expect(output.status).toBe(200);
  // A second report of the same run writes nothing more.
  await bridge(server, INBOX_BRIDGE_EVENT_PATH, { type: "command_output", id: written.id, ok: true, text: "frob | 13" });

  const messages = (await thread(server, sent.thread_id)).messages;
  expect(messages.filter((message) => message.command_result).map((message) => ({ body: message.body, result: message.command_result, author: message.author.kind === "agent" ? message.author.session : null }))).toEqual([
    { body: "frob | 12", result: { name: "frobnicate", reply: written.id, ok: true }, author: "ses-a" },
  ]);
  expect((await poll(server, project)).commands).toEqual([]);
});

test.each<{ name: string; commands: InboxAgentCommand[] | undefined; picked: string }>([
  { name: "a session that lists no commands", commands: undefined, picked: "frobnicate" },
  { name: "a name the session doesn't list", commands: [RUN], picked: "defrobnicate" },
  { name: "a name the session lists as a skill", commands: [RUN, SKILL], picked: "tidy-up" },
])("Send refuses $name and writes nothing", async ({ commands, picked }) => {
  const { server, sent } = await world(commands);
  const before = (await thread(server, sent.thread_id)).messages.length;
  const response = await reply(server, sent.message_id, { words: `/${picked}`, command: { name: picked, args: "" } });
  expect(response.status).toBe(409);
  expect(((await response.json()) as { code: string }).code).toBe("command_unavailable");
  expect((await thread(server, sent.thread_id)).messages.length).toBe(before);
});

test("the Inbox asks for the list until a connection sends one, and keeps it across polls without it", async () => {
  const { server, project, sent } = await world(undefined);
  expect((await poll(server, project)).wanted).toBe(true);
  expect((await poll(server, project, { commands: [RUN] })).wanted).toBe(false);
  expect((await poll(server, project)).wanted).toBe(false);
  expect((await reply(server, sent.message_id, { words: "/frobnicate", command: { name: "frobnicate", args: "" } })).status).toBe(200);
});

test("a command the session drops before it takes the reply is answered with a failure and settled", async () => {
  const { server, project, sent } = await world([RUN]);
  expect((await reply(server, sent.message_id, { words: "/frobnicate", command: { name: "frobnicate", args: "" } })).status).toBe(200);
  const { commands } = await poll(server, project, { commands: [SKILL] });
  expect(commands).toEqual([]);
  let result: InboxMessage | undefined;
  for (let i = 0; i < 50 && !result; i++) {
    await Bun.sleep(40);
    result = resultOf((await thread(server, sent.thread_id)).messages);
  }
  expect(result?.command_result).toMatchObject({ name: "frobnicate", ok: false });
  expect((await poll(server, project, { commands: [RUN] })).commands).toEqual([]);
});
