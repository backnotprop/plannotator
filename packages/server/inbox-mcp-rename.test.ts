/**
 * `rename_thread` through the real MCP server on a running Inbox: an agent renames an existing thread and/or updates
 * its one-line subject, previous names keep routing to the same thread, conflicts with other open threads are refused
 * (`thread_name_taken`), no-op updates stay idempotent, and replay from disk preserves both routing and subject.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { startInboxServer, type InboxServer } from "./inbox";
import { createAgentEnvironmentFor } from "./inbox-agents";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const restoreEnv: (() => void)[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const restore of restoreEnv.splice(0).reverse()) restore();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setEnv(name: string, value: string | undefined): void {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  restoreEnv.push(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

async function world(existingRoot?: string) {
  const root = existingRoot ?? realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-mcp-rename-")));
  if (!existingRoot) roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  setEnv("PLANNOTATOR_UPDATE_CHECK", undefined);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ updateCheck: false }));
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const harbor = join(root, "harbor");
  mkdirSync(harbor, { recursive: true });

  const server = await startInboxServer({
    dataDir,
    binaryPath: null,
    phones: false,
    agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: {} }),
  });
  servers.push(server);

  const client = new Client({ name: "inbox-mcp-rename-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);

  const send = async (args: Record<string, unknown>): Promise<Record<string, any>> => {
    const result = (await client.callTool({
      name: "send_message",
      arguments: { project_path: harbor, agent_session: "ses_a", agent_host: "claude-code", subject: "Harbor", ...args },
    })) as { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, any> };
    if (result.isError) throw new Error(result.content[0]!.text);
    return result.structuredContent;
  };

  const rename = async (args: Record<string, unknown>) =>
    (await client.callTool({
      name: "rename_thread",
      arguments: { agent_session: "ses_a", agent_host: "claude-code", ...args },
    })) as { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, any> };

  return { root, server, client, base: `http://127.0.0.1:${server.port}`, send, rename };
}

describe("rename_thread MCP tool", () => {
  test("renames a thread and updates its subject, keeps old names routable, and survives restart", async () => {
    const w = await world();
    const sent = await w.send({ thread: "Harbor rollback notes", subject: "Scope: rollback order", body: "Step 3 goes before step 2." });

    const renamed = await w.rename({
      thread_id: sent.thread_id,
      name: "  Rollback drill ",
      subject: "  Scope: Friday rollback drill  ",
    });
    expect(renamed.isError).not.toBe(true);
    expect(renamed.structuredContent).toEqual({
      thread_id: sent.thread_id,
      thread_name: "Rollback drill",
      subject: "Scope: Friday rollback drill",
    });

    const read = (await w.client.callTool({ name: "read_thread", arguments: { thread_id: sent.thread_id } })) as { content: { text: string }[] };
    expect(read.content[0]!.text).toContain("Name: Rollback drill");
    expect(read.content[0]!.text).toContain("Scope: Friday rollback drill");

    // Both old and new names route to the same thread.
    const oldNameSend = await w.send({ thread: "Harbor rollback notes", body: "Still using old name." });
    const newNameSend = await w.send({ thread: "Rollback drill", agent_session: "ses_b", body: "Using new name." });
    expect([oldNameSend.thread_id, newNameSend.thread_id]).toEqual([sent.thread_id, sent.thread_id]);

    // Restart server from the same data dir and verify replay preserves name, subject, and routing.
    await w.client.close();
    w.server.stop();
    const w2 = await world(w.root);
    const afterRestart = w2.server.store.message(sent.thread_id)!;
    expect(afterRestart.thread_name).toBe("Rollback drill");
    expect(afterRestart.subject).toBe("Scope: Friday rollback drill");
    const afterRestartOld = await w2.send({ thread: "Harbor rollback notes", body: "After restart old name." });
    const afterRestartNew = await w2.send({ thread: "Rollback drill", body: "After restart new name." });
    expect([afterRestartOld.thread_id, afterRestartNew.thread_id]).toEqual([sent.thread_id, sent.thread_id]);
  });

  test("updates subject alone, accepts a reply message_id, and treats identical values as a no-op", async () => {
    const w = await world();
    const first = await w.send({ thread: "Release lane", subject: "Initial scope", body: "Starting." });
    const reply = await w.send({ reply_to: first.message_id, body: "Progress update." });

    const subjectOnly = await w.rename({ thread_id: reply.message_id, subject: "Updated scope: canary rollout" });
    expect(subjectOnly.isError).not.toBe(true);
    expect(subjectOnly.structuredContent).toEqual({
      thread_id: first.thread_id,
      thread_name: "Release lane",
      subject: "Updated scope: canary rollout",
    });

    const noop = await w.rename({ thread_id: first.thread_id, name: "Release lane", subject: "Updated scope: canary rollout" });
    expect(noop.isError).not.toBe(true);
    expect(noop.content[0]!.text).toContain("unchanged");
  });

  test("refuses missing fields, invalid names or subjects, missing threads, and taken names", async () => {
    const w = await world();
    const a = await w.send({ thread: "Alpha lane", subject: "Alpha", body: "A." });
    const b = await w.send({ thread: "Beta lane", agent_session: "ses_b", subject: "Beta", body: "B." });

    expect((await w.rename({ thread_id: a.thread_id })).isError).toBe(true);
    expect((await w.rename({ thread_id: a.thread_id, name: "   " })).isError).toBe(true);
    expect((await w.rename({ thread_id: a.thread_id, name: "two\nlines" })).isError).toBe(true);
    expect((await w.rename({ thread_id: a.thread_id, subject: "   " })).isError).toBe(true);
    expect((await w.rename({ thread_id: a.thread_id, subject: "two\nlines" })).isError).toBe(true);
    expect((await w.rename({ thread_id: "msg_01M8MZMFB6QGC79A3JXQPM1BAD", name: "Gamma" })).isError).toBe(true);

    // Active name of another open thread is refused.
    const taken = await w.rename({ thread_id: a.thread_id, name: "beta LANE" });
    expect(taken.isError).toBe(true);
    expect(taken.content[0]!.text).toContain("thread_name_taken");

    // Previous alias of another renamed open thread is also refused.
    await w.rename({ thread_id: b.thread_id, name: "Beta v2" });
    const aliasTaken = await w.rename({ thread_id: a.thread_id, name: "Beta lane" });
    expect(aliasTaken.isError).toBe(true);
    expect(aliasTaken.content[0]!.text).toContain("thread_name_taken");
  });
});
