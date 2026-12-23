/**
 * Send later through a real Inbox: the person's scheduled reply is nowhere an agent can read before its time, then
 * goes once through the reply route itself (the in-process Send), and a bare call's words wait for the person's OK.
 */
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Result = { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, any> };

test("a scheduled reply: unseen by the agent until its time, then sent once as the person's reply", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-later-")));
  roots.push(root);
  const folder = join(root, "harbor");
  mkdirSync(folder, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), phones: false });
  servers.push(server);
  const client = new Client({ name: "inbox-later-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Result;
  const asked = await call("send_message", { project_path: folder, agent_session: "ses_fern", body: "Should I bump the API version?" });
  const messageId = asked.structuredContent.message_id as string;
  const threadId = (asked.structuredContent.thread_id as string) ?? messageId;
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: Record<string, unknown>, window = true) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...(window ? { Origin: base } : {}) }, body: JSON.stringify({ ...(window ? { serverSession: server.serverSession } : {}), ...body }) });

  const words = "Yes, bump it to v3 tomorrow.";
  const made = await post("/api/inbox/later", { kind: "reply", message_id: messageId, send_at: new Date(Date.now() + 1500).toISOString(), request: { words, questions: [], idempotency_key: "window-key" } });
  expect(made.status).toBe(200);
  const { later } = (await made.json()) as { later: { id: string; state: string } };
  expect(later.state).toBe("waiting");

  // A bare call is a command's: its words wait for the person's OK and never go by themselves.
  const bare = await post("/api/inbox/later", { kind: "reply", message_id: messageId, send_at: new Date(Date.now() + 1000).toISOString(), request: { words: "Sneaky", questions: [] }, by: "Bob Tully" }, false);
  expect(((await bare.json()) as { later: { needs_ok?: boolean } }).later.needs_ok).toBe(true);
  expect((await post(`/api/inbox/later/${((await (await fetch(`${base}/api/inbox/later`)).json()) as { later: { id: string; needs_ok?: boolean }[] }).later.find((l) => l.needs_ok)!.id}`, { op: "ok" }, false)).status).toBe(403);

  // Before its time: not in the thread, not in the agent's read.
  const before = await call("read_thread", { thread_id: threadId, agent_session: "ses_fern", project_path: folder });
  expect(JSON.stringify(before)).not.toContain("bump it to v3");
  expect(server.store.thread(threadId)!.messages.some((m) => m.body.includes("v3"))).toBe(false);

  await Bun.sleep(3500);
  const seen = ((await (await fetch(`${base}/api/inbox/later/${later.id}`)).json()) as { later: unknown }).later;
  expect(JSON.stringify(seen)).toContain('"state":"sent"');
  const sent = server.store.thread(threadId)!.messages.filter((m) => m.author.kind === "person");
  expect(sent.map((m) => m.body)).toEqual([words]);
  const row = ((await (await fetch(`${base}/api/inbox/later/${later.id}`)).json()) as { later: { state: string; sent?: { message_id: string } } }).later;
  expect(row.state).toBe("sent");
  expect(row.sent?.message_id).toBe(sent[0]!.id);
  // Sending it again (a retry, a second check) answers the same message: still one.
  expect((await post(`/api/inbox/later/${later.id}`, { op: "send_now" })).status).toBe(409);
  expect(server.store.thread(threadId)!.messages.filter((m) => m.body === words)).toHaveLength(1);
  expect(server.store.thread(threadId)!.messages.some((m) => m.body === "Sneaky")).toBe(false);
});

test("archived while it waited: it is kept, and Try again brings the thread back and sends it once", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-later-archived-")));
  roots.push(root);
  const folder = join(root, "harbor");
  mkdirSync(folder, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), phones: false });
  servers.push(server);
  const client = new Client({ name: "inbox-later-archived-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const asked = (await client.callTool({ name: "send_message", arguments: { project_path: folder, agent_session: "ses_fern", body: "Should I bump the API version?" } })) as Result;
  const messageId = asked.structuredContent.message_id as string;
  const base = `http://127.0.0.1:${server.port}`;
  const post = async (path: string, body: Record<string, unknown>) =>
    (await (
      await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) })
    ).json()) as { later: { id: string; state: string; failed?: { code: string } } };
  const words = "Yes, bump it.";
  const { later } = await post("/api/inbox/later", { kind: "reply", message_id: messageId, send_at: new Date(Date.now() + 60_000).toISOString(), request: { words, questions: [] } });
  await post(`/api/inbox/messages/${messageId}/resolve`, { resolved: true });

  const refused = await post(`/api/inbox/later/${later.id}`, { op: "send_now" });
  expect(refused.later.failed?.code).toBe("thread_archived");
  expect(server.store.thread(messageId)!.messages.some((m) => m.body === words)).toBe(false);

  const again = await post(`/api/inbox/later/${later.id}`, { op: "retry" });
  expect(again.later.state).toBe("sent");
  const thread = server.store.thread(messageId)!;
  expect(thread.messages.filter((m) => m.body === words)).toHaveLength(1);
  expect(thread.resolved_at).toBeNull();
});

test("a scheduled New message: a row of the window's list only, never an agent's, kept through a restart, sent once; Cancel gives back a draft", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-later-new-")));
  roots.push(root);
  const folder = join(root, "harbor");
  mkdirSync(folder, { recursive: true });
  const dataDir = join(root, "data");
  let server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  const client = new Client({ name: "inbox-later-new-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  await client.callTool({ name: "send_message", arguments: { project_path: folder, agent_session: "ses_fern", agent_host: "claude-code", body: "Ready when you are." } });
  const base = () => `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: Record<string, unknown>) =>
    fetch(`${base()}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base() }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const listed = async () => ((await (await fetch(`${base()}/api/inbox/threads`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json()) as { sections: { threads: { thread_id: string; later?: unknown }[] }[] }).sections.flatMap((s) => s.threads);
  // ses_fern is running: its bridge polls (a New message to an agent that is not running is refused, as Send's is).
  const live = () =>
    fetch(`${base()}/api/inbox/bridge/poll`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify({ session: "ses_fern", host: "claude-code", project_path: folder, started_at: Date.now() - 60_000, busy: false, waitMs: 0 }) });
  await live();
  const words = "Add a retry budget to the webhook worker.";
  const schedule = async (body: string, ms: number) =>
    ((await (await post("/api/inbox/later", { kind: "new", send_at: new Date(Date.now() + ms).toISOString(), request: { to: { host: "claude-code", session: "ses_fern" }, body } })).json()) as { later: { id: string } }).later.id;
  const id = await schedule(words, 4000);

  // The window's list has its row; the agent's own list and search never see the words.
  expect((await listed()).find((row) => row.thread_id === id)?.later).toBeTruthy();
  const agentSees = JSON.stringify(await client.callTool({ name: "read_thread", arguments: { project_path: folder, agent_session: "ses_fern" } }));
  expect(agentSees).toContain("Ready when you are");
  expect(agentSees).not.toContain("retry budget");
  expect(server.store.listRows().some((row) => row.thread_id === id)).toBe(false);

  // A restart while it waits: still waiting, then sent once at its time.
  server.stop();
  server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  expect((await listed()).some((row) => row.thread_id === id)).toBe(true);
  await live();
  await Bun.sleep(6000);
  const record = ((await (await fetch(`${base()}/api/inbox/later/${id}`)).json()) as { later: { state: string; sent?: { thread_id: string } } }).later;
  expect(record).toMatchObject({ state: "sent" });
  expect(server.store.thread(record.sent!.thread_id)!.messages.filter((m) => m.body.includes("retry budget"))).toHaveLength(1);
  expect((await listed()).some((row) => row.thread_id === id)).toBe(false);

  // Cancel: the row goes and its words come back as a New message draft.
  const other = await schedule("Drop the old bulk retry endpoint.", 86_400_000);
  const cancelled = (await (await post(`/api/inbox/later/${other}`, { op: "cancel", put_back: true })).json()) as { draft?: { body: string; to: { session: string } | null } };
  expect(cancelled.draft).toMatchObject({ body: "Drop the old bulk retry endpoint.", to: { session: "ses_fern" } });
  expect((await listed()).some((row) => row.thread_id === other)).toBe(false);
}, 30_000);

test("a scheduled reply's files survive the upload sweep for as long as it waits; once cancelled they are swept, once sent they are the message's", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-later-files-")));
  roots.push(root);
  const folder = join(root, "harbor");
  mkdirSync(folder, { recursive: true });
  const dataDir = join(root, "data");
  let server = await startInboxServer({ dataDir, phones: false });
  servers.push(server);
  const restart = async () => {
    server.stop();
    server = await startInboxServer({ dataDir, phones: false });
    servers.push(server);
    await server.uploadsSwept;
  };
  const base = () => `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: Record<string, unknown>) =>
    fetch(`${base()}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: base() }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
  const client = new Client({ name: "inbox-later-files-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const asked = (await client.callTool({ name: "send_message", arguments: { project_path: folder, agent_session: "ses_fern", body: "Which log should I read?" } })) as Result;
  const messageId = asked.structuredContent.message_id as string;
  const upload = async (name: string) =>
    ((await (await fetch(`${base()}/api/inbox/uploads?name=${name}&serverSession=${server.serverSession}`, { method: "POST", body: "worker log, line 1" })).json()) as { upload: { upload_id: string } }).upload.upload_id;
  const pending = (id: string) => join(dataDir, "inbox", "uploads", "pending", `${id}.json`);
  // Older than the sweep's day, as a message scheduled for next week is by the time it waits a while.
  const ageOut = (id: string) => writeFileSync(pending(id), JSON.stringify({ ...JSON.parse(readFileSync(pending(id), "utf8")), created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() }));
  const schedule = async (words: string, file: string) =>
    ((await (await post("/api/inbox/later", { kind: "reply", message_id: messageId, send_at: new Date(Date.now() + 7 * 86_400_000).toISOString(), request: { words, questions: [], uploads: [file] } })).json()) as { later: { id: string } }).later.id;

  const kept = await upload("worker.log");
  const sentFile = await upload("deploy.log");
  const cancelledId = await schedule("Read this one.", kept);
  const sentId = await schedule("And this one.", sentFile);
  ageOut(kept);
  ageOut(sentFile);
  // The sweep at start and the hourly one both run through a restart: a waiting message's files stay.
  await restart();
  await restart();
  expect(existsSync(pending(kept))).toBe(true);
  expect(existsSync(pending(sentFile))).toBe(true);

  // Sent: the file is the message's own, and stays through the sweep.
  expect((await post(`/api/inbox/later/${sentId}`, { op: "send_now" })).status).toBe(200);
  await restart();
  const reply = server.store.message(((await (await fetch(`${base()}/api/inbox/later/${sentId}`)).json()) as { later: { sent: { message_id: string } } }).later.sent.message_id)!;
  expect(reply.attachments?.map((a) => a.name)).toEqual(["deploy.log"]);
  expect(existsSync(reply.attachments![0]!.path)).toBe(true);

  // Cancelled with nothing naming its file (no box took it back): swept as any day-old upload.
  expect((await post(`/api/inbox/later/${cancelledId}`, { op: "cancel" })).status).toBe(200);
  expect(existsSync(pending(kept))).toBe(true);
  await restart();
  expect(existsSync(pending(kept))).toBe(false);
}, 30_000);
