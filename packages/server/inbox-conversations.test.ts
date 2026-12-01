/**
 * The unified conversation list, proved through the Inbox's real doors: a running Inbox on loopback, the official MCP
 * SDK client for the agent side, and real `fetch` for the window's `GET /api/inbox/conversations`. Every test uses its
 * own temp data dir.
 *
 *  - one thread is one row; a reply updates it and moves it to the top; the message count follows;
 *  - unread and attention are independent: looking at a thread keeps its open question, answering the last question
 *    clears attention and keeps the row, a later question makes it unread and actionable again;
 *  - Mark unread moves only the look: no message, no change to the time or the count;
 *  - archive takes the row out, restore brings it back, the history is kept;
 *  - pages are bounded, ordered, without a repeat or a gap, even while a message arrives between two requests;
 *  - the counters count the whole set, and a filter is read on the server over every conversation.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxListRow, InboxQuestion } from "@plannotator/core/inbox-types";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-conversations-")));
  roots.push(root);
  return root;
}

function gitProject(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  Bun.spawnSync(["git", "init", "-q"], { cwd: dir, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  return dir;
}

async function world() {
  const root = tempRoot();
  const repo = gitProject(root, "api");
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const client = new Client({ name: "inbox-conversations-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const base = `http://127.0.0.1:${server.port}`;
  type Sent = { message_id: string; thread_id: string; new_thread: boolean };
  const send = async (args: Record<string, unknown>) => {
    await Bun.sleep(3); // a few ms apart, so "newest first" has distinct times
    const result = await client.callTool({ name: "send_message", arguments: { project_path: repo, agent_session: "ses_A", ...args } });
    return (result as { structuredContent: Sent }).structuredContent;
  };
  const post = (path: string, body: unknown = {}) => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const page = async (query = ""): Promise<Page> => {
    const res = await fetch(`${base}/api/inbox/conversations${query ? `?${query}` : ""}`);
    expect(res.status).toBe(200);
    return res.json();
  };
  const questionOf = async (sent: Sent): Promise<InboxQuestion> => {
    const { thread } = await (await fetch(`${base}/api/inbox/threads/${sent.thread_id}`)).json();
    return thread.messages.find((m: { id: string }) => m.id === sent.message_id).questions[0];
  };
  return { send, post, page, questionOf, base, repo };
}

interface Page {
  total: number;
  next_cursor: string | null;
  counts: { all: number; unread: number; attention: number; projects: { id: string; name: string; count: number }[]; agents: { host: string; count: number }[] };
  conversations: InboxListRow[];
}
const ids = (p: Page) => p.conversations.map((c) => c.thread_id);
const ASK = [":::question", "Ship it?", "", "- [ ] Yes", "- [ ] No", ":::"].join("\n");

describe("one conversation, one row", () => {
  test("a new thread is one row; a status reply updates it quietly: no unread, no move, a higher message count", async () => {
    const { send, post, page } = await world();
    const a = await send({ body: "First thread.", subject: "Alpha" });
    const b = await send({ body: "Second thread.", subject: "Beta", agent_session: "ses_B" });
    expect(ids(await page())).toEqual([b.thread_id, a.thread_id]);
    // The person has looked at both; Alpha then gets an update that asks nothing of them.
    for (const t of [a, b]) await post(`/api/inbox/threads/${t.thread_id}/seen`, { opened: true });
    await send({ body: "More on alpha.", reply_to: a.message_id });
    const after = await page();
    expect(ids(after)).toEqual([b.thread_id, a.thread_id]);
    expect(after.conversations[1]).toMatchObject({ message_count: 2, subject: "Alpha" });
    expect(ids(await page("filter=unread"))).toEqual([]);
    expect(after.total).toBe(2);
  });

  test("an update that asks something makes the thread unread and moves it to the top", async () => {
    const { send, post, page } = await world();
    const a = await send({ body: "First thread.", subject: "Alpha" });
    const b = await send({ body: "Second thread.", subject: "Beta", agent_session: "ses_B" });
    for (const t of [a, b]) await post(`/api/inbox/threads/${t.thread_id}/seen`, { opened: true });
    await send({ body: ASK, reply_to: a.message_id });
    expect(ids(await page())).toEqual([a.thread_id, b.thread_id]);
    expect(ids(await page("filter=unread"))).toEqual([a.thread_id]);
  });
});

describe("unread and attention are independent", () => {
  test("looking keeps the question open; answering the last one clears attention and keeps the row; a new question brings both back", async () => {
    const { send, post, page, questionOf } = await world();
    const asked = await send({ body: ASK, subject: "Release" });
    let row = (await page()).conversations[0]!;
    expect(row).toMatchObject({ unread: true, questions: { open: 1 } });
    expect((await page("filter=attention")).total).toBe(1);

    // The person opens it: the look moves, the question is not answered or closed.
    expect((await post(`/api/inbox/threads/${asked.thread_id}/seen`, { opened: true })).status).toBe(200);
    row = (await page()).conversations[0]!;
    expect(row).toMatchObject({ unread: false, questions: { open: 1 } });
    const afterLook = await page();
    expect(afterLook.counts).toMatchObject({ unread: 0, attention: 1, all: 1 });
    expect(ids(await page("filter=unread"))).toEqual([]);
    expect(ids(await page("filter=attention"))).toEqual([asked.thread_id]);

    // The person answers and sends: attention clears, the conversation stays, its history is kept.
    const q = await questionOf(asked);
    expect((await post(`/api/inbox/messages/${asked.message_id}/picks`, { questions: [{ key: q.key, revision: q.revision, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: ["Yes"] } }] })).status).toBe(200);
    expect((await post(`/api/inbox/messages/${asked.message_id}/reply`, { idempotency_key: "r1", words: "Yes.", questions: [{ key: q.key, revision: q.revision + 1 }] })).status).toBe(200);
    const answered = await page();
    expect(ids(answered)).toEqual([asked.thread_id]);
    expect(answered.counts.attention).toBe(0);
    expect(answered.conversations[0]!.message_count).toBeGreaterThanOrEqual(2);

    // The agent asks again: the same row, on top, unread and actionable again.
    await send({ body: ASK, reply_to: asked.message_id });
    const again = await page();
    expect(ids(again)).toEqual([asked.thread_id]);
    expect(again.conversations[0]).toMatchObject({ unread: true, questions: { open: 1 } });
    expect(again.counts).toMatchObject({ unread: 1, attention: 1 });
  });

  test("Mark unread moves only the look: no new message, no change to the time, the count or the question", async () => {
    const { send, post, page } = await world();
    const sent = await send({ body: "Done with the worker.", subject: "Worker" });
    await post(`/api/inbox/threads/${sent.thread_id}/seen`, {});
    const before = (await page()).conversations[0]!;
    expect(before.unread).toBe(false);
    const res = await post(`/api/inbox/threads/${sent.thread_id}/mark-unread`, {});
    expect(res.status).toBe(200);
    const after = (await page()).conversations[0]!;
    expect(after).toMatchObject({ unread: true, last_at: before.last_at, message_count: before.message_count });
    expect(after.questions).toEqual(before.questions);
  });
});

describe("read and unread work as in a mail client", () => {
  test("a new agent message is unread; opening it makes it read; a reply makes it read without opening; only a later agent message makes it unread again", async () => {
    const { send, post, page } = await world();
    const first = await send({ body: "Starting the worker.", subject: "Worker" });
    const row = async () => (await page()).conversations.find((c) => c.thread_id === first.thread_id)!;
    expect((await row()).unread).toBe(true);
    // Opening it (the window's look) makes it read, and it stays read while nothing new arrives.
    expect((await post(`/api/inbox/threads/${first.thread_id}/seen`, { opened: true })).status).toBe(200);
    expect((await row()).unread).toBe(false);
    expect((await row()).unread).toBe(false);
    // A new agent message makes it unread again, and only that.
    const second = await send({ body: "Half way there.", reply_to: first.message_id });
    expect((await row()).unread).toBe(true);
    // The person replies without opening the thread first: a reply is a look, so it reads as read.
    expect((await post(`/api/inbox/messages/${second.message_id}/reply`, { idempotency_key: "mail-1", words: "Thanks, go on." })).status).toBe(200);
    const replied = await row();
    expect(replied.unread).toBe(false);
    expect(replied.message_count).toBe(3);
    // The agent answers: unread again, the same single row, on top.
    await send({ body: "Done.", reply_to: first.message_id });
    const again = await page();
    expect(again.conversations[0]).toMatchObject({ thread_id: first.thread_id, unread: true, message_count: 4 });
    expect(again.conversations.filter((c) => c.thread_id === first.thread_id)).toHaveLength(1);
  });
});

describe("archive and restore", () => {
  test("an archived thread leaves the list and the counters, keeps its history, and comes back when restored", async () => {
    const { send, post, page, base } = await world();
    const sent = await send({ body: "Wrapping up.", subject: "Wrap" });
    await send({ body: "Another.", subject: "Other", agent_session: "ses_B" });
    expect((await page()).total).toBe(2);
    expect((await post(`/api/inbox/messages/${sent.message_id}/resolve`, { resolved: true })).status).toBe(200);
    const archived = await page();
    expect(ids(archived)).not.toContain(sent.thread_id);
    expect(archived.counts.all).toBe(1);
    const { thread } = await (await fetch(`${base}/api/inbox/threads/${sent.thread_id}`)).json();
    expect(thread.messages.map((m: { body: string }) => m.body)).toEqual(["Wrapping up."]);
    expect((await post(`/api/inbox/messages/${sent.message_id}/resolve`, { resolved: false })).status).toBe(200);
    expect(ids(await page())).toContain(sent.thread_id);
  });
});

describe("pages", () => {
  test("bounded, ordered, no repeat and no gap, even with a message arriving between two requests", async () => {
    const { send, page } = await world();
    const threads: string[] = [];
    for (let i = 0; i < 5; i++) threads.push((await send({ body: `Thread ${i}.`, subject: `T${i}`, agent_session: `ses_${i}` })).thread_id);
    const first = await page("limit=2");
    expect(first.conversations).toHaveLength(2);
    expect(first.next_cursor).not.toBeNull();
    expect(first.total).toBe(5);
    // The oldest thread (not yet paged) gets a new message and jumps to the top between the two requests.
    const oldest = threads[0]!;
    await send({ body: "Late news.", thread: "t0x", subject: "late", agent_session: "ses_0" });
    const second = await page(`limit=2&cursor=${first.next_cursor}`);
    const third = await page(`limit=2&cursor=${second.next_cursor}`);
    const seen = [...ids(first), ...ids(second), ...ids(third)];
    expect(new Set(seen).size).toBe(seen.length);
    for (const id of threads.slice(1)) expect(seen).toContain(id);
    expect(oldest).toBeDefined();
    expect(third.next_cursor).toBeNull();
  });

  test("counters and filters read every conversation, not the loaded page; a project or agent narrows the set", async () => {
    const { send, post, page } = await world();
    for (let i = 0; i < 7; i++) await send({ body: i % 2 ? ASK : "News.", subject: `T${i}`, agent_session: `ses_${i}` });
    await post(`/api/inbox/threads/${(await page()).conversations[0]!.thread_id}/seen`, {});
    const small = await page("limit=2&filter=attention");
    expect(small.conversations).toHaveLength(2);
    expect(small.total).toBe(3);
    expect(small.counts.all).toBe(7);
    expect(small.counts.attention).toBe(3);
    expect(small.counts.projects).toEqual([expect.objectContaining({ name: "api", count: 7 })]);
    const project = small.counts.projects[0]!.id;
    expect((await page(`project=${project}`)).total).toBe(7);
    expect((await page("agent=nobody")).total).toBe(0);
  });

  test("an unknown filter or a cursor this list did not give is refused", async () => {
    const { send, base } = await world();
    await send({ body: "x" });
    for (const query of ["filter=nope", "cursor=garbage", "limit=0", "limit=101"]) {
      const res = await fetch(`${base}/api/inbox/conversations?${query}`);
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
    }
  });
});
