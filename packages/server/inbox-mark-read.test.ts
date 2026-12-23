/**
 * Mark read through the Inbox's real doors: `POST /api/inbox/threads/:id/read`
 * and `/unread` on a running Inbox (temp data dir, loopback), the agent side
 * over the official MCP client. Guards as for `/seen`: same origin and the
 * page's serverSession. The set-aside note waits out the Undo window
 * (shortened here) and reaches the agent like a reply.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxListRow, InboxListSection, InboxQuestion } from "@plannotator/core/inbox-types";
import { INBOX_REOPENED_HEADING, INBOX_SET_ASIDE_HEADING, inboxStillOpenRevise } from "@plannotator/core/inbox-questions";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const DELAY = 150;

async function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-markread-")));
  roots.push(root);
  const project = join(root, "billing");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), setAsideDelayMs: DELAY });
  servers.push(server);
  const client = new Client({ name: "inbox-mark-read-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const sent = (await client.callTool({
    name: "send_message",
    arguments: {
      project_path: project,
      agent_session: "ses_mr",
      agent_name: "Claude Code",
      body: [
        "Before I build the list:",
        "",
        ":::question",
        "Which layout should the invoice list use?",
        "",
        "Stopped: the list cannot be built without this.",
        "",
        "- [ ] Cards",
        "- [ ] A dense table",
        ":::",
      ].join("\n"),
    },
  })) as { structuredContent: { thread_id: string; message_id: string } };
  return { server, client, project, threadId: sent.structuredContent.thread_id, messageId: sent.structuredContent.message_id };
}

const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
const post = (server: InboxServer, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

async function rowOf(server: InboxServer, threadId: string): Promise<InboxListRow> {
  const model = (await (await fetch(url(server, "/api/inbox/threads"))).json()) as { sections: InboxListSection[] };
  return model.sections.flatMap((s) => s.threads).find((r) => r.thread_id === threadId)!;
}

/** The thread's newest message, as the agent reads it. */
async function lastMessage(client: Client, threadId: string): Promise<{ body: string }> {
  const read = (await client.callTool({ name: "read_thread", arguments: { thread_id: threadId, agent_session: "ses_mr" } })) as {
    structuredContent: { thread: { messages: { body: string }[] } };
  };
  return read.structuredContent.thread.messages.at(-1)!;
}

async function questionsOf(server: InboxServer, threadId: string): Promise<InboxQuestion[]> {
  const model = (await (await fetch(url(server, `/api/inbox/threads/${threadId}`))).json()) as { thread: { messages: { questions?: InboxQuestion[] }[] } };
  return model.thread.messages.flatMap((m) => m.questions ?? []);
}

describe("POST /api/inbox/threads/:id/read and /unread", () => {
  test("read moves the row to Quiet with its question closed; unread moves it back", async () => {
    const { server, threadId } = await setup();
    expect((await rowOf(server, threadId)).section).toBe("stopped");
    const res = await post(server, `/api/inbox/threads/${threadId}/read`, { serverSession: server.serverSession });
    expect(res.status).toBe(200);
    const { thread } = (await res.json()) as { thread: InboxListRow };
    expect(thread.section).toBe("quiet");
    expect(thread.read_at).not.toBeNull();
    expect((await questionsOf(server, threadId))[0]).toMatchObject({ state: "closed", answer: { skipped: true } });

    const back = await post(server, `/api/inbox/threads/${threadId}/unread`, {});
    expect(back.status).toBe(200);
    expect(((await back.json()) as { thread: InboxListRow }).thread.section).toBe("stopped");
    expect((await questionsOf(server, threadId))[0]).toMatchObject({ state: "open", answer: null });
  });

  test("the same guards as /seen: a cross-site page, another session's tab, a GET, an unknown thread", async () => {
    const { server, threadId } = await setup();
    const cross = await post(server, `/api/inbox/threads/${threadId}/read`, {}, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" });
    expect(cross.status).toBe(403);
    const stale = await post(server, `/api/inbox/threads/${threadId}/read`, { serverSession: "an-older-inbox" });
    expect(stale.status).toBe(409);
    expect((await fetch(url(server, `/api/inbox/threads/${threadId}/read`))).status).toBe(405);
    expect((await post(server, "/api/inbox/threads/msg_00000000000000000000000000/read", {})).status).toBe(404);
    // Nothing above changed the thread.
    expect((await rowOf(server, threadId)).section).toBe("stopped");
  });

  test("an archived thread refuses with 409", async () => {
    const { server, threadId, messageId } = await setup();
    await post(server, `/api/inbox/messages/${messageId}/resolve`, { resolved: true });
    const res = await post(server, `/api/inbox/threads/${threadId}/read`, {});
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("thread_resolved");
  });

  test("after the Undo window the asking agent gets one set-aside note, which read_thread returns", async () => {
    const { server, client, threadId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, {});
    // Inside the window nothing was written.
    expect(server.store.thread(threadId)!.messages).toHaveLength(1);
    await Bun.sleep(DELAY + 400);
    const messages = server.store.thread(threadId)!.messages;
    expect(messages).toHaveLength(2);
    expect(messages[1]!.body.split("\n")[0]).toBe(INBOX_SET_ASIDE_HEADING);
    const read = await lastMessage(client, threadId);
    expect(read.body).toContain("Which layout should the invoice list use?");
    expect((await rowOf(server, threadId)).section).toBe("quiet");
  });

  test("Undo after the note went: the agent gets one reopened note", async () => {
    const { server, threadId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, {});
    await Bun.sleep(DELAY + 400);
    await post(server, `/api/inbox/threads/${threadId}/unread`, {});
    const messages = server.store.thread(threadId)!.messages;
    expect(messages.map((m) => m.body.split("\n")[0])).toEqual([messages[0]!.body.split("\n")[0], INBOX_SET_ASIDE_HEADING, INBOX_REOPENED_HEADING]);
  });

  test("archived inside the window, then unarchived: the note still goes", async () => {
    const { server, threadId, messageId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, {});
    await post(server, `/api/inbox/messages/${messageId}/resolve`, { resolved: true });
    await Bun.sleep(DELAY + 400);
    // Archived: nothing goes while the thread is archived.
    expect(server.store.thread(threadId)!.messages).toHaveLength(1);
    await post(server, `/api/inbox/messages/${messageId}/resolve`, { resolved: false });
    await Bun.sleep(DELAY + 400);
    const messages = server.store.thread(threadId)!.messages;
    expect(messages).toHaveLength(2);
    expect(messages[1]!.body.split("\n")[0]).toBe(INBOX_SET_ASIDE_HEADING);
  });

  test("Undo inside the window: the agent is never told", async () => {
    const { server, threadId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, {});
    await post(server, `/api/inbox/threads/${threadId}/unread`, {});
    await Bun.sleep(DELAY + 400);
    expect(server.store.thread(threadId)!.messages).toHaveLength(1);
  });
});

describe("POST /api/inbox/messages/:id/reply with a skip list (approval inbox-explicit-skip)", () => {
  test("Skip them on a words-only Send skips the listed question, and the row leaves the top", async () => {
    const { server, threadId, messageId } = await setup();
    const key = server.store.questionsOf(messageId)[0]!.key;
    const res = await post(server, `/api/inbox/messages/${messageId}/reply`, {
      idempotency_key: "k-1",
      words: "Redo the design.",
      questions: [],
      skip: [key],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply: { body: string }; questions: InboxQuestion[] };
    expect(body.reply.body.split("\n")[0]).toBe("Skipped 1 question.");
    expect(body.questions[0]).toMatchObject({ state: "sent", answer: { skipped: true, by_reply: true } });
    // Decisions were removed: a Send's answer names none.
    expect(Object.keys(body).sort()).toEqual(["message_id", "questions", "replayed", "reply"]);
    expect((await rowOf(server, threadId)).section).toBe("sent");
  });

  test("a skip-only Send whose questions closed meanwhile is a 200 no-op, not a refusal", async () => {
    const { server, threadId, messageId } = await setup();
    const key = server.store.questionsOf(messageId)[0]!.key;
    await post(server, `/api/inbox/threads/${threadId}/read`, {});
    const res = await post(server, `/api/inbox/messages/${messageId}/reply`, { idempotency_key: "k-2", questions: [], skip: [key] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reply: null, nothing_to_send: true });
    expect(server.store.thread(threadId)!.messages).toHaveLength(1);
    // Without a skip list an empty Send is still refused, as before.
    expect((await post(server, `/api/inbox/messages/${messageId}/reply`, { idempotency_key: "k-3", questions: [] })).status).toBe(422);
  });

  test("skip_unanswered is ignored: words with it skip nothing; alone it is an empty Send (422)", async () => {
    const { server, threadId, messageId } = await setup();
    const res = await post(server, `/api/inbox/messages/${messageId}/reply`, { idempotency_key: "k-1", words: "Later.", questions: [], skip_unanswered: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { questions: InboxQuestion[] }).questions[0]).toMatchObject({ state: "open", answer: null });
    expect((await post(server, `/api/inbox/messages/${messageId}/reply`, { idempotency_key: "k-2", questions: [], skip_unanswered: true })).status).toBe(422);
    expect((await rowOf(server, threadId)).section).toBe("stopped");
  });

  test("a skip list that is not a list is refused; a key the message does not have is left out and the words go", async () => {
    const { server, threadId, messageId } = await setup();
    expect((await post(server, `/api/inbox/messages/${messageId}/reply`, { idempotency_key: "k-1", words: "x", skip: "all" })).status).toBe(422);
    // A stale card's key never blocks a Send (the owner, 2026-12-17).
    const stale = await post(server, `/api/inbox/messages/${messageId}/reply`, { idempotency_key: "k-2", words: "x", skip: ["q-00000000"] });
    expect(stale.status).toBe(200);
    expect(((await stale.json()) as { dropped: unknown[] }).dropped).toEqual([expect.objectContaining({ key: "q-00000000", reason: "not_found" })]);
    expect(server.store.thread(threadId)!.messages).toHaveLength(2);
  });
});

describe("POST /api/inbox/messages/:id/reply with words only (approval inbox-words-only-reply)", () => {
  const STILL_OPEN = `No question answered yet; it is still open. Don't re-ask it; the person will answer in the Inbox. ${inboxStillOpenRevise(1)}`;

  test("Keep open: the question stays open and read_thread hands the agent the words and the still-open line", async () => {
    const { server, client, threadId, messageId } = await setup();
    const res = await post(server, `/api/inbox/messages/${messageId}/reply`, {
      idempotency_key: "k-1",
      words: "Received, I'll answer later.",
      questions: [],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reply: { body: string }; questions: InboxQuestion[] };
    expect(body.reply.body).toBe(`Received, I'll answer later.\n\n${STILL_OPEN}`);
    expect(body.questions[0]).toMatchObject({ state: "open", answer: null });
    expect((await rowOf(server, threadId)).section).toBe("stopped");
    expect((await lastMessage(client, threadId)).body).toBe(`Received, I'll answer later.\n\n${STILL_OPEN}`);
  });

  test("no skip list at all: the same reply", async () => {
    const { server, messageId } = await setup();
    const res = await post(server, `/api/inbox/messages/${messageId}/reply`, { idempotency_key: "k-1", words: "Still thinking." });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { reply: { body: string } }).reply.body).toBe(`Still thinking.\n\n${STILL_OPEN}`);
  });
});

describe("read_thread on a reply that answers several messages (approval inbox-explicit-skip)", () => {
  test("each message's questions say sent, and the reply says what was skipped", async () => {
    const { server, client, project, threadId, messageId } = await setup();
    const second = (await client.callTool({
      name: "send_message",
      arguments: { project_path: project, agent_session: "ses_mr", agent_name: "Claude Code", reply_to: messageId, body: ":::question\nShip tonight?\n\n- [ ] Yes\n- [ ] No\n:::" },
    })) as { structuredContent: { message_id: string } };
    const secondId = second.structuredContent.message_id;
    const [first] = server.store.questionsOf(messageId);
    const [next] = server.store.questionsOf(secondId);
    const res = await post(server, `/api/inbox/messages/${secondId}/reply`, {
      idempotency_key: "k-1",
      questions: [{ key: next!.key, revision: 0, answer: { v: 1, key: next!.key, kind: next!.kind, prompt: next!.prompt, selected: ["Yes"] } }],
      skip: [{ message_id: messageId, key: first!.key }],
    });
    expect(res.status).toBe(200);
    const read = (await client.callTool({ name: "read_thread", arguments: { thread_id: threadId, agent_session: "ses_mr" } })) as { content: { text: string }[] };
    const text = read.content[0]!.text;
    expect(text).toContain(`Q1 ${first!.key} sent`);
    expect(text).toContain(`Q1 ${next!.key} sent`);
    expect(text).toContain("Skipped by the person");
  });
});

describe("POST /api/inbox/threads/:id/mark-unread", () => {
  test("a thread marked read comes back bold and no longer read; its question reopens and the agent is told nothing", async () => {
    const { server, threadId, messageId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, { serverSession: server.serverSession });
    const res = await post(server, `/api/inbox/threads/${threadId}/mark-unread`, { serverSession: server.serverSession });
    expect(res.status).toBe(200);
    const answer = (await res.json()) as { thread: InboxListRow; wrote: boolean; through_seq: number };
    // Back where its question puts it: the agent said it is stopped on it (as after `/unread`, above).
    expect(answer.thread).toMatchObject({ read_at: null, section: "stopped", unread: true });
    expect(answer.wrote).toBe(true);
    expect(answer.through_seq).toBe(server.store.messageCursor(messageId));
    expect((await rowOf(server, threadId)).read_at).toBeNull();
    expect((await questionsOf(server, threadId)).map((q) => q.state)).toEqual(["open"]);
    // Nothing is set aside any more, so no set-aside note goes.
    await Bun.sleep(DELAY + 400);
    expect(server.store.thread(threadId)!.messages).toHaveLength(1);
    expect((await rowOf(server, threadId)).unread).toBe(true);
  });

  test("`undo: true` puts the same Mark read back with its question closed; once told, Mark unread then Undo sends the agent nothing", async () => {
    const { server, threadId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, { serverSession: server.serverSession });
    await Bun.sleep(DELAY + 400);
    // The set-aside note went: the agent was told.
    expect(server.store.thread(threadId)!.messages).toHaveLength(2);
    const read = server.store.message(threadId)!;
    await post(server, `/api/inbox/threads/${threadId}/mark-unread`, { serverSession: server.serverSession });
    expect((await questionsOf(server, threadId)).map((q) => q.state)).toEqual(["open"]);
    const undo = (await (await post(server, `/api/inbox/threads/${threadId}/mark-unread`, { serverSession: server.serverSession, undo: true })).json()) as { thread: InboxListRow; wrote: boolean };
    expect(undo.wrote).toBe(true);
    expect(server.store.message(threadId)!.person_read_seq).toBe(read.person_read_seq);
    expect(undo.thread.read_at).toBe(read.person_read_at ?? null);
    expect((await questionsOf(server, threadId)).map((q) => q.state)).toEqual(["closed"]);
    await Bun.sleep(DELAY + 400);
    expect(server.store.thread(threadId)!.messages).toHaveLength(2);
    // A second Undo has nothing to put back.
    expect(((await (await post(server, `/api/inbox/threads/${threadId}/mark-unread`, { serverSession: server.serverSession, undo: true })).json()) as { wrote: boolean }).wrote).toBe(false);
  });

  test("once told, Mark unread with no Undo sends one reopened note after the Undo window", async () => {
    const { server, threadId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, { serverSession: server.serverSession });
    await Bun.sleep(DELAY + 400);
    await post(server, `/api/inbox/threads/${threadId}/mark-unread`, { serverSession: server.serverSession });
    expect(server.store.thread(threadId)!.messages).toHaveLength(2);
    await Bun.sleep(DELAY + 400);
    const notes = server.store.thread(threadId)!.messages.filter((m) => (m.reopened?.length ?? 0) > 0);
    expect(notes).toHaveLength(1);
  });

  test("`look_only: true` takes the look alone: a standing Mark read and its closed question stay", async () => {
    const { server, threadId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, { serverSession: server.serverSession });
    const answer = (await (await post(server, `/api/inbox/threads/${threadId}/mark-unread`, { serverSession: server.serverSession, look_only: true })).json()) as { thread: InboxListRow; wrote: boolean };
    expect(answer.wrote).toBe(true);
    expect(answer.thread.read_at).not.toBeNull();
    expect(answer.thread).toMatchObject({ section: "new", unread: true });
    expect((await questionsOf(server, threadId)).map((q) => q.state)).toEqual(["closed"]);
  });

  test("a second click writes nothing and says so", async () => {
    const { server, threadId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, { serverSession: server.serverSession });
    await post(server, `/api/inbox/threads/${threadId}/mark-unread`, { serverSession: server.serverSession });
    const again = await post(server, `/api/inbox/threads/${threadId}/mark-unread`, { serverSession: server.serverSession });
    expect(((await again.json()) as { wrote: boolean }).wrote).toBe(false);
    expect((await questionsOf(server, threadId)).map((q) => q.state)).toEqual(["open"]);
    expect((await rowOf(server, threadId)).read_at).toBeNull();
  });

  test("Mark all as read names a row whose look was taken back in `looked`, and its Undo takes the look back again without reopening the question", async () => {
    const { server, threadId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/read`, { serverSession: server.serverSession });
    // An older Inbox's Mark unread left the Mark read standing with its look taken back.
    server.store.takeLookBack(threadId);
    const projectId = (await rowOf(server, threadId)).project.id;
    const batch = (await (await post(server, `/api/inbox/projects/${projectId}/read`, { serverSession: server.serverSession })).json()) as { batch: { read: string[]; looked: string[] } };
    expect(batch.batch).toEqual({ read: [], looked: [threadId] });
    expect((await rowOf(server, threadId)).section).toBe("quiet");
    await post(server, `/api/inbox/projects/${projectId}/unread`, { serverSession: server.serverSession, threads: batch.batch.read, looked: batch.batch.looked });
    expect((await rowOf(server, threadId)).section).toBe("new");
    expect((await questionsOf(server, threadId)).map((q) => q.state)).toEqual(["closed"]);
  });

  test("the same guards as /read: a cross-site page, another session's tab, a GET, an unknown thread, an archived one", async () => {
    const { server, threadId, messageId } = await setup();
    await post(server, `/api/inbox/threads/${threadId}/seen`, {});
    const cross = await post(server, `/api/inbox/threads/${threadId}/mark-unread`, {}, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" });
    expect(cross.status).toBe(403);
    expect((await post(server, `/api/inbox/threads/${threadId}/mark-unread`, { serverSession: "an-older-inbox" })).status).toBe(409);
    expect((await fetch(url(server, `/api/inbox/threads/${threadId}/mark-unread`))).status).toBe(405);
    expect((await post(server, "/api/inbox/threads/msg_00000000000000000000000000/mark-unread", {})).status).toBe(404);
    // `undo` and `look_only` are booleans: anything else is refused, not taken as a plain Mark unread.
    for (const bad of [{ undo: "yes" }, { look_only: 1 }]) {
      const refused = await post(server, `/api/inbox/threads/${threadId}/mark-unread`, bad);
      expect(refused.status).toBe(422);
      expect(((await refused.json()) as { code: string }).code).toBe("validation_error");
    }
    // Nothing above changed the look.
    expect((await rowOf(server, threadId)).unseen).toBe(0);
    await post(server, `/api/inbox/messages/${messageId}/resolve`, { resolved: true });
    const archived = await post(server, `/api/inbox/threads/${threadId}/mark-unread`, {});
    expect(archived.status).toBe(409);
    expect(((await archived.json()) as { code: string }).code).toBe("thread_resolved");
  });
});
