/**
 * Done and Not done through a running Inbox (temp data dir, loopback): the row the list then draws, a question asked
 * after what the window drew refusing the press, and what brings the thread back.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_SET_ASIDE_HEADING } from "@plannotator/core/inbox-questions";
import { inboxRowInDone, type InboxListRow, type InboxListSection } from "@plannotator/core/inbox-types";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup(extra: Partial<Parameters<typeof startInboxServer>[0]> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-done-route-")));
  roots.push(root);
  const project = join(root, "docs");
  mkdirSync(project, { recursive: true });
  const dataDir = join(root, "data");
  const server = await startInboxServer({ dataDir, binaryPath: null, setAsideDelayMs: 60_000, ...extra });
  servers.push(server);
  const client = new Client({ name: "inbox-done-route-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const send = async (body: string, session: string, replyTo?: string) =>
    (
      (await client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: session, agent_name: "Claude Code", body, ...(replyTo ? { reply_to: replyTo } : {}) } })) as {
        structuredContent: { thread_id: string; message_id: string };
      }
    ).structuredContent;
  return { root, dataDir, server, client, send };
}

const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
const post = (server: InboxServer, path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
const press = (server: InboxServer, id: string, body: Record<string, unknown>) => post(server, `/api/inbox/threads/${id}/done`, body);
const rowOf = async (server: InboxServer, id: string): Promise<InboxListRow> =>
  ((await (await fetch(url(server, "/api/inbox/threads?archived=include"))).json()) as { sections: InboxListSection[] }).sections.flatMap((s) => s.threads).find((r) => r.thread_id === id)!;
const ASK = ":::question\nWhich index?\n\n- [ ] Pagefind\n- [ ] Orama\n:::";

test("Done sets the question aside and holds over an agent's plain message; a new question brings it back, and so does the person's reply", async () => {
  const { server, send } = await setup();
  const { thread_id: id } = await send(ASK, "ses_a");
  expect((await press(server, id, { done: true, press: "press-0001", seen_at: (await rowOf(server, id)).last_at })).status).toBe(200);
  expect(await rowOf(server, id)).toMatchObject({ questions: { open: 0 }, unread: false });
  expect(inboxRowInDone(await rowOf(server, id))).toBe(true);

  await send("The index is built.", "ses_a", id);
  expect(inboxRowInDone(await rowOf(server, id))).toBe(true);
  await send(ASK.replace("Which index?", "Ship it now?"), "ses_a", id);
  expect(inboxRowInDone(await rowOf(server, id))).toBe(false);

  await press(server, id, { done: true, press: "press-0002" });
  expect(inboxRowInDone(await rowOf(server, id))).toBe(true);
  expect((await post(server, `/api/inbox/messages/${id}/reply`, { idempotency_key: "done-route-reply", words: "One more thing.", questions: [] })).status).toBe(200);
  expect(inboxRowInDone(await rowOf(server, id))).toBe(false);
});

test("a question asked after what the window drew: nothing is done, the row shows it, and the next press works", async () => {
  const { server, send } = await setup();
  const { thread_id: id } = await send("Building the index.", "ses_a");
  const seen = (await rowOf(server, id)).last_at;
  await Bun.sleep(5);
  await send(ASK, "ses_a", id);
  const refused = (await (await press(server, id, { done: true, press: "press-0003", seen_at: seen })).json()) as { skipped?: string; thread: InboxListRow };
  expect(refused.skipped).toBe("thread_moved_on");
  expect(refused.thread.questions.open).toBe(1);
  expect(inboxRowInDone(await rowOf(server, id))).toBe(false);
  await press(server, id, { done: true, press: "press-0004", seen_at: refused.thread.last_at });
  expect(inboxRowInDone(await rowOf(server, id))).toBe(true);
});

test("Undo by its press gives the question back; a page of another Inbox run, and a press with no id, change nothing", async () => {
  const { server, send } = await setup();
  const { thread_id: id } = await send(ASK, "ses_a");
  expect((await press(server, id, { done: true })).status).toBe(422);
  expect((await press(server, id, { done: true, press: "press-0005", serverSession: "another-run" })).status).toBe(409);
  expect((await rowOf(server, id)).questions.open).toBe(1);
  await press(server, id, { done: true, press: "press-0005" });
  await press(server, id, { undo: "press-0005" });
  expect(await rowOf(server, id)).toMatchObject({ questions: { open: 1 }, unread: true });
  expect(inboxRowInDone(await rowOf(server, id))).toBe(false);
});

test("the same question again after the person closed it: the agent hears no answer is coming, and asking on purpose goes through", async () => {
  const { server, client } = await setup();
  const say = async (body: string, session: string, replyTo?: string) =>
    (await client.callTool({ name: "send_message", arguments: { project_path: roots.at(-1)! + "/docs", agent_session: session, agent_name: "Claude Code", body, ...(replyTo ? { reply_to: replyTo } : {}) } })) as {
      isError?: boolean;
      content: { text: string }[];
      structuredContent: { thread_id: string; message_id: string; posted?: boolean };
    };
  const closings: [string, (id: string) => Promise<Response>, string][] = [
    ["ses_done", (id) => press(server, id, { done: true, press: "press-0006" }), "moved this thread to Done"],
    ["ses_read", (id) => post(server, `/api/inbox/threads/${id}/read`, {}), "set it aside unanswered"],
    ["ses_archive", (id) => post(server, `/api/inbox/messages/${id}/resolve`, { resolved: true }), "archived"],
  ];
  for (const [session, close, said] of closings) {
    const { thread_id: id } = (await say(ASK, session)).structuredContent;
    expect((await close(id)).status).toBe(200);
    const again = await say(ASK, session, id);
    const text = again.content.map((c) => c.text).join("\n");
    expect(again.structuredContent.posted).toBe(false);
    expect(text).toContain(said);
    expect(text).toContain("No answer is coming");
    expect(text).not.toMatch(/was answered|still open/);

    const line = /`(Replaces: [^`]+)`/.exec(text)![1];
    const onPurpose = await say(ASK.replace(":::question", `:::question\n${line}`), session, id);
    expect([session, onPurpose.isError ?? false, onPurpose.content[0]!.text]).toEqual([session, false, expect.any(String)]);
    expect((await rowOf(server, onPurpose.structuredContent.thread_id)).questions.open).toBe(1);
  }
});

test("the agent hears once, after the Undo time, that Done set its question aside; an Undo in time, or no question open, sends nothing", async () => {
  const { server, send } = await setup({ setAsideDelayMs: 1000 });
  const asked = (await send(ASK, "ses_a")).thread_id;
  const undone = (await send(ASK, "ses_b")).thread_id;
  const plain = (await send("The index is built.", "ses_c")).thread_id;
  const notes = async (id: string) =>
    ((await (await fetch(url(server, `/api/inbox/threads/${id}`))).json()) as { thread: { messages: { body: string; author: { kind: string } }[] } }).thread.messages.filter((m) => m.author.kind === "person").map((m) => m.body.split("\n")[0]);
  await press(server, asked, { done: true, press: "press-0007" });
  await press(server, asked, { done: true, press: "press-0007" });
  await press(server, undone, { done: true, press: "press-0008" });
  await press(server, undone, { undo: "press-0008" });
  await press(server, plain, { done: true, press: "press-0009" });
  expect(await notes(asked)).toEqual([]);
  await Bun.sleep(2000);
  expect(await notes(asked)).toEqual([INBOX_SET_ASIDE_HEADING]);
  expect(await notes(undone)).toEqual([]);
  expect(await notes(plain)).toEqual([]);
  expect(inboxRowInDone(await rowOf(server, asked))).toBe(true);
});
