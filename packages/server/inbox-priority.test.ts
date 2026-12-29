/**
 * The list's Priority group, the person's side, through the Inbox's real doors
 * on a running Inbox (temp data dir, loopback): Add, Remove and their Undo,
 * kept in `inbox/priority.json` outside the event log, the row's `priority`,
 * an archive dropping the add and its Undo putting it back, a reply keeping
 * it, an add dropping an earlier `off`, `event: priority` to windows and to a linked machine that asks, the
 * window's guards, a phone through its door, and agents never seeing any of it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxListRow, InboxListSection } from "@plannotator/core/inbox-types";
import { startInboxServer, type InboxServer } from "./inbox";

type Json = Record<string, any>;

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

const experimental = process.env.PLANNOTATOR_EXPERIMENTAL;

afterEach(async () => {
  if (experimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
  else process.env.PLANNOTATOR_EXPERIMENTAL = experimental;
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup(extra: Partial<Parameters<typeof startInboxServer>[0]> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-priority-")));
  roots.push(root);
  const project = join(root, "docs");
  mkdirSync(project, { recursive: true });
  const dataDir = join(root, "data");
  const server = await startInboxServer({ dataDir, binaryPath: null, setAsideDelayMs: 60_000, ...extra });
  servers.push(server);
  const client = new Client({ name: "inbox-priority-test", version: "1.0.0" });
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
const priority = (server: InboxServer, threadId: string, body: Record<string, unknown>) => post(server, `/api/inbox/threads/${threadId}/priority`, body);
const rows = async (server: InboxServer, query = "?archived=include") =>
  ((await (await fetch(url(server, `/api/inbox/threads${query}`))).json()) as { sections: InboxListSection[] }).sections.flatMap((s) => s.threads);
const rowOf = async (server: InboxServer, threadId: string, query?: string): Promise<InboxListRow | undefined> => (await rows(server, query)).find((r) => r.thread_id === threadId);
const ASK = ":::question\nWhich index?\n\n- [ ] Pagefind\n- [ ] Orama\n:::";

describe("the Priority route", () => {
  test("Add puts the thread in the ranking as the person's, Remove takes it out, each answer is what Undo writes back; an archived thread is refused", async () => {
    const { server, send } = await setup();
    const a = await send("Release notes draft", "ses_a");
    const before = async (body: Record<string, unknown>) => ((await (await priority(server, a.thread_id, body)).json()) as Json).before;
    const ranking = async () => ((await (await fetch(url(server, "/api/inbox/threads"))).json()) as Json).ranking as Json[];
    const section = (await rowOf(server, a.thread_id))!.section;
    expect(await before({ priority: true })).toEqual({ at: null, off_at: null });
    const [entry] = await ranking();
    expect(entry).toMatchObject({ thread_id: a.thread_id, why: null, urgency: null });
    expect(Number.isNaN(Date.parse(entry!.added))).toBe(false);
    expect(await rowOf(server, a.thread_id)).toMatchObject({ priority: null, ranked: true, section });
    const removed = await before({ priority: false });
    expect(removed).toEqual({ at: entry!.added, off_at: null });
    expect(await ranking()).toEqual([]);
    expect((await rowOf(server, a.thread_id))!.ranked).toBeUndefined();
    await before({ restore: removed });
    expect((await ranking())[0]!.added).toBe(entry!.added);
    expect((await post(server, `/api/inbox/messages/${a.thread_id}/resolve`, { resolved: true })).status).toBe(200);
    expect(await ranking()).toEqual([]);
    expect(((await (await priority(server, a.thread_id, { priority: true })).json()) as Json).code).toBe("thread_resolved");
  });

  test("an add drops an `off` the file holds; a remove keeps it; read again at a restart", async () => {
    const { dataDir, server, send } = await setup();
    const threadId = (await send("Release notes draft", "ses_a")).thread_id;
    const file = join(dataDir, "inbox", "priority.json");
    server.stop();
    servers.splice(servers.indexOf(server), 1);
    writeFileSync(file, JSON.stringify({ v: 1, threads: [], off: [{ thread_id: threadId, at: "2026-11-12T09:00:00.000Z" }] }));
    const again = await startInboxServer({ dataDir, binaryPath: null, setAsideDelayMs: 60_000 });
    servers.push(again);
    expect((await rowOf(again, threadId))!.priority).toBeNull();
    const before = (await (await priority(again, threadId, { priority: true })).json()) as Json;
    expect(before.before).toEqual({ at: null, off_at: "2026-11-12T09:00:00.000Z" });
    expect(again.store.priorities().off).toEqual([]);
    // Undo of that add writes the `off` back.
    await priority(again, threadId, { restore: before.before });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ v: 1, threads: [], off: [{ thread_id: threadId, at: "2026-11-12T09:00:00.000Z" }] });
  });

  test("guards: another site, a stale tab, an unknown thread, a reply's id and a bad body are refused", async () => {
    const { server, send } = await setup();
    const a = await send("Add me", "ses_a");
    const path = `/api/inbox/threads/${a.thread_id}/priority`;
    expect(((await (await post(server, path, { priority: true }, { Origin: "https://evil.example" })).json()) as Json).code).toBe("cross_origin");
    expect((await post(server, path, { priority: true }, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    const stale = await fetch(url(server, path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: "not-this-one", priority: true }) });
    expect(stale.status).toBe(409);
    expect((await priority(server, "msg_01K70000000000000000000099", { priority: true })).status).toBe(404);
    const reply = await send("A second message", "ses_a", a.message_id);
    expect((await priority(server, reply.message_id, { priority: true })).status).toBe(404);
    expect((await post(server, path, { priority: "yes" })).status).toBe(422);
    expect((await post(server, path, {})).status).toBe(422);
    expect((await post(server, path, { priority: true, restore: { at: null, off_at: null } })).status).toBe(422);
    expect((await post(server, path, { restore: { at: "later", off_at: null } })).status).toBe(422);
    expect((await fetch(url(server, path))).status).toBe(405);
    expect(server.store.priorities()).toEqual({ threads: [], off: [], items: [], added: [] });
  });

  test("every open window and a linked machine that asks (`priority=1`) hear `event: priority`; the phone's stream does not", async () => {
    const { server, send } = await setup();
    const a = await send("Add me", "ses_a");
    const read = async (query: string, act: () => Promise<unknown>) => {
      const controller = new AbortController();
      const stream = await fetch(url(server, `/api/inbox/events?cursor=${server.store.cursor()}${query}`), { signal: controller.signal });
      const reader = stream.body!.getReader();
      const decoder = new TextDecoder();
      let text = "";
      while (!text.includes("event: hello")) text += decoder.decode((await reader.read()).value);
      await act();
      const deadline = Date.now() + 1500;
      while (!text.includes("event: priority") && Date.now() < deadline) {
        const chunk = await Promise.race([reader.read(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 200))]);
        if (chunk && chunk.value) text += decoder.decode(chunk.value);
      }
      controller.abort();
      return text;
    };
    server.store.rankPriority(a.thread_id, { why: "w" });
    expect(await read("&window=window-priority-1&permission=granted", () => priority(server, a.thread_id, { priority: false }))).toContain("event: priority\ndata: {}");
    expect(await read("", () => priority(server, a.thread_id, { priority: true }))).not.toContain("event: priority");
    expect(await read("&priority=1", () => priority(server, a.thread_id, { priority: false }))).toContain("event: priority\ndata: {}");
  });

  test("agents never see it, and an add writes no store line", async () => {
    const { server, client, send } = await setup();
    const a = await send("Which search index should the docs use?", "ses_a");
    const cursor = server.store.cursor();
    await priority(server, a.thread_id, { priority: true });
    expect(server.store.cursor()).toBe(cursor);
    const read = await client.callTool({ name: "read_thread", arguments: { thread_id: a.thread_id, agent_session: "ses_a" } });
    const listed = await client.callTool({ name: "read_thread", arguments: { agent_session: "ses_a", asked_by: "anyone" } });
    const searched = await client.callTool({ name: "search", arguments: { query: "search index", agent_session: "ses_a" } });
    for (const answer of [read, listed, searched]) expect(JSON.stringify(answer)).not.toMatch(/\\?"priority\\?"/);
    expect(server.store.listRow(a.thread_id)!.priority).toBeUndefined();
  });

  test("true ranks the thread, false takes it back; a config that still names the old switch changes nothing", async () => {
    process.env.PLANNOTATOR_EXPERIMENTAL = "-priority-ranking";
    const { dataDir, server, client } = await setup();
    const send = async (extra: Record<string, unknown>) =>
      (await client.callTool({ name: "send_message", arguments: { project_path: join(dataDir, "..", "docs"), agent_session: "ses_r", agent_name: "Reviewer", body: ASK, ...extra } })) as { content: { text: string }[]; structuredContent: { thread_id: string } };
    const first = await send({ subject: "PR #88", priority: true });
    const threadId = first.structuredContent.thread_id;
    expect(first.content[0]!.text).toContain("In the Priority list, place 1");
    expect(await rowOf(server, threadId)).toMatchObject({ priority: null, ranked: true });
    expect(server.store.priorities().threads).toEqual([]);
    const out = await send({ reply_to: threadId, body: "Merged.", priority: false });
    expect(out.content[0]!.text).toContain("Your item is out of the Priority list.");
    expect((await rowOf(server, threadId))!.ranked).toBeUndefined();
  });

  test("a phone removes and adds through its door; a repeated key is answered from the door's log", async () => {
    const { server, send } = await setup({ phones: true });
    const a = await send("Add me", "ses_a");
    const made = (await (await fetch(url(server, "/api/inbox/pairing"), { method: "POST", body: "{}" })).json()) as Json;
    const paired = await fetch(url(server, "/api/inbox/device/pair"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: made.offer.code, name: "iPhone", platform: "ios" }),
    });
    expect(paired.status).toBe(201);
    const token = ((await paired.json()) as Json).token as string;
    const door = (path: string, init: { method?: string; body?: unknown } = {}) =>
      fetch(url(server, `/api/inbox/device/${path}`), {
        method: init.method ?? "GET",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    const doorRow = async () => ((await (await door("threads")).json()) as { sections: InboxListSection[] }).sections.flatMap((s) => s.threads).find((r) => r.thread_id === a.thread_id)!;
    expect((await doorRow()).priority).toBeNull();

    server.store.rankPriority(a.thread_id, { why: "w" });
    const write = (body: Json) => door(`threads/${a.thread_id}/priority`, { method: "POST", body });
    const ranked = () => server.store.ranked(a.thread_id);
    const cleared = (await (await write({ priority: false, idempotency_key: "k1" })).json()) as Json;
    expect([cleared.before, ranked()]).toEqual([{ at: null, off_at: null }, false]);
    expect((await write({ restore: cleared.before, idempotency_key: "k2" })).status).toBe(200);
    expect(ranked()).toBe(true);
    expect((await write({ priority: true, idempotency_key: "k3" })).status).toBe(200);
    expect(server.store.priorities().added).toHaveLength(1);
    expect((await doorRow()).priority).toBeNull();

    // A command sent twice (a retry) is answered from the door's log and writes nothing again.
    expect((await write({ priority: false, idempotency_key: "k1" })).headers.get("Idempotent-Replayed")).toBe("true");
    expect(ranked()).toBe(true);
    const noKey = await door(`threads/${a.thread_id}/priority`, { method: "POST", body: { priority: false } });
    expect(noKey.status).toBe(422);
  });
});
