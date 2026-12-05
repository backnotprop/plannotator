import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { startInboxServer, type InboxServer } from "@plannotator/server/inbox";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { stubbedAgentClis } from "../../../tests/helpers/agent-cli-guard";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";

const entry = resolve(import.meta.dir, "index.ts");

let stubs: string[] = [];
const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

beforeAll(() => {
  stubs = stubHookDistHtml();
});
afterAll(() => removeStubbedHtml(stubs));
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const agents = stubbedAgentClis();

async function shim(dataDir: string, cwd: string, extra: Record<string, string>): Promise<Client> {
  const client = new Client({ name: "codex-mcp-client", version: "0.1.0" });
  const env = {
    ...agents.env,
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    TMPDIR: tmpdir(),
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
    PLANNOTATOR_DATA_DIR: dataDir,
    NO_BROWSER,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_ANON_PING: "1",
    PLANNOTATOR_INBOX_CONNECT: "0",
    PLANNOTATOR_UPDATE_CHECK: "0",
    ...extra,
  };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["run", entry, "inbox", "mcp"], cwd, env, stderr: "pipe" }));
  clients.push(client);
  return client;
}

describe("plannotator inbox mcp started with PLANNOTATOR_INBOX=off", () => {
  test("lists no tools and sends no instructions while the Inbox runs; without the setting the same Inbox lists its tools", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-start-off-shim-")));
    roots.push(root);
    const dataDir = join(root, "data");
    servers.push(await startInboxServer({ dataDir, binaryPath: null }));

    const off = await shim(dataDir, root, { PLANNOTATOR_INBOX: "off" });
    expect(off.getInstructions()).toBeUndefined();
    expect((await off.listTools()).tools).toEqual([]);

    const on = await shim(dataDir, root, {});
    expect(on.getInstructions()).toBeTruthy();
    expect((await on.listTools()).tools.map((tool) => tool.name)).toContain("send_message");
  }, 60_000);
});
