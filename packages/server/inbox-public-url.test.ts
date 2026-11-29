/**
 * `inboxPublicUrl` / PLANNOTATOR_INBOX_PUBLIC_URL: the address the person
 * opens the Inbox at is the base of every link the Inbox hands to agents
 * (MCP tool results, the replies the bridge delivers), while the registry
 * and the Inbox's own URL keep the local address. Temp data dir.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { resolveInboxPublicUrl } from "@plannotator/shared/config";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const originalEnv = process.env.PLANNOTATOR_INBOX_PUBLIC_URL;
const originalDataDir = process.env.PLANNOTATOR_DATA_DIR;

afterEach(async () => {
  if (originalEnv === undefined) delete process.env.PLANNOTATOR_INBOX_PUBLIC_URL;
  else process.env.PLANNOTATOR_INBOX_PUBLIC_URL = originalEnv;
  if (originalDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = originalDataDir;
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const server of servers.splice(0)) await server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A scratch Inbox whose config.json holds `config`, with one git project. */
async function world(config: Record<string, unknown>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-public-url-")));
  roots.push(root);
  const project = join(root, "api");
  mkdirSync(project);
  Bun.spawnSync(["git", "init", "-q"], { cwd: project, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  const dataDir = join(root, "data");
  mkdirSync(dataDir);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify(config));
  // The Inbox reads config.json through the env even when given dataDir.
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  const client = new Client({ name: "inbox-public-url-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[]; structuredContent?: any };
    if (result.isError) throw new Error(result.content[0]!.text);
    return result.structuredContent;
  };
  return { server, project, dataDir, call };
}

test("with a public URL in config.json, agents get it in every link; the registry and the Inbox's URL keep the local one", async () => {
  delete process.env.PLANNOTATOR_INBOX_PUBLIC_URL;
  const { server, project, dataDir, call } = await world({ inboxPublicUrl: "https://inbox.example.com/plannotator" });
  const base = "https://inbox.example.com/plannotator/";

  expect(server.url).toBe(`http://localhost:${server.port}/`);
  expect(JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf8")).url).toBe(server.url);

  const common = { project_path: project, agent_session: "ses_a", agent_host: "claude-code", agent_name: "Claude Code" };
  const sent = await call("send_message", { ...common, body: "Which layout?\n\n:::question\nCards or a table?\n\n- [ ] Cards\n- [ ] A table\n:::" });
  expect(sent.url).toBe(`${base}#thread=${sent.thread_id}`);
  const read = await call("read_thread", { project_path: project, agent_session: "ses_a", thread_id: sent.thread_id });
  expect(read.url).toBe(`${base}#thread=${sent.thread_id}`);

  // The person's reply, as the bridge hands it to the session, links the public URL too.
  const health = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/health`)).json()) as { serverSession: string };
  const replied = await fetch(`http://127.0.0.1:${server.port}/api/inbox/messages/${sent.message_id}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${server.port}` },
    body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: "r1", words: "Cards." }),
  });
  expect(replied.status).toBe(200);
  const polled = (await (
    await fetch(`http://127.0.0.1:${server.port}/api/inbox/bridge/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: "ses_a", host: "claude-code", waitMs: 0 }),
    })
  ).json()) as { commands: { url: string }[] };
  expect(polled.commands).toHaveLength(1);
  expect(polled.commands[0]!.url).toBe(`${base}#thread=${sent.thread_id}`);
});

test("without a public URL, agents get the Inbox's local address", async () => {
  delete process.env.PLANNOTATOR_INBOX_PUBLIC_URL;
  const { server, project, call } = await world({});
  const sent = await call("send_message", { project_path: project, agent_session: "ses_a", agent_host: "claude-code", agent_name: "Claude Code", body: "Done." });
  expect(sent.url).toBe(`${server.url}#thread=${sent.thread_id}`);
});

test("the env var wins over config.json, an empty one turns it off, and a URL that is not a plain http(s) address is refused", () => {
  const config = { inboxPublicUrl: "https://inbox.example.com/sub/" };
  expect(resolveInboxPublicUrl(config, {})).toBe("https://inbox.example.com/sub/");
  expect(resolveInboxPublicUrl(config, { PLANNOTATOR_INBOX_PUBLIC_URL: "https://other.example.com" })).toBe("https://other.example.com/");
  expect(resolveInboxPublicUrl(config, { PLANNOTATOR_INBOX_PUBLIC_URL: "" })).toBeUndefined();
  expect(resolveInboxPublicUrl({}, { PLANNOTATOR_INBOX_PUBLIC_URL: "https://x.example.com/?a=1" })).toBeUndefined();
  expect(resolveInboxPublicUrl({}, { PLANNOTATOR_INBOX_PUBLIC_URL: "https://x.example.com/#top" })).toBeUndefined();
  expect(resolveInboxPublicUrl({}, { PLANNOTATOR_INBOX_PUBLIC_URL: "https://me:pw@x.example.com/" })).toBeUndefined();
  expect(resolveInboxPublicUrl({}, { PLANNOTATOR_INBOX_PUBLIC_URL: "ftp://x.example.com" })).toBeUndefined();
});
