/**
 * read_thread's window, the text-complete transcript, and the agents' search
 * (step 2 of the Inbox MCP size work), through the real doors: a running
 * Inbox, the MCP SDK client, the window's routes for the person, and the text
 * the agent connections hand the model (`inboxToolResultText`). The failures
 * these guard: a long thread read growing with the whole history again; a
 * windowed read that loses a question's state; `limit`, `expand`, `before`,
 * `after` or `message_id` not doing what the guide says; a connection that
 * appends JSON to a complete transcript (or an older one that no longer gets
 * the JSON); and a search that writes, leaks another project's messages or
 * marks anything read.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_TEXT_COMPLETE_META_KEY, inboxToolResultText } from "@plannotator/shared/inbox/connection";
import { LONG_THREAD_FIRST_CHOICE, seedLongThread } from "../../tests/helpers/inbox-long-thread";
import { startInboxServer, type InboxServer } from "./inbox";
import type { InboxMessageWire } from "@plannotator/core/inbox-types";
import { agentMessage, messageLineText, INBOX_BODY_CUT_BYTES, INBOX_LINE_MAX_CHARS, INBOX_REASK_SETTLED, INBOX_THREAD_LINES, INBOX_THREAD_WINDOW, messageText, windowedThread, windowedThreadText, type ThreadReadInput } from "./inbox-mcp-read";
import { BIG_THREAD_AGENT, bigThreadSkillsBlock, seedBigThread } from "../../tests/helpers/inbox-big-thread";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { INBOX_RECENT_SEARCHES_FILE } from "./inbox-search";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Result = { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, any>; _meta?: Record<string, unknown> };

async function world(options: { setAsideDelayMs?: number } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-mcp-window-")));
  roots.push(root);
  const project = join(root, "api");
  const other = join(root, "web");
  mkdirSync(project, { recursive: true });
  mkdirSync(other, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), ...options });
  servers.push(server);
  const client = new Client({ name: "inbox-mcp-window-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const base = `http://127.0.0.1:${server.port}`;
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as Record<string, any>;
  };
  return { root, project, other, server, client, post };
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<Result> {
  const result = (await client.callTool({ name, arguments: args })) as Result;
  if (result.isError) throw new Error(result.content[0]!.text);
  return result;
}

async function refused(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const result = (await client.callTool({ name, arguments: args })) as Result;
  expect(result.isError).toBe(true);
  return result.content[0]!.text;
}

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const ids = (messages: { id: string }[]) => messages.map((m) => m.id);

/** The text a connection that predates the mark hands the model: always the text, then the JSON (step 1's rendering). */
function olderConnectionText(result: Result): string {
  const text = result.content.map((part) => part.text).join("\n");
  return `${text}\n\n${JSON.stringify(result.structuredContent)}`.trim();
}

describe("read_thread reads a window", () => {
  test("two sessions of one agent in a thread: the reader's own messages say you, the other's do not; nothing stored changes", async () => {
    const w = await world();
    const first = (await call(w.client, "send_message", { project_path: w.project, agent_session: "ses_mine", agent_name: "Claude Code", agent_host: "claude-code", body: "I started the migration." })).structuredContent;
    await call(w.client, "send_message", { project_path: w.project, agent_session: "ses_other", agent_name: "Claude Code", agent_host: "claude-code", body: "I took the API half.", reply_to: first.message_id });
    const read = await call(w.client, "read_thread", { thread_id: first.thread_id, project_path: w.project, agent_session: "ses_mine" });
    const authors = read.structuredContent.thread.messages.map((m: any) => m.author);
    expect(authors).toEqual([{ kind: "agent", name: "Claude Code", you: true }, { kind: "agent", name: "Claude Code" }]);
    expect(read.content[0]!.text).toContain(`[${first.message_id} · Claude Code (you)`);
    const theirs = await call(w.client, "read_thread", { thread_id: first.thread_id, project_path: w.project, agent_session: "ses_other" });
    expect(theirs.structuredContent.thread.messages.map((m: any) => !!m.author.you)).toEqual([false, true]);
    expect(w.server.store.message(first.message_id)!.author).toMatchObject({ kind: "agent", session: "ses_mine", name: "Claude Code" });
  });

  test("a 60-message thread: the transcript stays small, and each message past the window adds at most a line", async () => {
    const w = await world();
    const sizes: number[] = [];
    for (const rounds of [20, 30]) {
      const project = join(w.root, `long-${rounds}`);
      mkdirSync(project, { recursive: true });
      const seeded = await seedLongThread({ client: w.client, port: w.server.port, project, rounds, session: `ses_${rounds}` });
      await seeded.answerLast();
      const read = await call(w.client, "read_thread", { thread_id: seeded.threadId, agent_session: `ses_${rounds}` });
      expect(read._meta?.[INBOX_TEXT_COMPLETE_META_KEY]).toBe(true);
      const text = inboxToolResultText(read).text;
      // The connection hands the model the transcript alone: no JSON after it.
      expect(text).toBe(read.content[0]!.text);
      expect(text).not.toContain('"thread_id"');
      expect(read.structuredContent.thread.message_count).toBe(rounds * 2);
      sizes.push(bytes(text));
    }
    const [forty, sixty] = sizes as [number, number];
    // Measured: about 18.8 KB for 60 messages (35 KB of o200k tokens before: ~100 KB as JSON).
    expect(sixty).toBeLessThan(24 * 1024);
    // Twenty more messages (ten agent lines, ten short replies) add under 500 bytes each.
    expect((sixty - forty) / 20).toBeLessThan(500);
  });

  test("the window: the newest limit messages in full, every earlier message as one line", async () => {
    const w = await world();
    const seeded = await seedLongThread({ client: w.client, port: w.server.port, project: w.project, rounds: 10 });
    const all = seeded.messageIds; // 19 messages, oldest first: agent, person, agent, …, agent
    const read = await call(w.client, "read_thread", { thread_id: seeded.threadId, agent_session: "ses_long" });
    const { thread, window } = read.structuredContent;
    expect(ids(thread.messages).slice(-INBOX_THREAD_WINDOW)).toEqual(all.slice(-INBOX_THREAD_WINDOW));
    // Before the window, the person's replies and the agent's messages alike are one line each.
    const before = all.slice(0, -INBOX_THREAD_WINDOW);
    expect(ids(thread.messages)).toEqual(all.slice(-INBOX_THREAD_WINDOW));
    expect(ids(thread.earlier)).toEqual(before);
    expect(window).toMatchObject({ limit: INBOX_THREAD_WINDOW, full: INBOX_THREAD_WINDOW, lines: before.length, left_out: 0 });
    // A one-line message: id, author, time, first words, size, and its questions with their states and answers.
    const line = thread.earlier[0];
    expect(line).toMatchObject({ id: all[0], author: { kind: "agent", name: "Claude Code" }, words: expect.stringMatching(/^Step 1:/), bytes: expect.any(Number) });
    expect(line.questions.map((q: any) => [q.q, q.state, q.answer.selected])).toEqual([
      [1, "sent", [LONG_THREAD_FIRST_CHOICE]],
      [2, "sent", ["Yes"]],
    ]);
    expect(thread.earlier[1]).toMatchObject({ id: all[1], author: { kind: "person" }, words: "Round 1: go ahead." });
    const windowReply = thread.messages.find((m: any) => m.id === all.at(-2));
    expect(windowReply.body).toContain("## Answers to your questions");
    // The bookkeeping is gone; the fields readers use keep their names.
    const newest = thread.messages.at(-1);
    expect(Object.keys(newest).sort()).toEqual(["author", "body", "created_at", "id", "questions", "reply_to"]);
    expect(Object.keys(newest.questions[0]).sort()).toEqual(["key", "kind", "prompt", "q", "state"]);
    const withFile = thread.messages.find((m: any) => m.attachments);
    expect(withFile.attachments[0]).toEqual({ name: "notes.md", kind: "markdown", size: expect.any(Number), path: join(w.project, "notes.md") });
    // The header: the open questions, every participant.
    expect(thread.open_questions.map((q: any) => [q.message_id, q.state, q.choices])).toEqual([
      [seeded.lastAgentMessageId, "open", [LONG_THREAD_FIRST_CHOICE, "Fixed 5 s"]],
      [seeded.lastAgentMessageId, "open", ["Yes", "No"]],
    ]);
    expect(thread.participants).toEqual([
      // The seeded agent's session is the reader's own.
      { kind: "agent", name: "Claude Code", messages: 10, you: true },
      { kind: "person", name: "the person", messages: 9 },
    ]);
    // The transcript: the summary line first, the open questions, every message once, oldest first.
    const text = read.content[0]!.text;
    expect(text.split("\n")[0]).toBe(`Thread ${seeded.threadId} (Round 1: which backoff should the worker use?): 19 messages, 9 from the person.`);
    expect(text).toContain(`- ${seeded.lastAgentMessageId}/${thread.open_questions[0].key} (Q1) open: Round 10: which backoff should the worker use? Choices: ${LONG_THREAD_FIRST_CHOICE} | Fixed 5 s`);
    let at = 0;
    for (const id of all) {
      const next = text.indexOf(id, at);
      expect(next).toBeGreaterThan(at);
      at = next;
    }
    // A one-line message's question names its prompt, so the answer says what it answers.
    expect(text).toContain(`Q1 ${line.questions[0].key} ("Round 1: which backoff should the worker use?") sent: "${LONG_THREAD_FIRST_CHOICE}"`);
    expect(text).toContain(`Cursor ${read.structuredContent.cursor}: read_thread after: ${read.structuredContent.cursor}`);
  });

  test("limit sets the window; expand and message_id show any message in full, as sent", async () => {
    const w = await world();
    const seeded = await seedLongThread({ client: w.client, port: w.server.port, project: w.project, rounds: 10 });
    const all = seeded.messageIds;
    const two = (await call(w.client, "read_thread", { thread_id: seeded.threadId, limit: 2 })).structuredContent;
    expect(ids(two.thread.messages).slice(-2)).toEqual(all.slice(-2));
    expect(two.window.limit).toBe(2);
    expect(ids(two.thread.earlier)).toContain(all.at(-3));

    const first = all[0]!;
    const expanded = (await call(w.client, "read_thread", { thread_id: seeded.threadId, expand: [first, all[1]] })).structuredContent;
    expect(ids(expanded.thread.messages)[0]).toBe(first);
    expect(ids(expanded.thread.earlier)).not.toContain(first);
    // Expanded means exactly as sent: an earlier reply keeps its answers section then.
    expect(expanded.thread.messages.find((m: any) => m.id === all[1]).body).toBe(w.server.store.message(all[1]!)!.body);

    const byMessage = await call(w.client, "read_thread", { message_id: all[2] });
    expect(byMessage.structuredContent.thread.thread_id).toBe(seeded.threadId);
    expect(ids(byMessage.structuredContent.thread.messages)).toContain(all[2]);
    expect(byMessage.content[0]!.text).toContain(`[${all[2]} · Claude Code`);

    expect(await refused(w.client, "read_thread", { thread_id: seeded.threadId, expand: ["msg_01ARZ3NDEKTSV4RRFFQ69G5FAV"] })).toBe(
      "validation_error: expand: msg_01ARZ3NDEKTSV4RRFFQ69G5FAV is not a message of this thread.",
    );
    expect(await refused(w.client, "read_thread", { project_path: w.project, expand: [first] })).toStartWith("validation_error: expand, before and after read one thread");
  });

  test("before reads further back; after returns only what is new, by cursor or message id", async () => {
    const w = await world();
    const seeded = await seedLongThread({ client: w.client, port: w.server.port, project: w.project, rounds: 10 });
    const all = seeded.messageIds;
    const pivot = all[10]!;
    const back = (await call(w.client, "read_thread", { thread_id: seeded.threadId, before: pivot })).structuredContent;
    expect(ids(back.thread.messages).slice(-INBOX_THREAD_WINDOW)).toEqual(all.slice(10 - INBOX_THREAD_WINDOW, 10));
    expect([...ids(back.thread.messages), ...ids(back.thread.earlier)].sort()).toEqual(all.slice(0, 10).sort());
    expect(back.window.left_out).toBe(all.length - 10);
    // Newer messages' settled questions are not repeated (a read without before has them); their open ones stay in the header.
    expect(back.thread.questions).toBeUndefined();
    const openKeys = all.slice(10).flatMap((id) => (w.server.store.questionsOf(id) ?? []).filter((q) => q.state === "open").map((q) => `${id}/${q.key}`));
    expect(back.thread.open_questions.map((q: any) => `${q.message_id}/${q.key}`)).toEqual(openKeys);

    const read = (await call(w.client, "read_thread", { thread_id: seeded.threadId })).structuredContent;
    const nothingNew = (await call(w.client, "read_thread", { thread_id: seeded.threadId, after: read.cursor })).structuredContent;
    expect(nothingNew.thread.messages).toEqual([]);
    expect(nothingNew.thread.earlier).toEqual([]);
    expect(nothingNew.thread.open_questions).toHaveLength(2);
    const replyId = await seeded.answerLast();
    const fresh = await call(w.client, "read_thread", { thread_id: seeded.threadId, after: read.cursor });
    expect(ids(fresh.structuredContent.thread.messages)).toEqual([replyId]);
    expect(fresh.structuredContent.thread.open_questions).toEqual([]);
    // The cursor may come back as digits in a string, and a message id works as the bound too.
    expect(ids((await call(w.client, "read_thread", { thread_id: seeded.threadId, after: String(read.cursor) })).structuredContent.thread.messages)).toEqual([replyId]);
    expect(ids((await call(w.client, "read_thread", { thread_id: seeded.threadId, after: seeded.lastAgentMessageId })).structuredContent.thread.messages)).toEqual([replyId]);
    expect(fresh.content[0]!.text).toContain("Range: after");
    expect(await refused(w.client, "read_thread", { thread_id: seeded.threadId, before: "msg_01ARZ3NDEKTSV4RRFFQ69G5FAV" })).toStartWith("validation_error: before: msg_01ARZ3NDEKTSV4RRFFQ69G5FAV is not a message of this thread");
  });

  test("a body over 16 KB is cut with a marker naming expand; expand shows it whole", async () => {
    const w = await world();
    const long = `Start of the report.\n\n${"The retry worker drains the queue in order. ".repeat(1200)}\n\nEnd of the report.`;
    const sent = (await call(w.client, "send_message", { project_path: w.project, body: long, agent_session: "ses_big" })).structuredContent;
    const read = (await call(w.client, "read_thread", { thread_id: sent.thread_id })).structuredContent;
    const message = read.thread.messages[0];
    expect(bytes(message.body)).toBeLessThan(INBOX_BODY_CUT_BYTES + 200);
    expect(message.body).toStartWith("Start of the report.");
    expect(message.body).toContain(`read_thread expand: ["${sent.message_id}"] shows the rest`);
    expect(message.body_bytes).toBe(bytes(long));
    const whole = (await call(w.client, "read_thread", { thread_id: sent.thread_id, expand: [sent.message_id] })).structuredContent;
    expect(whole.thread.messages[0].body).toBe(long);
    expect(whole.thread.messages[0].body_bytes).toBeUndefined();
  });

  test("an earlier message from the person is one line, and expand shows it whole", async () => {
    const w = await world();
    const seeded = await seedLongThread({ client: w.client, port: w.server.port, project: w.project, rounds: 2 });
    const words = `My long view on the retry worker. ${"It should drain in order. ".repeat(80)}`;
    const reply = await w.post(`/api/inbox/messages/${seeded.lastAgentMessageId}/reply`, { idempotency_key: "older", words });
    const newer = await w.post(`/api/inbox/messages/${seeded.lastAgentMessageId}/reply`, { idempotency_key: "newer", words: "And one more thing." });
    for (let i = 0; i < 6; i++) await call(w.client, "send_message", { reply_to: newer.reply.id, body: `Noted ${i}.`, agent_session: "ses_long" });
    const read = await call(w.client, "read_thread", { thread_id: seeded.threadId });
    expect(ids(read.structuredContent.thread.earlier)).toContain(reply.reply.id);
    expect(ids(read.structuredContent.thread.messages)).toContain(newer.reply.id);
    const line = read.content[0]!.text.split("\n").find((l) => l.startsWith(`- ${reply.reply.id} `))!;
    expect(line).toContain("My long view on the retry worker.");
    expect(line.length).toBeLessThan(300);
    const whole = (await call(w.client, "read_thread", { thread_id: seeded.threadId, expand: [reply.reply.id] })).structuredContent;
    expect(whole.thread.messages.find((m: any) => m.id === reply.reply.id).body).toBe(w.server.store.message(reply.reply.id)!.body);
  });

  test("a 500-message thread at limit 5 stays small; every open question's ref is listed; older messages are one count line naming before", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-big-thread-")));
    roots.push(root);
    const store = InboxStore.open(root);
    const seeded = seedBigThread(store);
    store.markAgentChecked(seeded.threadId);
    expect(seeded.ids.length).toBeGreaterThan(500);
    const { result, order } = windowedThread(store, seeded.threadId, { limit: 5 }, "http://localhost/#thread");
    const text = windowedThreadText(result, order);
    // Measured: about 10 KB (98 KB before the one-line bound and folding).
    expect(text.length).toBeLessThan(15_000);
    const open = store.thread(seeded.threadId)!.messages.flatMap((m) => (m.questions ?? []).filter((q) => q.state === "open").map((q) => `${m.id}/${q.key}`));
    expect(open).toHaveLength(9);
    for (const ref of open) expect(text).toContain(`- ${ref} (`);
    expect(result.thread.earlier).toHaveLength(INBOX_THREAD_LINES);
    const older = seeded.ids.length - 5 - INBOX_THREAD_LINES;
    expect(text).toContain(`… ${older} more messages, older than the line below, not shown here (read_thread before: ${result.thread.earlier[0]!.id} reads them)\n- ${result.thread.earlier[0]!.id} `);
    const back = windowedThread(store, seeded.threadId, { limit: 5, before: result.thread.earlier[0]!.id }, "http://localhost/#thread").result;
    expect(back.thread.messages.at(-1)!.id).toBe(seeded.ids[seeded.ids.indexOf(result.thread.earlier[0]!.id) - 1]);
  });

  const readAs = async (w: Awaited<ReturnType<typeof world>>, threadId: string, session: string, args: Record<string, unknown> = {}) =>
    (await call(w.client, "read_thread", { thread_id: threadId, agent_session: session, ...args })).content[0]!.text;
  const replyIds = (store: InboxStore, ids: string[]) => ids.filter((id) => store.message(id)!.author.kind === "person");

  test("a read lists the reader's unread replies past the recent lines, so one plain read settles a mark held back; a delivered one never holds it", async () => {
    const w = await world();
    const store = w.server.store;
    const seeded = seedBigThread(store, 40, w.project);
    const replies = replyIds(store, seeded.ids);
    const [first, second] = replies as [string, string];
    for (const id of replies.slice(2)) store.recordDelivery(id, { host: "claude-code", session: BIG_THREAD_AGENT.session!, markThrough: 0 });
    expect(store.message(seeded.threadId)!.agent_checked_seq ?? 0).toBe(0);
    const text = await readAs(w, seeded.threadId, BIG_THREAD_AGENT.session!, { limit: 5 });
    expect(text).toMatch(new RegExp(`… \\d+ more messages, older than the recent lines below, not shown here \\(read_thread before: msg_\\w+ reads them\\); first, the person's 2 unread replies among the older ones\\n- ${first} · the person · .* · unread · `));
    expect(text).toContain(`- ${second} · the person · `);
    expect(store.message(seeded.threadId)!.agent_checked_seq).toBeGreaterThanOrEqual(store.messageCursor(replies.at(-1)!)!);
    const list = (await call(w.client, "read_thread", { project_path: w.project, agent_session: BIG_THREAD_AGENT.session! })).structuredContent;
    expect(list.threads.find((t: any) => t.thread_id === seeded.threadId).unread).toBe(false);
    // Read, never woken: the next read lists nothing as unread.
    const again = await readAs(w, seeded.threadId, BIG_THREAD_AGENT.session!, { limit: 5 });
    expect(again).not.toContain(" · unread · ");
    expect(again).not.toContain("unread repl");
  });

  test("past twenty unread replies a read lists the oldest twenty, names the call for the rest, and marks none it did not show", async () => {
    const w = await world();
    const store = w.server.store;
    const seeded = seedBigThread(store, 40);
    const text = await readAs(w, seeded.threadId, BIG_THREAD_AGENT.session!, { after: store.cursor() + 1000 });
    expect(text).toMatch(/; \d+ more unread replies are among the ones not shown \(read_thread after: msg_\w+, before: msg_\w+ reads them\)/);
    const shown = new Set(text.split("\n").flatMap((line) => /^- (msg_\w+) /.exec(line)?.[1] ?? []));
    const checked = store.message(seeded.threadId)!.agent_checked_seq ?? 0;
    for (const id of replyIds(store, seeded.ids).filter((id) => !shown.has(id))) expect(store.messageCursor(id)!).toBeGreaterThan(checked);
  });

  test("a live review's comments after its lead never hold the mark: one read and the thread is read", async () => {
    const w = await world();
    const store = w.server.store;
    const project = store.ensureProject({ name: "api", root: "/work/api" });
    const root = store.startPersonThread({ project_id: project.id, body: "40 comments on the page.", to: { host: "claude-code", session: "ses_rev" }, review_batch: { id: "rb_x", lead: true }, idempotency_key: "rev" }).message;
    const comments = Array.from({ length: 40 }, (_, i) => store.sendReply(root.id, { words: `Comment ${i}.`, idempotency_key: `c${i}`, review_batch: { id: "rb_x", lead: false } }).reply.id);
    await readAs(w, root.thread_id, "ses_rev");
    expect(store.message(root.thread_id)!.agent_checked_seq).toBeGreaterThanOrEqual(store.messageCursor(comments.at(-1)!)!);
  });

  test("two agents in one thread: a read neither lists nor settles replies to the other's messages", async () => {
    const w = await world();
    const store = w.server.store;
    const project = store.ensureProject({ name: "api", root: "/work/api" });
    const author = (session: string) => ({ ...BIG_THREAD_AGENT, session });
    let last = store.sendMessage({ project_id: project.id, author: author("ses_a"), body: "Start.", subject: "Two agents" }).message.id;
    const threadId = last;
    const toB: string[] = [];
    for (let i = 0; i < 25; i++) {
      for (const session of ["ses_a", "ses_b"]) {
        last = store.sendMessage({ project_id: project.id, author: author(session), body: `${session} step ${i}.`, reply_to: last }).message.id;
        last = store.sendReply(last, { words: `To ${session}, ${i}.`, idempotency_key: `${session}-${i}` }).reply.id;
        if (session === "ses_b") toB.push(last);
      }
    }
    const text = await readAs(w, threadId, "ses_a", { limit: 3 });
    const unreadLines = text.split("\n").filter((line) => line.includes(" · unread · "));
    expect(unreadLines.length).toBeGreaterThan(0);
    for (const id of toB) expect(unreadLines.some((line) => line.startsWith(`- ${id} `))).toBe(false);
    expect(store.pendingReplies("ses_b").map((m) => m.id)).toEqual(expect.arrayContaining(toB.slice(0, 5)));
    await readAs(w, threadId, "ses_b", { limit: 3 });
    expect(store.pendingReplies("ses_b").filter((m) => toB.slice(0, 5).includes(m.id))).toEqual([]);
  });

  test("a read while Take back is stopping the agent settles no reply whose words it did not show: once the stop fails, the agent is handed each of them", async () => {
    const w = await world();
    const store = w.server.store;
    const project = store.ensureProject({ name: "api", root: "/work/api" });
    const session = BIG_THREAD_AGENT.session!;
    const to = { host: "claude-code", session };
    const start = store.startPersonThread({ project_id: project.id, body: "New work.", to: { host: "claude-code", session: "launch:lch_stopping" }, idempotency_key: "start", launch: { id: "lch_stopping", agent: "claude-code", session_ref: null, folder: "/work/api", scratch: false, started_at: new Date().toISOString() } }).message;
    store.settleLaunch(start.id, { to, session_ref: "ref" });
    const asked = store.sendMessage({ project_id: project.id, author: BIG_THREAD_AGENT, body: "Start.", subject: "Long" }).message.id;
    const replies = Array.from({ length: 40 }, (_, i) => store.sendReply(asked, { words: `Point ${i}.`, idempotency_key: `point-${i}` }).reply.id);
    for (let i = 0, last = asked; i < 40; i++) last = store.sendMessage({ project_id: project.id, author: BIG_THREAD_AGENT, body: `Step ${i}.`, reply_to: last }).message.id;
    const waits = () => store.pendingReplies(session).map((m) => m.id).filter((id) => replies.includes(id));
    expect(waits()).toEqual(replies);

    store.settleLaunch(start.id, { ending_at: new Date().toISOString() });
    expect(waits()).toEqual([]);
    const text = await readAs(w, asked, session, { limit: 3 });
    store.settleLaunch(start.id, { deleted_at: null, error: null, stop_failed: true });
    const unshown = replies.filter((_, i) => !text.includes(`Point ${i}.`));
    expect(unshown.length).toBeGreaterThan(0);
    expect(unshown.filter((id) => !waits().includes(id))).toEqual([]);
  });

  test("the unread list and the mark follow the wake's routing: a reply to the person's own reply is nobody's, one to their message addressed to a session is that session's", async () => {
    const w = await world();
    const store = w.server.store;
    const seeded = seedBigThread(store, 40, w.project);
    store.markAgentChecked(seeded.threadId);
    const replies = replyIds(store, seeded.ids);
    const ownReply = store.sendReply(replies.at(-1)!, { words: "And one more thing on my own reply.", idempotency_key: "own" }).reply;
    let last = ownReply.id;
    for (let i = 0; i < 20; i++) {
      last = store.sendMessage({ project_id: store.message(seeded.threadId)!.project_id, author: BIG_THREAD_AGENT, body: `Later step ${i}.`, reply_to: last }).message.id;
      last = store.sendReply(last, { words: `Later ${i}.`, idempotency_key: `later-${i}` }).reply.id;
    }
    const addressed = store.startPersonThread({ project_id: store.message(seeded.threadId)!.project_id, body: "New work.", to: { host: "claude-code", session: BIG_THREAD_AGENT.session! }, idempotency_key: "new" }).message;
    const followUp = store.sendReply(addressed.id, { words: "Also this.", idempotency_key: "follow" }).reply;
    const session = BIG_THREAD_AGENT.session!;
    expect(store.owedTo(ownReply, session)).toBe(false);
    expect(followUp.to?.session).toBe(session);
    expect(store.owedTo(followUp, session)).toBe(true);
    const text = await readAs(w, seeded.threadId, session, { limit: 3 });
    expect(text).toContain("more messages, older than the recent lines below");
    expect(text).not.toContain(`- ${ownReply.id} `);
    expect(store.message(seeded.threadId)!.agent_checked_seq).toBeGreaterThanOrEqual(store.messageCursor(ownReply.id)!);
  });

  test("a one-line message past its length keeps every question key and the Board request pointer, clipping its first words", () => {
    const line = {
      id: "msg_01M5C00000000000000000000A",
      author: { kind: "agent" as const, name: "Claude Code" },
      created_at: "2026-10-19T12:00:00.000Z",
      reply_to: null,
      words: "A long first paragraph about the retry worker ".repeat(5),
      bytes: 4096,
      questions: Array.from({ length: 10 }, (_, i) => ({ key: `q-${String(i).padStart(8, "0")}`, q: i + 1, state: "sent" as const, prompt: `Which backoff for queue ${i}?`, answer: { text: "x".repeat(300) } })),
      board_request: true as const,
    };
    const text = messageLineText(line, { previousId: null, previousDate: null, rootId: line.id });
    for (const q of line.questions) expect(text).toContain(q.key);
    expect(text).toEndWith(`Board request (read_thread expand: ["${line.id}"] shows it)`);
    expect(text).toContain("shows them in full)");
  });

  test("the person's newest message keeps its skills block as sent; an older one shows one line in its place, and expand shows it", async () => {
    const w = await world();
    const seeded = seedBigThread(w.server.store, 25);
    w.server.store.markAgentChecked(seeded.threadId);
    const [older] = seeded.skillReplies as [string];
    const read = async (args: Record<string, unknown> = {}) => (await call(w.client, "read_thread", { thread_id: seeded.threadId, limit: 60, ...args })).content[0]!.text;
    const text = await read();
    expect(text).toContain(bigThreadSkillsBlock("release-notes-25"));
    expect(text).not.toContain(bigThreadSkillsBlock("release-notes-5"));
    expect(text).toContain("- `release-notes-5` (cannot be invoked by a model");
    expect(text).toContain(`[Left out here (6.1 KB): the instructions of release-notes-5. read_thread expand: ["${older}"] shows them]`);
    expect(await read({ expand: [older] })).toContain(bigThreadSkillsBlock("release-notes-5"));
  });

  test("a settled Re-ask note says nothing is left to ask, as the person's newest message too; one still waiting is shown as sent", async () => {
    const w = await world();
    const store = w.server.store;
    const seeded = seedBigThread(store, 30);
    store.markAgentChecked(seeded.threadId);
    const [settled] = seeded.reaskNotes as [string];
    const next = seeded.ids[seeded.ids.indexOf(settled) + 1]!;
    const read = async (args: Record<string, unknown>) => (await call(w.client, "read_thread", { thread_id: seeded.threadId, ...args })).content[0]!.text;
    const older = await read({ limit: 60 });
    expect(older).toContain(`${INBOX_REASK_SETTLED}\n[Its list and steps`);
    expect(older).not.toContain(`reply_to ${settled}`);
    const asNewest = await read({ before: next, limit: 1 });
    expect(asNewest).toContain(`reply_to ${settled}.`);
    expect(asNewest).toContain(INBOX_REASK_SETTLED);
    const open = store.sendReask(seeded.ids.at(-1)!, { idempotency_key: "again" }).reply;
    const waiting = await read({ limit: 3 });
    expect(waiting).toContain(`Send one message (send_message) with reply_to ${open.id}.`);
    expect(waiting.split(INBOX_REASK_SETTLED).length).toBe(1);
  });

  test("the header leaves the choices out past its budget, keeping every ref and prompt", async () => {
    const w = await world();
    const block = (i: number) => `:::question\nQuestion ${i}?\n\n${[1, 2, 3, 4].map((c) => `- [ ] Choice ${c}, ${"with a long explanation of what it means ".repeat(3)}`).join("\n")}\n:::`;
    const sent = (await call(w.client, "send_message", { project_path: w.project, body: Array.from({ length: 12 }, (_, i) => block(i)).join("\n\n"), agent_session: "ses_ch" })).structuredContent;
    const text = (await call(w.client, "read_thread", { thread_id: sent.thread_id })).content[0]!.text;
    for (const [i, q] of (sent.questions as { key: string }[]).entries()) {
      expect(text).toContain(`- ${sent.message_id}/${q.key} (Q${i + 1}) open: Question ${i}? (4 choices; read_thread expand: ["${sent.message_id}"] shows them)`);
    }
  });

  test("format: \"full\" returns every full record, as before the window", async () => {
    const w = await world();
    const seeded = await seedLongThread({ client: w.client, port: w.server.port, project: w.project, rounds: 10 });
    const full = await call(w.client, "read_thread", { thread_id: seeded.threadId, format: "full" });
    expect(full._meta?.[INBOX_TEXT_COMPLETE_META_KEY]).toBeUndefined();
    expect(ids(full.structuredContent.thread.messages)).toEqual(seeded.messageIds);
    const withFile = (full.structuredContent.thread.messages as Record<string, any>[]).find((m) => (m.attachments ?? []).length > 0)!;
    expect(withFile.attachments[0].sent_sha256).toEqual(expect.any(String));
    // Not marked complete: every connection appends its JSON.
    expect(inboxToolResultText(full).text).toContain('"sent_sha256"');
  });
});

describe("no question's state is ever lost from a windowed read", () => {
  /** A thread whose questions are in every state: sent, skipped by a reply, picked, replaced, withdrawn, open, and closed by Mark read. */
  async function richThreads(w: Awaited<ReturnType<typeof world>>) {
    const send = async (args: Record<string, unknown>) => (await call(w.client, "send_message", { project_path: w.project, agent_session: "ses_rich", agent_name: "Claude Code", ...args })).structuredContent;
    const block = (prompt: string) => `:::question\n${prompt}\n\n- [ ] Yes\n- [ ] No\n:::`;
    const answer = (q: { key: string; kind: string; prompt: string }, label: string) => ({ v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [label] });
    const one = await send({ body: `Round one.\n\n${block("Ship A?")}\n\n${block("Ship B?")}`, thread: "rich" });
    await w.post(`/api/inbox/messages/${one.message_id}/reply`, { idempotency_key: "one", words: "Go.", questions: one.questions.map((q: any) => ({ key: q.key, revision: 0, answer: answer(q, "Yes") })) });
    const two = await send({ body: `Round two.\n\n${block("Ship C?")}\n\n${block("Ship D?")}\n\n${block("Ship E?")}`, reply_to: one.message_id });
    // C answered, the rest skipped by the reply ("Skip them").
    await w.post(`/api/inbox/messages/${two.message_id}/reply`, { idempotency_key: "two", words: "Only C.", skip: [two.questions[1].key, two.questions[2].key], questions: [{ key: two.questions[0].key, revision: 0, answer: answer(two.questions[0], "No") }] });
    const three = await send({ body: `Round three.\n\n${block("Ship F?")}\n\n${block("Ship G?")}\n\n${block("Ship H?")}`, reply_to: two.message_id });
    // F picked, not sent.
    await w.post(`/api/inbox/messages/${three.message_id}/picks`, { questions: [{ key: three.questions[0].key, revision: 0, answer: answer(three.questions[0], "Yes") }] });
    // G replaced by a new question, H withdrawn with nothing in its place (a later message).
    const four = await send({ body: `Round four.\n\n${block("Ship G, revised?")}`, reply_to: three.message_id, supersedes: [`${three.message_id}/${three.questions[1].key}`] });
    await send({ body: "Never mind H.", reply_to: four.message_id, supersedes: [`${three.message_id}/${three.questions[2].key}`] });
    for (let i = 0; i < 8; i++) await send({ body: `Progress ${i}.`, reply_to: four.message_id });
    // A second thread, its open questions closed by the person's Mark read.
    const closed = await send({ body: `Elsewhere.\n\n${block("Ship I?")}`, thread: "closed" });
    await w.post(`/api/inbox/threads/${closed.thread_id}/read`, {});
    return [one.thread_id as string, closed.thread_id as string];
  }

  /** A small deterministic generator (mulberry32), so a failure replays. */
  function random(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  test("for random windows (limit, before, after, expand) every question is in the result with its state, in the JSON and in the text (after a cursor, every one that changed since)", async () => {
    const w = await world({ setAsideDelayMs: 50 });
    const threadIds = await richThreads(w);
    const store = w.server.store;
    const states = new Set<string>();
    for (const threadId of threadIds) {
      for (const m of store.thread(threadId)!.messages) for (const q of m.questions ?? []) states.add(q.state);
    }
    expect([...states].sort()).toEqual(["closed", "open", "picked", "sent", "superseded"]);
    const next = random(1729);
    for (let run = 0; run < 300; run++) {
      const threadId = threadIds[Math.floor(next() * threadIds.length)]!;
      const messages = store.thread(threadId)!.messages;
      const pick = () => messages[Math.floor(next() * messages.length)]!;
      const input: ThreadReadInput = { limit: 1 + Math.floor(next() * 8) };
      if (next() < 0.4) input.before = next() < 0.5 ? pick().id : store.messageCursor(pick().id)!;
      if (next() < 0.4) input.after = next() < 0.5 ? pick().id : store.messageCursor(pick().id)!;
      if (next() < 0.3) input.expand = [pick().id];
      const { result, order } = windowedThread(store, threadId, input, "http://localhost/#thread");
      const text = windowedThreadText(result, order);
      const found = new Map<string, string>();
      for (const q of result.thread.open_questions) found.set(`${q.message_id}/${q.key}`, q.state);
      for (const m of result.thread.messages) for (const q of m.questions ?? []) found.set(`${m.id}/${q.key}`, q.state);
      for (const line of result.thread.earlier) for (const q of line.questions ?? []) found.set(`${line.id}/${q.key}`, q.state);
      for (const q of result.thread.questions ?? []) found.set(`${q.message_id}/${q.key}`, q.state);
      const after = input.after === undefined ? null : typeof input.after === "number" ? input.after : store.messageCursor(input.after)!;
      const archived = store.archiveSeq(threadId);
      for (const m of messages) {
        for (const q of m.questions ?? []) {
          const context = `${JSON.stringify(input)} ${m.id}/${q.key}`;
          // A read of what is new may leave out a question of an older message only
          // when nothing changed it since the cursor: the reader already has its state.
          const unchangedSinceCursor =
            after !== null &&
            store.messageCursor(m.id)! <= after &&
            q.state !== "open" &&
            q.state !== "picked" &&
            (store.questionLineSeq(`${m.id}/${q.key}`) ?? 0) <= after &&
            !(q.state === "closed" && archived !== null && archived > after);
          if (unchangedSinceCursor && !found.has(`${m.id}/${q.key}`)) continue;
          // A message newer than `before` keeps only its open and picked questions (the header): a read without `before` shows the rest.
          const before = input.before === undefined ? null : typeof input.before === "number" ? input.before : store.messageCursor(input.before)!;
          if (before !== null && store.messageCursor(m.id)! >= before && q.state !== "open" && q.state !== "picked" && !found.has(`${m.id}/${q.key}`)) continue;
          expect(found.get(`${m.id}/${q.key}`), context).toBe(q.state);
          expect(text.includes(q.key), context).toBe(true);
        }
      }
    }
  });
});

describe("connections render a complete transcript as text alone; an older one still gets the JSON", () => {
  test("marked results (read_thread, its list) hand the model text only; an older connection appends the trimmed JSON, and send_message is unmarked", async () => {
    const w = await world();
    const seeded = await seedLongThread({ client: w.client, port: w.server.port, project: w.project, rounds: 10 });
    const read = await call(w.client, "read_thread", { thread_id: seeded.threadId, agent_session: "ses_long" });
    const list = await call(w.client, "read_thread", { project_path: w.project, agent_session: "ses_long" });
    const replyId = await seeded.answerLast();
    for (const result of [read, list]) {
      expect(result._meta?.[INBOX_TEXT_COMPLETE_META_KEY]).toBe(true);
      expect(inboxToolResultText(result).text).toBe(result.content[0]!.text);
      // An older connection: the same text, then the JSON (trimmed: no sha256s, no idempotency keys).
      const older = olderConnectionText(result);
      expect(older.startsWith(result.content[0]!.text)).toBe(true);
      const json = JSON.parse(older.slice(result.content[0]!.text.length).trim());
      expect(json).toEqual(result.structuredContent);
      expect(older).not.toContain("sent_sha256");
      expect(older).not.toContain("idempotency_key");
    }
    // The list's text names every row's facts.
    const row = list.structuredContent.threads[0];
    expect(list.content[0]!.text).toContain(`- ${row.thread_id} · ${JSON.stringify(row.subject)} · ${row.section} · ${row.message_count} messages`);
    // send_message's questions[].key stays.
    const sent = await call(w.client, "send_message", { reply_to: replyId, body: "Thanks.\n\n:::question\nAnything else?\n\n- [ ] No\n:::", agent_session: "ses_long" });
    expect(sent._meta?.[INBOX_TEXT_COMPLETE_META_KEY]).toBeUndefined();
    expect(sent.structuredContent.questions[0].key).toEqual(expect.any(String));
    expect(inboxToolResultText(sent).text).toContain(`"message_id":"${sent.structuredContent.message_id}"`);
  });
});

describe("search: the agents' read-only search over the Inbox's messages", () => {
  test("finds messages in the caller's project only, unless all_projects; compact rows; refusals", async () => {
    const w = await world();
    const send = async (project: string, body: string, thread: string) =>
      (await call(w.client, "send_message", { project_path: project, body, thread, agent_session: "ses_s", agent_name: "Claude Code" })).structuredContent;
    const a = await send(w.project, "The webhook retries use exponential backoff.", "retries");
    await send(w.project, "Unrelated: the dashboard colours.", "colours");
    const b = await send(w.other, "Web: exponential backoff for the uploader too.", "uploader");
    const reply = await w.post(`/api/inbox/messages/${a.message_id}/reply`, { idempotency_key: "s1", words: "Backoff is fine, ship it." });

    const here = await call(w.client, "search", { query: "backoff", project_path: w.project });
    expect(here._meta?.[INBOX_TEXT_COMPLETE_META_KEY]).toBe(true);
    const rows = here.structuredContent.results as Record<string, any>[];
    expect(rows.map((r) => r.message_id).sort()).toEqual([a.message_id, reply.reply.id].sort());
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(["at", "author", "message_id", "snippet", "subject", "thread_id"]);
    expect(rows.find((r) => r.message_id === reply.reply.id)).toMatchObject({ author: "person", thread_id: a.thread_id });
    expect(rows.find((r) => r.message_id === a.message_id)).toMatchObject({ author: "Claude Code", snippet: expect.stringContaining("backoff") });
    expect(here.structuredContent).toMatchObject({ query: "backoff", scope: "api", total: 2 });
    const text = inboxToolResultText(here).text;
    expect(text.split("\n")[0]).toBe('2 messages match "backoff" in api:');
    expect(text).toContain(`- ${a.message_id} in thread ${a.thread_id}`);
    expect(text).not.toContain(b.message_id);

    const everywhere = (await call(w.client, "search", { query: "exponential backoff", all_projects: true })).structuredContent;
    expect(everywhere.results.map((r: any) => r.message_id).sort()).toEqual([a.message_id, b.message_id].sort());
    expect(everywhere.results.find((r: any) => r.message_id === b.message_id).project).toBe("web");
    expect(everywhere.scope).toBe("every project");

    const one = (await call(w.client, "search", { query: "backoff", project_path: w.project, limit: 1 })).structuredContent;
    expect(one.results).toHaveLength(1);
    expect(one.total).toBe(2);
    expect((await call(w.client, "search", { query: "zebra", project_path: w.project })).content[0]!.text).toBe('No message matches "zebra" in api.');
    expect(await refused(w.client, "search", { query: "!!!", project_path: w.project })).toStartWith("validation_error: query:");
    expect(await refused(w.client, "search", { query: "backoff" })).toStartWith("validation_error: project_path:");
  });

  test("a search writes nothing: no store line, no recent search, the reply stays unread", async () => {
    const w = await world();
    const sent = (await call(w.client, "send_message", { project_path: w.project, body: "Which retry budget?", agent_session: "ses_s" })).structuredContent;
    await w.post(`/api/inbox/messages/${sent.message_id}/reply`, { idempotency_key: "q", words: "A budget of five retries." });
    const cursor = w.server.store.cursor();
    const checked = w.server.store.message(sent.thread_id)!.agent_checked_seq ?? null;
    const found = (await call(w.client, "search", { query: "budget", project_path: w.project })).structuredContent;
    expect(found.total).toBe(2);
    expect(w.server.store.cursor()).toBe(cursor);
    expect(w.server.store.message(sent.thread_id)!.agent_checked_seq ?? null).toBe(checked);
    expect(existsSync(join(w.server.store.dir, INBOX_RECENT_SEARCHES_FILE))).toBe(false);
    const list = (await call(w.client, "read_thread", { project_path: w.project, agent_session: "ses_s" })).structuredContent;
    expect(list.threads[0].unread).toBe(true);
  });
});

describe("a windowed read marks read only what it showed", () => {
  /** An agent asks, the person replies, `count` times; the agent reads; then it asks once more and the person answers. */
  async function rounds(w: Awaited<ReturnType<typeof world>>, count: number) {
    const all: string[] = [];
    let last = "";
    let threadId = "";
    for (let i = 1; i <= count; i++) {
      const sent = (await call(w.client, "send_message", { project_path: w.project, body: `Step ${i}.`, agent_session: "ses_m", ...(last ? { reply_to: last } : {}) })).structuredContent;
      threadId = sent.thread_id;
      all.push(sent.message_id);
      last = (await w.post(`/api/inbox/messages/${sent.message_id}/reply`, { idempotency_key: `m${i}`, words: `Reply ${i}.` })).reply.id;
      all.push(last);
    }
    await call(w.client, "read_thread", { thread_id: threadId, agent_session: "ses_m" });
    const ask = (await call(w.client, "send_message", { project_path: w.project, body: "Ship it?", agent_session: "ses_m", reply_to: last })).structuredContent;
    const reply = (await w.post(`/api/inbox/messages/${ask.message_id}/reply`, { idempotency_key: "late", words: "No: the migration is unsafe." })).reply.id as string;
    return { threadId, all, reply };
  }
  const pending = (w: Awaited<ReturnType<typeof world>>) => w.server.store.pendingReplies("ses_m").map((m) => m.id);

  test("before: a newer reply the read left out still wakes its session and stays unread", async () => {
    const w = await world();
    const { threadId, all, reply } = await rounds(w, 4);
    expect(pending(w)).toEqual([reply]);
    const back = await call(w.client, "read_thread", { thread_id: threadId, before: all[2], agent_session: "ses_m" });
    expect(back.content[0]!.text).not.toContain("migration is unsafe");
    expect(pending(w)).toEqual([reply]);
    const list = (await call(w.client, "read_thread", { project_path: w.project, agent_session: "ses_m" })).structuredContent;
    expect(list.threads[0].unread).toBe(true);
    // A read that shows it marks it read.
    await call(w.client, "read_thread", { thread_id: threadId, agent_session: "ses_m" });
    expect(pending(w)).toEqual([]);
  });

  test("a refused read (an expand id not in the thread) marks nothing read", async () => {
    const w = await world();
    const { threadId, reply } = await rounds(w, 1);
    expect(await refused(w.client, "read_thread", { thread_id: threadId, expand: ["msg_01AAAAAAAAAAAAAAAAAAAAAAAA"], agent_session: "ses_m" })).toContain("validation_error");
    expect(pending(w)).toEqual([reply]);
  });

  test("after: a 👍 on a message the read left out is not marked seen", async () => {
    const w = await world({ setAsideDelayMs: 50 });
    const sent = (await call(w.client, "send_message", { project_path: w.project, body: "Done with step 1.", agent_session: "ses_m" })).structuredContent;
    const first = await call(w.client, "read_thread", { thread_id: sent.thread_id, agent_session: "ses_m" });
    await w.post(`/api/inbox/messages/${sent.message_id}/ack`, {});
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(w.server.store.message(sent.message_id)!.ack?.settled_seq).toEqual(expect.any(Number));
    const after = await call(w.client, "read_thread", { thread_id: sent.thread_id, after: first.structuredContent.cursor, agent_session: "ses_m" });
    expect(after.content[0]!.text).not.toContain("👍");
    expect(w.server.store.message(sent.message_id)!.ack?.seen_at ?? null).toBeNull();
    // A read that shows it marks it seen.
    expect((await call(w.client, "read_thread", { thread_id: sent.thread_id, agent_session: "ses_m" })).content[0]!.text).toContain("👍");
    expect(w.server.store.message(sent.message_id)!.ack?.seen_at).toEqual(expect.any(String));
  });
});

describe("the review's fixes: one-line messages bounded, the person's newest message whole, after stays small", () => {
  /** A question answered by a reply that carries `feedback` after its answers section, through the real reply route. */
  async function answered(w: Awaited<ReturnType<typeof world>>, feedback: string, text = "In order") {
    const sent = (await call(w.client, "send_message", { project_path: w.project, body: ":::question-text\nHow does the worker drain?\n:::", agent_session: "ses_r" })).structuredContent;
    const q = sent.questions[0];
    const reply = await w.post(`/api/inbox/messages/${sent.message_id}/reply`, {
      idempotency_key: `r-${feedback.length}-${text.length}-${Math.random()}`,
      words: "Here you go.",
      questions: [{ key: q.key, revision: 0, answer: { v: 1, key: q.key, kind: q.kind, prompt: q.prompt, selected: [], text } }],
      ...(feedback ? { feedback } : {}),
    });
    return { sent, replyId: reply.reply.id as string, body: w.server.store.message(reply.reply.id)!.body };
  }

  test("a one-line message stays short however long its answer (4,000 characters), keeps its question's key and state, and names the feedback its reply carries", async () => {
    const w = await world();
    const long = Array.from({ length: 60 }, (_, i) => `Line ${i}: the worker drains the queue in order, then retries.`).join("\n");
    expect(long.length).toBeGreaterThan(3000);
    const feedback = ["# Feedback on the attached files", "", "## notes.md", "", "### 1. Feedback on:", "> The worker drains the queue", "Say how it drains."].join("\n");
    const { sent, replyId } = await answered(w, feedback, long);
    let last = sent.message_id;
    for (let i = 0; i < 8; i++) last = (await call(w.client, "send_message", { reply_to: last, body: `Progress ${i}.`, agent_session: "ses_r" })).structuredContent.message_id;
    await w.post(`/api/inbox/messages/${last}/reply`, { idempotency_key: "later", words: "Later." });
    const read = await call(w.client, "read_thread", { thread_id: sent.thread_id, limit: 2 });
    const lines = read.content[0]!.text.split("\n");
    const asked = lines.find((l) => l.startsWith(`- ${sent.message_id} `))!;
    expect(asked.length).toBeLessThanOrEqual(INBOX_LINE_MAX_CHARS);
    expect(asked).toContain(`Q1 ${sent.questions[0].key} sent (read_thread expand: ["${sent.message_id}"] shows them in full)`);
    expect(lines.find((l) => l.startsWith(`- ${replyId} `))).toContain("with feedback on the attached files (expand shows them)");
    expect(read.structuredContent.thread.earlier[0].questions[0].answer.text).toBe(long);
  });

  test("the person's newest message is whole even past 16 KB and outside the window; their earlier replies are lines", async () => {
    const w = await world();
    const seeded = await seedLongThread({ client: w.client, port: w.server.port, project: w.project, rounds: 3 });
    let last = seeded.lastAgentMessageId;
    const big = `Start.\n${"A long paragraph from the person. ".repeat(700)}\nEnd of what I think.`;
    expect(Buffer.byteLength(big)).toBeGreaterThan(INBOX_BODY_CUT_BYTES);
    const replies: string[] = [];
    for (const words of ["Older reply one.", "Older reply two.", "x".repeat(13 * 1024), "Newer short reply.", big]) {
      const reply = await w.post(`/api/inbox/messages/${last}/reply`, { idempotency_key: `p-${replies.length}`, words });
      replies.push(reply.reply.id);
      for (let i = 0; i < 4; i++) last = (await call(w.client, "send_message", { reply_to: reply.reply.id, body: `Noted ${replies.length}.${i}`, agent_session: "ses_long" })).structuredContent.message_id;
    }
    const { thread, window } = (await call(w.client, "read_thread", { thread_id: seeded.threadId, limit: 2 })).structuredContent;
    const newest = thread.messages.find((m: any) => m.id === replies[4]);
    expect(newest.body).toBe(w.server.store.message(replies[4]!)!.body);
    expect(newest.body_bytes).toBeUndefined();
    expect(thread.earlier.map((l: any) => l.id)).toEqual(expect.arrayContaining(replies.slice(0, 4)));
    expect(window).toMatchObject({ newest: 2, expanded: 0, full: 3 });
  });

  test("after with nothing new stays the same size whether the thread has 60 or 120 messages", async () => {
    const w = await world();
    const sizes: number[] = [];
    for (const rounds of [30, 60]) {
      const project = join(w.root, `after-${rounds}`);
      mkdirSync(project, { recursive: true });
      const seeded = await seedLongThread({ client: w.client, port: w.server.port, project, rounds, session: `ses_a${rounds}` });
      await seeded.answerLast();
      const read = await call(w.client, "read_thread", { thread_id: seeded.threadId, limit: 100 });
      const again = await call(w.client, "read_thread", { thread_id: seeded.threadId, after: read.structuredContent.cursor });
      expect(again.structuredContent.thread.messages).toEqual([]);
      expect(again.structuredContent.thread.questions).toBeUndefined();
      sizes.push(bytes(inboxToolResultText(again).text));
    }
    expect(sizes[0]!).toBeLessThan(1500);
    expect(Math.abs(sizes[1]! - sizes[0]!)).toBeLessThan(40);
  });

  test("after a cursor, a question of an older message that changed since (the archive closed it) is listed; unchanged ones are not", async () => {
    const w = await world();
    const sent = (await call(w.client, "send_message", { project_path: w.project, body: ":::question\nShip A?\n\n- [ ] Yes\n- [ ] No\n:::\n\n:::question\nShip B?\n\n- [ ] Yes\n- [ ] No\n:::", agent_session: "ses_c" })).structuredContent;
    const [a] = sent.questions;
    await w.post(`/api/inbox/messages/${sent.message_id}/reply`, { idempotency_key: "c1", words: "A yes.", questions: [{ key: a.key, revision: 0, answer: { v: 1, key: a.key, kind: a.kind, prompt: a.prompt, selected: ["Yes"] } }] });
    const cursor = (await call(w.client, "read_thread", { thread_id: sent.thread_id })).structuredContent.cursor;
    const quiet = (await call(w.client, "read_thread", { thread_id: sent.thread_id, after: cursor })).structuredContent;
    expect(quiet.thread.questions).toBeUndefined();
    // The thread is archived: both questions close, with no question line, after the cursor.
    await call(w.client, "resolve_message", { message_id: sent.thread_id });
    const after = (await call(w.client, "read_thread", { thread_id: sent.thread_id, after: cursor })).structuredContent;
    expect(after.thread.questions.map((q: any) => [q.key, q.state])).toEqual(sent.questions.map((q: any) => [q.key, "closed"]));
  });

  test("a message addressed to one session says so: to you, or to another session", () => {
    const base = {
      id: "msg_01M5C00000000000000000000A",
      project_id: "prj_x",
      thread_id: "msg_01M5C00000000000000000000B",
      reply_to: null,
      author: { kind: "person" as const },
      subject: null,
      body: "Over to you.",
      created_at: "2026-10-19T12:00:00.000Z",
      resolved_at: null,
      idempotency_key: null,
      to: { host: "claude-code", session: "ses_b" },
    } as InboxMessageWire;
    const context = () => ({ previousId: null, previousDate: null, rootId: base.thread_id });
    expect(agentMessage(base, "window", "ses_b").to).toEqual({ host: "claude-code", session: "ses_b", you: true });
    expect(messageText(agentMessage(base, "window", "ses_b"), context()).split("\n")[0]).toContain(" · to you");
    expect(messageText(agentMessage(base, "window", "ses_a"), context()).split("\n")[0]).toContain(" · to another session (Claude Code ses_b)");
  });

  test("a question-only message's line shows its first prompt; message_id from another thread with thread_id is refused; Shown counts what a range read shows", async () => {
    const w = await world();
    const sent = (await call(w.client, "send_message", { project_path: w.project, body: ":::question\nWhich backoff?\n\n- [ ] Exponential\n- [ ] Fixed\n:::", agent_session: "ses_q" })).structuredContent;
    for (let i = 0; i < 7; i++) await call(w.client, "send_message", { reply_to: sent.message_id, body: `Progress ${i}.`, agent_session: "ses_q" });
    const read = await call(w.client, "read_thread", { thread_id: sent.thread_id });
    expect(read.structuredContent.thread.earlier[0].words).toBe("Which backoff?");
    expect(read.content[0]!.text).not.toContain('":::question"');
    const other = (await call(w.client, "send_message", { project_path: w.project, body: "Elsewhere.", thread: "other", agent_session: "ses_q" })).structuredContent;
    expect(await refused(w.client, "read_thread", { thread_id: sent.thread_id, message_id: other.message_id })).toBe(
      `validation_error: message_id: ${other.message_id} is in thread ${other.thread_id}, not ${sent.thread_id}; pass one of them.`,
    );
    const back = await call(w.client, "read_thread", { thread_id: sent.thread_id, before: sent.message_id, limit: 3 });
    expect(back.structuredContent.window).toMatchObject({ full: 0, newest: 0, lines: 0, left_out: 8 });
    expect(back.content[0]!.text).toContain("Shown: 0 in full (the newest 0) and 0 earlier as one line each.");
  });

  test("search writes nothing for a folder the Inbox has never seen: no project is made, and the answer says why there are no results", async () => {
    const w = await world();
    await call(w.client, "send_message", { project_path: w.project, body: "The backoff is exponential.", agent_session: "ses_s" });
    const fresh = join(w.root, "never-seen");
    mkdirSync(fresh, { recursive: true });
    const projects = w.server.store.listProjects().length;
    const cursor = w.server.store.cursor();
    const found = await call(w.client, "search", { query: "backoff", project_path: fresh });
    expect(found.structuredContent).toMatchObject({ total: 0, results: [] });
    expect(found.content[0]!.text).toStartWith('No message matches "backoff" in ');
    expect(found.content[0]!.text).toContain("No Inbox thread has been written from this folder's project yet; pass all_projects");
    expect(w.server.store.listProjects().length).toBe(projects);
    expect(w.server.store.cursor()).toBe(cursor);
    expect((await call(w.client, "search", { query: "backoff", project_path: fresh, all_projects: true })).structuredContent.total).toBe(1);
  });

  test("read_thread participants excludes permission prompt (perm:) messages", async () => {
    const w = await world();
    const sent = (await call(w.client, "send_message", { project_path: w.project, body: "Starting work.", agent_session: "ses_main", agent_host: "claude-code", agent_name: "Claude Code" })).structuredContent;
    const proj = w.server.store.projectByRoot(w.project)!;
    w.server.store.sendMessage({
      project_id: proj.id,
      reply_to: sent.message_id,
      permission: true,
      author: { kind: "agent", host: "claude-code", session: "perm:ses_main", name: "Claude Code" },
      body: ":::question\nClaude Code wants to run a command\n\n- [ ] Allow once\n- [ ] Deny\n:::",
    });
    const read = await call(w.client, "read_thread", { thread_id: sent.thread_id, agent_session: "ses_main" });
    expect(read.structuredContent.thread.participants).toEqual([
      { kind: "agent", name: "Claude Code", messages: 1, you: true },
    ]);
  });
});
