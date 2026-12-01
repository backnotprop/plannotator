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
    // Its folder is counted in Work's list (the sidebar), not the first's; the unscoped read (the phone) lists it once.
    const folderOf = async (inbox: string) => ((await answer("GET", `/api/inbox/threads?inbox=${inbox}`)).body.projects as { name: string; threads: number }[]).find((one) => one.name === "harbor")?.threads ?? 0;
    expect(await folderOf(BOX)).toBe(1);
    expect(await folderOf(INBOX_FIRST_ID)).toBe(0);
    const unscoped = (await answer("GET", "/api/inbox/threads")).body.sections as { threads: { thread_id: string }[] }[];
    expect(unscoped.flatMap((section) => section.threads).filter((row) => row.thread_id === id)).toHaveLength(1);
    // Search finds it (the index of Work's store), once.
    let found: Record<string, any> = {};
    for (let tries = 0; tries < 40; tries++) {
      found = (await answer("GET", "/api/inbox/search?q=renewal")).body;
      if (!found.indexing) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect((found.groups.threads as { id: string }[]).filter((row) => row.id === id)).toHaveLength(1);
    // Its agent reads it: told once, in the approved words.
    const client = new Client({ name: "inbox-move-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    const readThread = async () => ((await client.callTool({ name: "read_thread", arguments: { thread_id: id, agent_session: AGENT.session } })) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");
    const told = 'The person moved this thread to their "Work" Inbox. Nothing changes for you: keep replying here.';
    expect((await readThread()).split(told).length - 1).toBe(1);
    expect(await readThread()).not.toContain("The person moved");
    await client.close();
    // After a restart it is still Work's (its store says so), and still not the first's.
    server.stop();
    servers.splice(servers.indexOf(server), 1);
    const again = await startInboxServer({ dataDir, phones: false, multipleInboxes: true });
    servers.push(again);
    const listAgain = async (inbox: string) => JSON.stringify((await (await fetch(`http://127.0.0.1:${again.port}/api/inbox/threads?archived=exclude&snoozed=exclude&inbox=${inbox}`)).json()) as unknown);
    expect(await listAgain(BOX)).toContain(id);
    expect(await listAgain(INBOX_FIRST_ID)).not.toContain(id);
  });

  test("a new thread placed in Work before a start is folded into Work's store at the start and listed there", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-fold-server-")));
    roots.push(root);
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    // Stored in the first Inbox, placed in Work by the side file (a session bound to Work started it).
    const before = openInboxStores(dataDir);
    before.first.inboxes.create("Work", "green", BOX);
    const project = before.first.ensureProject({ name: "harbor", root: "/work/harbor" });
    const thread = before.first.sendMessage({ project_id: project.id, author: AGENT, body: "Charlie Dunn: rotate the signing keys." }).message;
    before.first.inboxes.setThread(thread.thread_id, BOX);
    const server = await startInboxServer({ dataDir, phones: false, multipleInboxes: true });
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;
    const list = async (inbox: string) => (await (await fetch(`${base}/api/inbox/threads?archived=exclude&snoozed=exclude&inbox=${inbox}`)).json()) as Record<string, any>;
    // The fold moved it: the first store no longer holds it, Work's list does, the first's does not.
    expect(server.store.isThreadRoot(thread.thread_id)).toBe(false);
    expect(JSON.stringify(await list(BOX))).toContain(thread.thread_id);
    expect(JSON.stringify(await list(INBOX_FIRST_ID))).not.toContain(thread.thread_id);
    // The switcher counts it under Work: an agent's unread thread is new there, and nothing waits in the first.
    const waits = (await list(INBOX_FIRST_ID)).inboxes.list as { id: string; waiting: number; new: number }[];
    const work = waits.find((one) => one.id === BOX)!;
    const first = waits.find((one) => one.id === INBOX_FIRST_ID)!;
    expect(work.waiting + work.new).toBeGreaterThan(0);
    expect(first.waiting + first.new).toBe(0);
  });

  test("a moved review thread and its card show in Work's Reviews and Board, not the first's, and once with no Inbox named", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-move-board-server-")));
    roots.push(root);
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    // Two review threads with a card each in the first Inbox, and a second Inbox named Work, before the start.
    const before = openInboxStores(dataDir);
    before.first.inboxes.create("Work", "green", BOX);
    const harbor = before.first.ensureProject({ name: "harbor", root: "/work/harbor" });
    const review = (subject: string) => {
      const opened = before.first.sendMessage({ project_id: harbor.id, author: AGENT, subject, body: "Please look." }).message;
      const sha256 = "c".repeat(64);
      before.first.sendMessage({
        project_id: harbor.id,
        author: AGENT,
        reply_to: opened.id,
        body: "The review.",
        guide: { sha256, input_sha256: sha256, bytes: 1, title: subject, sections: 1, files: 1, additions: 1, deletions: 0, review: true, chapters: ["One"] },
      });
      const card = before.first.createCard({ project_id: harbor.id, by: AGENT, threads: [opened.thread_id], title: subject }).card;
      return { thread: opened.thread_id, card: card.id };
    };
    const moving = review("Retry jitter");
    const staying = review("Export order");
    // Code review on; no forge signed in (nothing listed, nothing run), so Reviews' rows are the review threads.
    const server = await startInboxServer({
      dataDir,
      phones: false,
      multipleInboxes: true,
      codeReview: true,
      refRunner: async () => ({ stdout: "", stderr: "not signed in", exitCode: 1 }),
      readProjectRepo: async () => null,
    });
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;
    const read = async (path: string) => {
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, any>;
    };
    const reviewRows = async (query: string, thread: string) => ((await read(`/api/inbox/reviews${query}`)).rows as { thread_id: string | null }[]).filter((row) => row.thread_id === thread).length;
    const boardCards = async (query: string, card: string) => ((await read(`/api/inbox/cards${query}`)).cards as { id: string }[]).filter((one) => one.id === card).length;
    // Before the move both are the first Inbox's.
    expect(await reviewRows(`?inbox=${INBOX_FIRST_ID}`, moving.thread)).toBe(1);
    expect(await reviewRows(`?inbox=${BOX}`, moving.thread)).toBe(0);
    expect(await boardCards(`?inbox=${BOX}`, moving.card)).toBe(0);
    const moved = await fetch(`${base}/api/inbox/threads/${moving.thread}/inbox`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ inbox: BOX }) });
    expect(moved.status).toBe(200);
    // Reviews: the moved thread's row is Work's only; the other stays the first's; with no Inbox named, each once.
    expect(await reviewRows(`?inbox=${BOX}`, moving.thread)).toBe(1);
    expect(await reviewRows(`?inbox=${INBOX_FIRST_ID}`, moving.thread)).toBe(0);
    expect(await reviewRows(`?inbox=${BOX}`, staying.thread)).toBe(0);
    expect(await reviewRows(`?inbox=${INBOX_FIRST_ID}`, staying.thread)).toBe(1);
    expect(await reviewRows("", moving.thread)).toBe(1);
    expect(await reviewRows("", staying.thread)).toBe(1);
    // The Board: the card whose only thread moved went with it; the other card stays; with no Inbox named, each once.
    expect(await boardCards(`?inbox=${BOX}`, moving.card)).toBe(1);
    expect(await boardCards(`?inbox=${INBOX_FIRST_ID}`, moving.card)).toBe(0);
    expect(await boardCards(`?inbox=${BOX}`, staying.card)).toBe(0);
    expect(await boardCards(`?inbox=${INBOX_FIRST_ID}`, staying.card)).toBe(1);
    expect(await boardCards("", moving.card)).toBe(1);
    expect(await boardCards("", staying.card)).toBe(1);
    // The opened card reads its thread's row from Work's store.
    const board = await read(`/api/inbox/cards?inbox=${BOX}`);
    expect(board.threads[moving.thread]?.thread_id).toBe(moving.thread);
  });

  test("Archived, the decisions, Activity and search read the Inbox the window names; none named, or the switch off: every Inbox's", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-shown-reads-server-")));
    roots.push(root);
    const dataDir = join(root, "data");
    mkdirSync(dataDir, { recursive: true });
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    // Two asking threads and two archived ones in the first Inbox, and a second Inbox named Work, before the start.
    const before = openInboxStores(dataDir);
    before.first.inboxes.create("Work", "green", BOX);
    const harbor = before.first.ensureProject({ name: "harbor", root: "/work/harbor" });
    const ask = (subject: string) => before.first.sendMessage({ project_id: harbor.id, author: AGENT, subject, body: [":::question", "Renew the certificate today?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n") }).message.thread_id;
    const archived = (subject: string) => {
      const id = before.first.sendMessage({ project_id: harbor.id, author: AGENT, subject, body: "Bob Tully: done." }).message.thread_id;
      before.first.resolveThread(id, true, "person");
      return id;
    };
    const moving = ask("Renewal plan");
    const staying = ask("Renewal docs");
    const archivedMoving = archived("Renewal notes");
    const archivedStaying = archived("Renewal log");
    const start = (multipleInboxes: boolean) => startInboxServer({ dataDir, phones: false, multipleInboxes });
    let server = await start(true);
    servers.push(server);
    const read = async (path: string) => {
      const res = await fetch(`http://127.0.0.1:${server.port}${path}`);
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, any>;
    };
    for (const id of [moving, archivedMoving]) {
      const moved = await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${id}/inbox`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ inbox: BOX }) });
      expect(moved.status).toBe(200);
    }
    const span = `from=${encodeURIComponent(new Date(Date.now() - 86_400_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`;
    const shown = async (inbox: string | null) => {
      const named = inbox ? `inbox=${inbox}` : "";
      let found: Record<string, any> = {};
      for (let tries = 0; tries < 40; tries++) {
        found = await read(`/api/inbox/search?q=renewal${named ? `&${named}` : ""}`);
        if (!found.indexing) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const page = await read(`/api/inbox/threads/archived${named ? `?${named}` : ""}`);
      return {
        archived: (page.threads as { thread_id: string }[]).map((row) => row.thread_id).sort(),
        archivedTotal: page.total as number,
        decisions: [...new Set((await read(`/api/inbox/decisions${named ? `?${named}` : ""}`)).decisions.map((one: { thread: { id: string } }) => one.thread.id))].sort(),
        activity: ((await read(`/api/inbox/activity?${span}${named ? `&${named}` : ""}`)).threads as { thread_id: string }[]).map((row) => row.thread_id).sort(),
        search: ((found.groups?.threads ?? []) as { id: string }[]).map((row) => row.id).sort(),
      };
    };
    const sorted = (...ids: string[]) => [...ids].sort();
    expect(await shown(BOX)).toEqual({ archived: [archivedMoving], archivedTotal: 1, decisions: [moving], activity: sorted(moving, archivedMoving), search: sorted(moving, archivedMoving) });
    expect(await shown(INBOX_FIRST_ID)).toEqual({ archived: [archivedStaying], archivedTotal: 1, decisions: [staying], activity: sorted(staying, archivedStaying), search: sorted(staying, archivedStaying) });
    const every = { archived: sorted(archivedMoving, archivedStaying), archivedTotal: 2, decisions: sorted(moving, staying), activity: sorted(moving, staying, archivedMoving, archivedStaying), search: sorted(moving, staying, archivedMoving, archivedStaying) };
    expect(await shown(null)).toEqual(every);
    // The switch off: `inbox=` is not read, so a window that still sends it gets every Inbox's, as main answers.
    server.stop();
    servers.splice(servers.indexOf(server), 1);
    server = await start(false);
    servers.push(server);
    expect(await shown(BOX)).toEqual(every);
  });
});
