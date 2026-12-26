/** The stdio bridge must satisfy the real Inbox's HTTP protocol checks. */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "@plannotator/server/inbox";
import { inboxNoAnswerText } from "@plannotator/shared/inbox/connection";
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

// An update restarts the Inbox under every agent's open `inbox mcp`: the same process reaches the new Inbox on its next
// message (no exit, so its host never re-runs the binary), and a send made once is stored once.
test("one bridge process outlives an Inbox restart and sends once on each side of it", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-shim-restart-"));
  roots.push(dataDir);
  markInboxTurnedOn(dataDir);
  let server = await startInboxServer({ dataDir });
  servers.push(server);
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const waiting = new Map<number, (reply: any) => void>();
  const ask = (id: number, method: string, params: object = {}) =>
    new Promise<any>((resolve) => {
      waiting.set(id, resolve);
      controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`));
    });
  let ended = false;
  const bridge = runInboxMcpShim({
    dataDir,
    cwd: dataDir,
    ensureRunning: async () => server.registry,
    input: new ReadableStream<Uint8Array>({ start: (value) => void (controller = value) }),
    write: (line) => {
      const reply = JSON.parse(line);
      waiting.get(reply.id)?.(reply);
    },
  }).finally(() => (ended = true));
  const clientInfo = { name: "codex-mcp-client", version: "test" };
  const send = (id: number, subject: string) => ask(id, "tools/call", { name: "send_message", arguments: { subject, body: subject, agent_name: "restart-proof" } });
  expect((await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo })).error).toBeUndefined();
  expect((await send(2, "before the restart")).result?.isError).toBeFalsy();
  const before = server.registry.serverSession;
  server.stop();
  servers.splice(servers.indexOf(server), 1);
  server = await startInboxServer({ dataDir });
  servers.push(server);
  expect(server.registry.serverSession).not.toBe(before);
  expect(ended).toBe(false);
  expect((await send(3, "after the restart")).result?.isError).toBeFalsy();
  const read = await ask(4, "tools/call", { name: "read_thread", arguments: {} });
  const subjects = (read.result?.structuredContent?.threads ?? []).map((thread: { subject: string }) => thread.subject).sort();
  expect(subjects).toEqual(["after the restart", "before the restart"]);
  expect(ended).toBe(false);
  controller.close();
  await bridge;
}, 30_000);

test.each(["closes in the middle of its answer", "never answers"])("an Inbox that %s: the call ends with an error", async (how) => {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-shim-ends-"));
  roots.push(dataDir);
  markInboxTurnedOn(dataDir);
  const inbox = createServer((_req, res) => {
    if (how === "never answers") return;
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write("event: message\n");
    setTimeout(() => res.destroy(), 50);
  });
  await new Promise<void>((done) => inbox.listen(0, "127.0.0.1", done));
  const port = (inbox.address() as AddressInfo).port;
  const said: any[] = [];
  try {
    await runInboxMcpShim({
      dataDir,
      cwd: dataDir,
      callTimeoutMs: 500,
      ensureRunning: async () => ({ port }) as Awaited<ReturnType<Parameters<typeof runInboxMcpShim>[0]["ensureRunning"]>>,
      input: new Response(`${JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "send_message", arguments: { body: "Hi" } } })}\n`).body!,
      write: (line) => void said.push(JSON.parse(line)),
    });
  } finally {
    inbox.closeAllConnections();
    inbox.close();
  }
  const key = /idempotency_key (call-[0-9a-f-]+)\./.exec(said[0]?.error?.message)?.[1] ?? null;
  expect(key).not.toBeNull();
  expect(said).toEqual([{ jsonrpc: "2.0", id: 5, error: expect.objectContaining({ message: inboxNoAnswerText(key) }) }]);
}, 10_000);

test("a message whose answer was lost, sent again with the key the error names, is one message", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "inbox-shim-again-"));
  roots.push(dataDir);
  markInboxTurnedOn(dataDir);
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  // The agent's side finds the Inbox only through the line between.
  const near = mkdtempSync(join(tmpdir(), "inbox-shim-near-"));
  roots.push(near);
  markInboxTurnedOn(near);
  let lose = true;
  // The Inbox takes the call, and the first answer never comes back.
  const between = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const answer = await fetch(`http://127.0.0.1:${server.registry.port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: Buffer.concat(chunks) });
    const text = await answer.text();
    if (lose) return void ((lose = false), res.destroy());
    res.writeHead(answer.status, { "Content-Type": answer.headers.get("content-type") ?? "application/json" });
    res.end(text);
  });
  await new Promise<void>((done) => between.listen(0, "127.0.0.1", done));
  const port = (between.address() as AddressInfo).port;
  const send = async (more: object) => {
    let said: any;
    await runInboxMcpShim({
      dataDir: near,
      cwd: near,
      hostSession: { host: "claude-code", session: "ses-again", name: "Claude Code" },
      ensureRunning: async () => ({ ...server.registry, port }),
      input: new Response(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: { body: "Once.", ...more } } })}\n`).body!,
      write: (line) => void (said = JSON.parse(line)),
    });
    return said;
  };
  try {
    const lost = await send({});
    const [, key] = /idempotency_key (call-[0-9a-f-]+)\./.exec(lost.error.message)!;
    const again = await send({ idempotency_key: key });
    expect(again.result.structuredContent.replayed).toBe(true);
  } finally {
    between.closeAllConnections();
    between.close();
  }
}, 20_000);
