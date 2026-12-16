/** The stdio bridge must satisfy the real Inbox's HTTP protocol checks. */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "@plannotator/server/inbox";
import { markInboxTurnedOn } from "@plannotator/shared/inbox/turned-on";
import { runInboxMcpShim } from "./inbox-mcp-shim";

const servers: InboxServer[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test.each(["2026-07-28", "2025-06-18"])("%s handshakes, lists tools and reads threads through stdio", async (version) => {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-shim-protocol-"));
  roots.push(dataDir);
  markInboxTurnedOn(dataDir);
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  const modern = version === "2026-07-28";
  const clientInfo = { name: "codex-mcp-client", version: "test" };
  const meta = {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": clientInfo,
  };
  const messages = [
    { jsonrpc: "2.0", id: 1, method: modern ? "server/discover" : "initialize", params: modern ? { _meta: meta } : { protocolVersion: version, capabilities: {}, clientInfo } },
    { jsonrpc: "2.0", id: 2, method: "tools/list", params: modern ? { _meta: meta } : {} },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "read_thread", arguments: {}, ...(modern ? { _meta: meta } : {}) } },
  ];
  const replies: {
    id: number;
    error?: unknown;
    result?: {
      supportedVersions?: string[];
      protocolVersion?: string;
      tools?: { name: string }[];
      isError?: boolean;
      structuredContent?: { threads: unknown[] };
    };
  }[] = [];
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const enqueue = (index: number) => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(messages[index])}\n`));
  await runInboxMcpShim({
    dataDir,
    cwd: dataDir,
    ensureRunning: async () => server.registry,
    input: new ReadableStream<Uint8Array>({ start(value) { controller = value; enqueue(0); } }),
    write(line) {
      replies.push(JSON.parse(line));
      if (replies.length < messages.length) enqueue(replies.length);
      else controller.close();
    },
  });
  expect(replies).toHaveLength(3);
  for (const reply of replies) expect(reply.error).toBeUndefined();
  if (modern) expect(replies[0]!.result?.supportedVersions).toContain(version);
  else expect(replies[0]!.result?.protocolVersion).toBe(version);
  expect(replies[1]!.result?.tools?.map((tool) => tool.name)).toContain("read_thread");
  expect(replies[2]!.result?.isError).toBeFalsy();
  expect(replies[2]!.result?.structuredContent?.threads).toEqual([]);
});

// Claude Code 2.1.347 asks for updates when the server says it has some, and holds its first message until that is
// answered, up to about 27 seconds. Asked anyway, as an Inbox still running from before this fix makes it: told no.
test.each([false, true])("an agent that waits for its updates before it starts is ready at once (asks although there are none: %p)", async (asksAnyway) => {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-shim-updates-"));
  roots.push(dataDir);
  markInboxTurnedOn(dataDir);
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "claude-code", version: "test" } };
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const waiting = new Map<number, (reply: any) => void>();
  const ask = (id: number, method: string, params: object = {}) =>
    new Promise<any>((resolve) => {
      waiting.set(id, resolve);
      controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta } })}\n`));
    });
  const bridge = runInboxMcpShim({
    dataDir,
    cwd: dataDir,
    ensureRunning: async () => server.registry,
    input: new ReadableStream<Uint8Array>({ start: (value) => void (controller = value) }),
    write: (line) => {
      const reply = JSON.parse(line);
      waiting.get(reply.id)?.(reply);
    },
  });
  const began = Date.now();
  const offers = (await ask(1, "server/discover")).result.capabilities;
  const tools = ask(2, "tools/list");
  if (asksAnyway || offers.tools?.listChanged) await Promise.race([ask(3, "subscriptions/listen", { notifications: { toolsListChanged: true } }), Bun.sleep(27_000)]);
  expect((await tools).result.tools.length).toBeGreaterThan(5);
  expect(Date.now() - began).toBeLessThan(5_000);
  expect(offers.tools?.listChanged ?? false).toBe(false);
  controller.close();
  await bridge;
}, 40_000);
