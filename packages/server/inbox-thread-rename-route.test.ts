/**
 * Rename… on a thread through the Inbox's real doors: `POST /api/inbox/threads/:id/name` on a running Inbox (temp data
 * dir, loopback), the official MCP client for the agent, a phone through the door, and a linked machine's forward.
 * What can regress: the agent's read not saying the new name, its later send with the old name starting a second
 * thread, the route skipping a guard the other window writes have (another site, another session's tab, a GET), an
 * empty name or a missing thread being taken, a name another open thread has being taken, and the door or the forward
 * not taking the write.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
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

const LINKED = "ibx_01J00000000000000000000001";

/** A scripted `tailscale` (a link publishes the door): the real one never runs. */
const fakeTailscale: TailscaleRunner = (args) => {
  if (args[0] === "status") return { status: 0, stdout: JSON.stringify({ Self: { DNSName: "studio.tail0000.ts.net.", UserID: 1 }, User: { "1": { ID: 1, LoginName: "owner@example.com" } } }), stderr: "" };
  return { status: 0, stdout: "{}", stderr: "" };
};

async function world(options: { phones?: boolean; linked?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-thread-rename-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(join(dataDir, "inbox"), { recursive: true });
  setEnv("PLANNOTATOR_DATA_DIR", dataDir);
  setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
  setEnv("PLANNOTATOR_UPDATE_CHECK", undefined);
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({ updateCheck: false }));
  if (options.linked) {
    // Port 9 on loopback: nothing listens, so the linked machine is offline and a write for it is held.
    const link = { id: LINKED, name: "Laptop", token: "tok_x", transport: { kind: "tailnet", url: "http://127.0.0.1:9" }, device_id: null, linked_at: "2026-10-30T00:00:00Z" };
    writeFileSync(join(dataDir, "inbox", "machines.json"), JSON.stringify({ v: 1, self: { id: "ibx_01J00000000000000000000000" }, links: [link] }), { mode: 0o600 });
  }
  const home = join(root, "home");
  mkdirSync(home);
  const server = await startInboxServer({
    dataDir,
    binaryPath: null,
    phones: options.phones ?? false,
    ...(options.linked ? { tailscale: fakeTailscale } : {}),
    agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: home, env: {} }),
  });
  servers.push(server);
  const client = new Client({ name: "inbox-thread-rename-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const harbor = join(root, "harbor");
  mkdirSync(harbor);
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...headers }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const send = async (args: Record<string, unknown>): Promise<Record<string, any>> => {
    const result = (await client.callTool({ name: "send_message", arguments: { project_path: harbor, agent_session: "ses_a", subject: "Harbor", ...args } })) as { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, any> };
    if (result.isError) throw new Error(result.content[0]!.text);
    return result.structuredContent;
  };
  return { server, client, base, post, send };
}

describe("POST /api/inbox/threads/:id/name", () => {
  test("the person's name is the thread's: the list and the agent's read say it, and the agent's sends with the old name or the new one join it", async () => {
    const w = await world();
    const sent = await w.send({ thread: "Harbor rollback notes", subject: "Rollback order", body: "Step 3 goes before step 2." });
    const renamed = await w.post(`/api/inbox/threads/${sent.thread_id}/name`, { name: "  Rollback drill " });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({ thread_id: sent.thread_id, thread_name: "Rollback drill" });
    const read = (await w.client.callTool({ name: "read_thread", arguments: { thread_id: sent.thread_id } })) as { content: { text: string }[] };
    expect(read.content[0]!.text).toContain("Name: Rollback drill");
    const old = await w.send({ thread: "Harbor rollback notes", body: "Timings checked." });
    const now = await w.send({ thread: "Rollback drill", agent_session: "ses_b", body: "Second look." });
    expect([old.thread_id, now.thread_id]).toEqual([sent.thread_id, sent.thread_id]);
    const list = (await (await fetch(`${w.base}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string; thread_name: string | null }[] }[] };
    const rows = list.sections.flatMap((s) => s.threads);
    expect(rows.filter((r) => r.thread_id === sent.thread_id).map((r) => r.thread_name)).toEqual(["Rollback drill"]);
    expect(rows.length).toBe(1);
  });

  test("refuses an empty name, a missing name, a missing thread, another open thread's name, and requests without the window's guards", async () => {
    const w = await world();
    const a = await w.send({ thread: "Harbor rollback notes", body: "A." });
    const b = await w.send({ thread: "Harbor berth list", agent_session: "ses_b", body: "B." });
    const path = `/api/inbox/threads/${a.thread_id}/name`;
    expect((await w.post(path, { name: "   " })).status).toBe(422);
    expect((await w.post(path, {})).status).toBe(422);
    expect((await w.post("/api/inbox/threads/msg_01M8MZMFB6QGC79A3JXQPM1BAD/name", { name: "Drill" })).status).toBe(404);
    const taken = await w.post(path, { name: "harbor berth LIST" });
    expect(taken.status).toBe(409);
    expect(((await taken.json()) as { code: string; thread_id?: string })).toMatchObject({ code: "thread_name_taken", thread_id: b.thread_id });
    expect((await w.post(path, { name: "Drill" }, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await w.post(path, { name: "Drill", serverSession: "an-older-inbox" })).status).toBe(409);
    expect((await fetch(`${w.base}${path}`)).status).toBe(405);
    expect(w.server.store.message(a.thread_id)!.thread_name).toBe("Harbor rollback notes");
  });

  test("a phone renames through the door", async () => {
    const w = await world({ phones: true });
    const sent = await w.send({ thread: "Harbor rollback notes", body: "A." });
    const made = (await (await w.post("/api/inbox/pairing", {})).json()) as { offer: { code: string } };
    const paired = (await (
      await fetch(`${w.base}/api/inbox/device/pair`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: made.offer.code, name: "iPhone", platform: "ios" }) })
    ).json()) as { token: string };
    const renamed = await fetch(`${w.base}/api/inbox/device/threads/${sent.thread_id}/name`, {
      method: "POST",
      headers: { Authorization: `Bearer ${paired.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ idempotency_key: crypto.randomUUID(), name: "Rollback drill" }),
    });
    expect(renamed.status).toBe(200);
    expect(w.server.store.message(sent.thread_id)!.thread_name).toBe("Rollback drill");
  });

  test("a linked machine's thread: the window's rename is forwarded, held while that machine is away", async () => {
    const w = await world({ linked: true });
    const rename = (machine: string) => w.post(`/api/inbox/m/${machine}/threads/msg_01J00000000000000000000000/name`, { name: "Rollback drill", idempotency_key: crypto.randomUUID() });
    expect((await rename("ibx_01J00000000000000000000009")).status).toBe(404);
    expect((await rename(LINKED)).status).toBe(202);
  });
});
