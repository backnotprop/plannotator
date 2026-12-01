/**
 * Multiple Inboxes on a running Inbox (CI: it starts an Inbox): a thread held in another Inbox's store answers the
 * window's routes that name it by id (read it, look, Mark read, Move back, Mark unread, Rename, 👍, reply, Archive)
 * from that store, with the switch off as on. What can regress: a route that reads the first store only, so the
 * thread is "not found" in the window.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openInboxStores } from "@plannotator/shared/inbox/stores";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const savedDataDir = process.env.PLANNOTATOR_DATA_DIR;

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
});

const BOX = "box_01M8PV5Z31XYPWTBAVWNMJYG2W";
const AGENT = { kind: "agent" as const, host: "claude-code", session: "ses_charlie", name: null };

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-stores-window-server-")));
  roots.push(root);
  const dataDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  // A thread in a second Inbox, written before the start (as a move or a thread started there would leave it).
  const before = openInboxStores(dataDir);
  const box = before.of(BOX);
  const project = box.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = box.sendMessage({ project_id: project.id, author: AGENT, body: "Charlie Dunn: the TLS renewal is due." }).message;
  const server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  const base = `http://127.0.0.1:${server.port}`;
  const answer = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: kept as text.
    }
    return { status: res.status, body: parsed as Record<string, any> };
  };
  return { server, thread, answer };
}

describe("a thread in another Inbox, from the window", () => {
  test("its by-id routes answer from its own Inbox, and nothing is written in the first", async () => {
    const w = await world();
    const id = w.thread.thread_id;
    const read = await w.answer("GET", `/api/inbox/threads/${id}`);
    expect(read.status).toBe(200);
    expect(read.body.thread.thread_id).toBe(id);
    expect((await w.answer("POST", `/api/inbox/threads/${id}/seen`, {})).status).toBe(200);
    expect((await w.answer("POST", `/api/inbox/threads/${id}/read`, {})).status).toBe(200);
    expect((await w.answer("POST", `/api/inbox/threads/${id}/unread`, {})).status).toBe(200);
    expect((await w.answer("POST", `/api/inbox/threads/${id}/mark-unread`, {})).status).toBe(200);
    expect((await w.answer("POST", `/api/inbox/threads/${id}/name`, { name: "TLS renewal" })).status).toBe(200);
    expect((await w.answer("POST", `/api/inbox/messages/${id}/ack`, { ack: true })).status).toBe(200);
    expect((await w.answer("POST", `/api/inbox/messages/${id}/ack`, { ack: false })).status).toBe(200);
    const reply = await w.answer("POST", `/api/inbox/messages/${id}/reply`, { words: "Renew it today.", idempotency_key: "k-renew" });
    expect(reply.status).toBe(200);
    expect(reply.body.reply.thread_id).toBe(id);
    expect((await w.answer("POST", `/api/inbox/messages/${id}/resolve`, { resolved: true })).status).toBe(200);
    expect(w.server.store.threadIds()).toEqual([]);
  });
});
