/**
 * Multiple Inboxes on a running Inbox (CI: it starts an Inbox): a thread held in another Inbox's store answers the
 * window's routes that name it by id (read it, look, Mark read, Move back, Mark unread, Rename, 👍, reply, Archive)
 * from that store, with the switch off as on. What can regress: a route that reads the first store only, so the
 * thread is "not found" in the window; and Move to Inbox… on the real server: the moved thread unreadable or
 * still listed in the first Inbox, or its agent never told (or told twice).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_FIRST_ID } from "@plannotator/core/inbox-inboxes";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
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

/**
 * `more`: also, in the second Inbox, an agent's guided review, a thread the person started for a session (a New
 * card's send), and a person's reply handing the agent's thread to another session, still inside its Undo window.
 */
async function world(more = false) {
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
  let extra: { guide: InboxMessage; started: InboxMessage; handoff: InboxMessage } | null = null;
  if (more) {
    const sha256 = "a".repeat(64);
    const blob = inboxBlobPath(box.dir, sha256);
    mkdirSync(dirname(blob), { recursive: true });
    writeFileSync(blob, "{}");
    const guide = box.sendMessage({
      project_id: project.id,
      author: AGENT,
      body: "Please review the renewal.",
      guide: { sha256, input_sha256: "b".repeat(64), bytes: 2, title: "Renewal", sections: 1, files: 1, additions: 1, deletions: 0, review: true },
    }).message;
    const started = box.startPersonThread({ project_id: project.id, body: "Rotate the keys.", to: { host: "claude-code", session: "ses_charlie" }, idempotency_key: "k-rotate" }).message;
    const handoff = box.sendReply(thread.id, {
      words: "Ada Novak's session takes this.",
      idempotency_key: "k-hand",
      to: { host: "claude-code", session: "ses_ada" },
      handoff: { to: { host: "claude-code", session: "ses_ada" }, from: { host: "claude-code", session: AGENT.session, wakes: false } },
    }).reply;
    extra = { guide, started, handoff };
  }
  // A long Undo window: the hand-off written before the start is still undoable.
  const server = await startInboxServer({ dataDir, phones: false, ...(more ? { setAsideDelayMs: 60_000 } : {}) });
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
  return { server, thread, answer, extra };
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

  test("its guided review, a card sent from it and a hand-off's Undo answer from its own Inbox", async () => {
    const w = await world(true);
    const { guide, started, handoff } = w.extra!;
    // The guided review: read, and marked Reviewed.
    expect((await w.answer("GET", `/api/inbox/messages/${guide.id}/guide`)).status).toBe(200);
    expect((await w.answer("POST", `/api/inbox/messages/${guide.id}/guide/reviewed`, { reviewed: [true] })).status).toBe(200);
    // A New card sent with the thread the person started: made in that thread's Inbox, then read, and dropped.
    const made = await w.answer("POST", "/api/inbox/cards", { title: "Rotate the keys", notes: "Before Friday.", thread_id: started.id, idempotency_key: "k-card" });
    expect(made.status).toBe(200);
    const card = made.body.card.id as string;
    const opened = await w.answer("GET", `/api/inbox/cards/${card}`);
    expect(opened.status).toBe(200);
    expect(opened.body.card.id).toBe(card);
    expect((await w.answer("POST", `/api/inbox/cards/${card}`, { op: "drop" })).status).toBe(200);
    // The hand-off's Undo, inside its window.
    const undone = await w.answer("POST", `/api/inbox/messages/${handoff.id}/handoff/undo`, {});
    expect(undone.status).toBe(200);
    expect(undone.body.message.handoff.undone_at).toBeString();
    // Nothing of it in the first Inbox.
    expect(w.server.store.threadIds()).toEqual([]);
    expect(w.server.store.listCards()).toEqual([]);
  });
});

describe("Move to Inbox… on a running Inbox (switch on)", () => {
  test("the thread moves: read and replied to in its new Inbox, gone from the first's list, its agent told once", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-move-server-")));
    roots.push(root);
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    // The agent's thread in the first Inbox, and a second Inbox named Work, before the start.
    const before = openInboxStores(dataDir);
    before.first.inboxes.create("Work", "green", BOX);
    const project = before.first.ensureProject({ name: "harbor", root: "/work/harbor" });
    const thread = before.first.sendMessage({ project_id: project.id, author: AGENT, body: "Charlie Dunn: the TLS renewal is due." }).message;
    const server = await startInboxServer({ dataDir, phones: false, multipleInboxes: true });
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;
    const answer = async (method: string, path: string, body?: unknown) => {
      const res = await fetch(`${base}${path}`, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
      return { status: res.status, body: (await res.json()) as Record<string, any> };
    };
    const id = thread.thread_id;
    const moved = await answer("POST", `/api/inbox/threads/${id}/inbox`, { inbox: BOX });
    expect(moved.status).toBe(200);
    expect(moved.body).toEqual({ thread_id: id, inbox: BOX });
    expect(server.store.isThreadRoot(id)).toBe(false);
    // Read and replied to in its new Inbox.
    const read = await answer("GET", `/api/inbox/threads/${id}`);
    expect(read.status).toBe(200);
    expect(read.body.thread.thread_id).toBe(id);
    const reply = await answer("POST", `/api/inbox/messages/${id}/reply`, { words: "Renew it today.", idempotency_key: "k-renew" });
    expect(reply.status).toBe(200);
    expect(reply.body.reply.thread_id).toBe(id);
    expect(server.store.isThreadRoot(id)).toBe(false);
    // The first Inbox's list no longer has it; Work's does.
    const listOf = async (inbox: string) => JSON.stringify((await answer("GET", `/api/inbox/threads?archived=exclude&snoozed=exclude&inbox=${inbox}`)).body);
    expect(await listOf(INBOX_FIRST_ID)).not.toContain(id);
    expect(await listOf(BOX)).toContain(id);
    // Its agent reads it: told once, in the approved words.
    const client = new Client({ name: "inbox-move-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    const readThread = async () => ((await client.callTool({ name: "read_thread", arguments: { thread_id: id, agent_session: AGENT.session } })) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
    const told = 'The person moved this thread to their "Work" Inbox. Nothing changes for you: keep replying here.';
    expect((await readThread()).split(told).length - 1).toBe(1);
    expect(await readThread()).not.toContain("The person moved");
    await client.close();
  });
});
