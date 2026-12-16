/**
 * Only the person approves a file the agent asked about, through the reply route's real door: the window's own call
 * (its Origin and this run's serverSession) is taken; a bare local call (an agent's curl, the CLI) is refused and
 * writes nothing; a file changed since the window drew it is refused with the person's words. The verdict reaches
 * the agent as the person's reply. Starts an Inbox in a temp data dir (CI runs it); no real agent, no network.
 *
 * What regresses if this fails: an agent approves its own spec, or a yes lands on bytes the person never read.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BRIDGE_POLL_PATH, parseInboxBridgeCommands } from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
let savedDataDir: string | undefined;
beforeEach(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
});
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const base = (server: InboxServer) => `http://127.0.0.1:${server.port}`;

async function poll(server: InboxServer, session: string, project: string) {
  const response = await fetch(`${base(server)}${INBOX_BRIDGE_POLL_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify({ session, host: "claude-code", waitMs: 0, project_path: project, started_at: Date.now(), busy: false, tags: true }),
  });
  expect(response.status).toBe(200);
  return parseInboxBridgeCommands(await response.text());
}

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-approval-route-")));
  roots.push(root);
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
  const project = join(root, "harbor");
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, "billing-retry-spec.md"), "# Billing retry spec\n");
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const client = new Client({ name: "inbox-approval-route-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base(server)}/mcp`)));
  clients.push(client);
  await poll(server, "ses-a", project);
  const result = (await client.callTool({ name: "send_message", arguments: { project_path: project, body: "The spec is ready.", approval: "billing-retry-spec.md", agent_session: "ses-a", agent_host: "claude-code" } })) as { structuredContent: { thread_id: string; message_id: string; attachments: { id: string }[] } };
  const sent = result.structuredContent;
  const reply = (body: Record<string, unknown>, window: boolean) =>
    fetch(`${base(server)}/api/inbox/messages/${sent.message_id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(window ? { Origin: base(server), "Sec-Fetch-Site": "same-origin" } : {}) },
      body: JSON.stringify({ ...(window ? { serverSession: server.serverSession } : {}), questions: [], ...body }),
    });
  const verdict = (digest: string, key: string, window = true) =>
    reply({ idempotency_key: key, words: "I approved billing-retry-spec.md.", attachment_verdict: { attachment_id: sent.attachments[0]!.id, sha256: digest, verdict: "approved" } }, window);
  const thread = async () => (await (await fetch(`${base(server)}/api/inbox/threads/${sent.thread_id}`)).json()) as { thread: { messages: { attachment_verdict?: unknown; body: string }[] } };
  return { server, project, sent, verdict, thread };
}

test("a bare local call cannot approve; the window can, and the agent gets the verdict as the person's reply", async () => {
  const w = await world();
  const outside = await w.verdict(sha("# Billing retry spec\n"), "outside", false);
  expect(outside.status).toBe(403);
  expect(((await outside.json()) as { code: string }).code).toBe("window_only");
  expect((await w.thread()).thread.messages).toHaveLength(1);

  const inside = await w.verdict(sha("# Billing retry spec\n"), "inside");
  expect(inside.status).toBe(200);
  const messages = (await w.thread()).thread.messages;
  expect(messages.at(-1)!.attachment_verdict).toMatchObject({ verdict: "approved", sha256: sha("# Billing retry spec\n") });
  const delivered = await poll(w.server, "ses-a", w.project);
  expect(delivered.some((command) => command.body.includes("I approved billing-retry-spec.md."))).toBe(true);
});

test("Approve on bytes that are not the file's is refused with the person's words, and nothing is written", async () => {
  const w = await world();
  writeFileSync(join(w.project, "billing-retry-spec.md"), "# Billing retry spec\n\nFive tries.\n");
  const stale = await w.verdict(sha("# An older draft\n"), "stale");
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: "attachment_version_changed", error: "The file changed since you opened it. Read this version, then approve." });
  expect((await w.thread()).thread.messages).toHaveLength(1);
  // The version the window draws now is taken.
  expect((await w.verdict(sha("# Billing retry spec\n\nFive tries.\n"), "fresh")).status).toBe(200);
});
