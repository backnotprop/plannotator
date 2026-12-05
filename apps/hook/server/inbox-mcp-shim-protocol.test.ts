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
