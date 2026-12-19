/**
 * The Inbox's connection bridge (plan step 6), proved through its real doors:
 * a running server on loopback, the agent writing through the official MCP
 * SDK client, the person's Send through the window's own route, and the
 * connection's long-poll and acknowledgement through real `fetch` / raw TCP.
 * Every test uses its own temp data dir.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxRunSteps } from "@plannotator/core/inbox-run-steps";
import type { InboxThread } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_EVENT_PATH, INBOX_BRIDGE_POLL_PATH, INBOX_BRIDGE_STEPS_EVENT, INBOX_BRIDGE_WORDS_EVENT, INBOX_STEPS_WANTED_FIELD, parseInboxBridgeCommands } from "@plannotator/shared/inbox/connection";
import { fakeLaunchHost } from "../../tests/helpers/fake-launch-host";
import { startInboxServer, type InboxServer } from "./inbox";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup(): Promise<{ server: InboxServer; client: Client; project: string; dataDir: string }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-bridge-")));
  roots.push(root);
  const project = join(root, "api");
  mkdirSync(project, { recursive: true });
  const dataDir = join(root, "data");
  const server = await startInboxServer({ dataDir });
  servers.push(server);
  const client = new Client({ name: "inbox-bridge-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  return { server, client, project, dataDir };
}

async function agentSends(client: Client, project: string, session: string, body: string, replyTo?: string): Promise<{ message_id: string; thread_id: string }> {
  const result = await client.callTool({
    name: "send_message",
    arguments: { body, project_path: project, agent_session: session, agent_host: "claude-code", agent_name: "Claude Code", ...(replyTo ? { reply_to: replyTo } : {}) },
  });
  return result.structuredContent as { message_id: string; thread_id: string };
}

async function personReplies(server: InboxServer, messageId: string, words: string): Promise<string> {
  const response = await fetch(`http://127.0.0.1:${server.port}/api/inbox/messages/${messageId}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: `send-${messageId}`, words }),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { reply: { id: string } }).reply.id;
}

function bridge(server: InboxServer, path: string, body: unknown): Promise<Response> {
  return fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify(body),
  });
}

async function poll(server: InboxServer, session: string, waitMs = 0) {
  const response = await bridge(server, INBOX_BRIDGE_POLL_PATH, { session, waitMs });
  expect(response.status).toBe(200);
  return parseInboxBridgeCommands(await response.text());
}

async function thread(server: InboxServer, threadId: string): Promise<InboxThread> {
  return ((await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${threadId}`)).json()) as { thread: InboxThread }).thread;
}

/** A raw HTTP/1.1 request, so Host and Origin are exactly what the test sends. */
function raw(port: number, lines: string[], body: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let data = "";
    socket.on("data", (chunk) => (data += chunk.toString("utf8")));
    socket.on("error", reject);
    socket.on("end", () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0)));
    socket.write([...lines, "Content-Type: application/json", `Content-Length: ${Buffer.byteLength(body)}`, "Connection: close", "", ""].join("\r\n") + body);
  });
}

describe("Inbox connection bridge", () => {
  test("a held poll answers the moment the person sends, with the reply verbatim for the asking session only", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(client, project, "session-a", "Ship the retry worker today?");
    await agentSends(client, project, "session-b", "Another session's question.");

    const started = Date.now();
    const held = poll(server, "session-a", 20_000);
    const other = poll(server, "session-b", 1_500);
    await Bun.sleep(300);
    const replyId = await personReplies(server, asked.message_id, "Yes, ship it.\n\nBut keep the flag off.");
    const commands = await held;

    expect(Date.now() - started).toBeLessThan(5_000);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ type: "reply", id: replyId, thread_id: asked.thread_id, reply_to: asked.message_id, subject: null });
    expect(commands[0]!.body).toContain("Yes, ship it.\n\nBut keep the flag off.");
    expect(commands[0]!.url).toBe(`${server.url}#thread=${asked.thread_id}`);
    // Another session's poll is not woken by it, and waits out its own hold.
    expect(await other).toEqual([]);
  });

  test("a poll with nothing waiting holds for its wait, and never beyond 25 s", async () => {
    const { server } = await setup();
    const started = Date.now();
    expect(await poll(server, "nobody", 600)).toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(550);
  });

  test("the reply is handed out on every poll until delivered; delivered, the thread records it and the Sent band reads it as read", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(client, project, "session-a", "Which region?");
    const replyId = await personReplies(server, asked.message_id, "us-east-1");

    expect((await poll(server, "session-a")).map((c) => c.id)).toEqual([replyId]);
    expect((await poll(server, "session-a")).map((c) => c.id)).toEqual([replyId]);

    const delivered = await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "session-a", host: "claude-code", type: "delivered", id: replyId });
    expect(delivered.status).toBe(200);
    expect(await poll(server, "session-a")).toEqual([]);
    // Idempotent: a second acknowledgement (a lost answer, another process) changes nothing.
    expect((await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "session-a", host: "claude-code", type: "delivered", id: replyId })).status).toBe(200);

    const after = await thread(server, asked.thread_id);
    const reply = after.messages.find((m) => m.id === replyId)!;
    expect(reply.delivery).toMatchObject({ state: "delivered", host: "claude-code", session: "session-a" });
    const rows = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads`)).json()) as { sections: { id: string; threads: { thread_id: string; sent: { checked_at: string | null } | null }[] }[] };
    const row = rows.sections.flatMap((s) => s.threads.map((t) => ({ ...t, section: s.id }))).find((t) => t.thread_id === asked.thread_id)!;
    // "Delivered to Claude Code, <time>": the agent has the reply, so the row leaves Sent.
    expect(row.section).toBe("quiet");
    expect(row.sent?.checked_at).toBe(reply.delivery!.at);

    // "Replied": the asking session's answer lands after the delivered reply.
    await agentSends(client, project, "session-a", "Done: deployed to us-east-1.", replyId);
    const replied = await thread(server, asked.thread_id);
    expect(replied.messages.at(-1)?.author).toMatchObject({ kind: "agent", session: "session-a" });
  });

  test("a reply the agent already read through the MCP is not woken again", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(client, project, "session-a", "Merge now?");
    await personReplies(server, asked.message_id, "Merge.");
    await client.callTool({ name: "read_thread", arguments: { thread_id: asked.thread_id, agent_session: "session-a" } });
    expect(await poll(server, "session-a")).toEqual([]);
  });

  test("an acknowledgement for another session's reply is refused and changes nothing", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(client, project, "session-a", "Rename the table?");
    const replyId = await personReplies(server, asked.message_id, "No.");
    const wrong = await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "session-b", host: "claude-code", type: "delivered", id: replyId });
    expect(wrong.status).toBe(422);
    expect((await poll(server, "session-a")).map((c) => c.id)).toEqual([replyId]);
    expect((await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "session-a", type: "seen", id: replyId })).status).toBe(422);
    expect((await bridge(server, INBOX_BRIDGE_POLL_PATH, { waitMs: 0 })).status).toBe(422);
  });

  test("the doors: the registry token, a loopback Host naming this port, and no Origin", async () => {
    const { server } = await setup();
    const body = JSON.stringify({ session: "s", waitMs: 0 });
    const at = (headers: string[]) => raw(server.port, [`POST ${INBOX_BRIDGE_POLL_PATH} HTTP/1.1`, ...headers], body);
    expect(await at([`Host: 127.0.0.1:${server.port}`])).toBe(401);
    expect(await at([`Host: 127.0.0.1:${server.port}`, "Authorization: Bearer wrong-token-wrong-token-wrong-token"])).toBe(401);
    expect(await at([`Host: 127.0.0.1:${server.port + 1}`, `Authorization: Bearer ${server.token}`])).toBe(403);
    expect(await at([`Host: evil.example:${server.port}`, `Authorization: Bearer ${server.token}`])).toBe(403);
    expect(await at([`Host: 127.0.0.1:${server.port}`, `Authorization: Bearer ${server.token}`, `Origin: http://127.0.0.1:${server.port}`])).toBe(403);
    expect(await at([`Host: 127.0.0.1:${server.port}`, `Authorization: Bearer ${server.token}`])).toBe(200);
    expect(await raw(server.port, [`GET ${INBOX_BRIDGE_POLL_PATH} HTTP/1.1`, `Host: 127.0.0.1:${server.port}`, `Authorization: Bearer ${server.token}`], "")).toBe(405);
  });

  test("a reply waits for its session across an Inbox restart (nothing is queued in memory)", async () => {
    const { server, client, project, dataDir } = await setup();
    const asked = await agentSends(client, project, "session-a", "Keep the old endpoint?");
    const replyId = await personReplies(server, asked.message_id, "Keep it one more release.");
    await client.close();
    clients.length = 0;
    server.stop();
    servers.length = 0;
    const again = await startInboxServer({ dataDir });
    servers.push(again);
    expect((await poll(again, "session-a")).map((c) => c.id)).toEqual([replyId]);
  });
  // Step 8, New message. The failure this guards: the window lists a session
  // of another project, or hands the person's message to a session they did
  // not pick.
  test("New message: polls make sessions live per project (a connection without project_path counts where it wrote); the message goes to the picked session only", async () => {
    const { server, client, project } = await setup();
    const elsewhere = join(project, "..", "other");
    mkdirSync(elsewhere, { recursive: true });
    const asked = await agentSends(client, project, "session-a", "Run finished.");
    const live = async () =>
      ((await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${asked.thread_id}/sessions`)).json()) as {
        sessions: { session: string; busy: boolean | null; wrote_thread: boolean }[];
      }).sessions;
    expect(await live()).toEqual([]);

    // session-a sends no project_path: live here because it wrote here. session-b says where it works; session-c works elsewhere.
    await bridge(server, INBOX_BRIDGE_POLL_PATH, { session: "session-a", host: "pi", waitMs: 0 });
    await bridge(server, INBOX_BRIDGE_POLL_PATH, { session: "session-b", host: "claude-code", waitMs: 0, project_path: project, busy: false, idle_since: 1_000 });
    await bridge(server, INBOX_BRIDGE_POLL_PATH, { session: "session-c", host: "claude-code", waitMs: 0, project_path: elsewhere, busy: false });
    expect(await live()).toMatchObject([
      { session: "session-a", busy: null, wrote_thread: true },
      { session: "session-b", busy: false, wrote_thread: false },
    ]);
    // A turn starts in session-b.
    expect((await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "session-b", host: "claude-code", type: "state", busy: true })).status).toBe(200);
    expect((await live()).find((s) => s.session === "session-b")?.busy).toBe(true);

    const send = (session: string) =>
      fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${asked.thread_id}/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverSession: server.serverSession, session, body: "Add a header row.", idempotency_key: `nm-${session}` }),
      });
    expect((await send("session-c")).status).toBe(409);
    const sent = await send("session-b");
    expect(sent.status).toBe(200);
    const message = ((await sent.json()) as { message: { id: string } }).message;
    expect(await poll(server, "session-a")).toEqual([]);
    expect(await poll(server, "session-c")).toEqual([]);
    expect(await poll(server, "session-b")).toMatchObject([{ type: "message", id: message.id, reply_to: null, subject: "Run finished.", body: "Add a header row." }]);
    expect((await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "session-a", host: "pi", type: "delivered", id: message.id })).status).toBe(422);
    expect((await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "session-b", host: "claude-code", type: "delivered", id: message.id })).status).toBe(200);
    expect((await thread(server, asked.thread_id)).messages.at(-1)).toMatchObject({
      id: message.id,
      to: { host: "claude-code", session: "session-b" },
      delivery: { state: "delivered", host: "claude-code", session: "session-b" },
    });
    expect(await poll(server, "session-b")).toEqual([]);
  });
  // Review blocker B1 (PR 1764). The failure this guards: another session's
  // read_thread on the same thread took the person's message to the session
  // they picked, which then never got it.
  test("New message: another session's read settles nothing; only the addressee gets it, by its wake", async () => {
    const { server, client, project } = await setup();
    const asked = await agentSends(client, project, "session-two", "Run finished.");
    await bridge(server, INBOX_BRIDGE_POLL_PATH, { session: "session-one", host: "claude-code", waitMs: 0, project_path: project, busy: false });
    const sent = await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${asked.thread_id}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, session: "session-one", body: "For the first session only.", idempotency_key: "nm-b1" }),
    });
    const message = ((await sent.json()) as { message: { id: string } }).message;
    // A read of the thread by session-two settles nothing.
    await client.callTool({ name: "read_thread", arguments: { thread_id: asked.thread_id, agent_session: "session-two" } });
    expect(await poll(server, "session-two")).toEqual([]);
    expect((await poll(server, "session-one")).map((c) => c.id)).toEqual([message.id]);
    // The addressee's wake is its delivery: no turn after it.
    expect((await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "session-one", host: "claude-code", type: "delivered", id: message.id })).status).toBe(200);
    expect(await poll(server, "session-one")).toEqual([]);
    expect((await thread(server, asked.thread_id)).messages.at(-1)?.delivery).toMatchObject({ host: "claude-code", session: "session-one" });
  });
});

// Rolling lines: a Claude Code session the Inbox started is asked for its steps, and only its own are heard.
describe("steps from a launched Claude Code session", () => {
  const restore: (() => void)[] = [];
  afterEach(() => {
    for (const undo of restore.splice(0).reverse()) undo();
  });

  function setEnv(name: string, value: string | undefined) {
    const before = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    restore.push(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }

  async function until(check: () => boolean | Promise<boolean>) {
    for (let i = 0; i < 400 && !(await check()); i++) await Bun.sleep(5);
    expect(await check()).toBe(true);
  }

  // "t3": Claude Code in a T3 Code thread the Inbox started polls and writes as that thread.
  test.each(["claude-code", "t3"])("a launched Claude Code session (as %s) is asked for its steps and they reach its lines; no other session is asked or heard", async (host) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-run-steps-bridge-")));
    restore.push(() => rmSync(root, { recursive: true, force: true }));
    const dataDir = join(root, "data");
    const folder = join(root, "ledger");
    mkdirSync(dataDir);
    mkdirSync(folder);
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ inboxLaunch: { enabled: true } }));
    setEnv("PLANNOTATOR_DATA_DIR", dataDir);
    setEnv("PLANNOTATOR_TEST_SANDBOX", dataDir);
    setEnv("HOME", join(root, "home"));
    setEnv("PLANNOTATOR_INBOX_TAILSCALE", undefined);
    setEnv("PLANNOTATOR_RELAY_URL", "http://127.0.0.1:9");
    const fake = fakeLaunchHost({ agent: "claude-code" });
    const server = await startInboxServer({ dataDir, binaryPath: null, phones: false, launchHosts: () => [fake.host] });
    restore.push(() => server.stop());
    const base = `http://127.0.0.1:${server.port}`;
    const project = server.store.ensureProject({ name: "ledger", root: folder });
    const { token } = JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf8")) as { token: string };
    const bridge = (path: string, body: Record<string, unknown>) =>
      fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const poll = async (session: string, host: string, waitMs: number) => (await (await bridge(INBOX_BRIDGE_POLL_PATH, { session, host, project_path: folder, waitMs })).json()) as Record<string, unknown>;
    const steps = async (launchId: string) => ((await (await fetch(`${base}/api/inbox/launch/${launchId}/steps`)).json()) as { steps: InboxRunSteps | null }).steps;

    const sent = await fetch(`${base}/api/inbox/messages`, {
      method: "POST",
      headers: { Origin: base, "Content-Type": "application/json" },
      body: JSON.stringify({ to: { launch: { agent: "claude-code", project_id: project.id } }, body: "Retry the nightly sync.", idempotency_key: "00000000-0000-4000-8000-000000000001", serverSession: server.serverSession }),
    });
    expect(sent.status).toBe(200);
    const { message } = (await sent.json()) as { message: { id: string } };
    await until(() => !!server.store.message(message.id)?.launch?.session);
    const launched = server.store.message(message.id)!;
    const session = launched.launch!.session!;
    const launchId = launched.launch!.id;

    // Asked on an answer at once, and on a held poll's answer.
    expect((await poll(session, host, 0))[INBOX_STEPS_WANTED_FIELD]).toBe(true);
    expect((await poll(session, host, 50))[INBOX_STEPS_WANTED_FIELD]).toBe(true);
    // Never another session, nor this one's id under another host's name.
    expect((await poll("ses-person", "claude-code", 0))[INBOX_STEPS_WANTED_FIELD]).toBeUndefined();
    expect((await poll(session, "codex", 0))[INBOX_STEPS_WANTED_FIELD]).toBeUndefined();

    const event = (from: string, host: string, events: unknown[]) => bridge(INBOX_BRIDGE_EVENT_PATH, { session: from, host, type: INBOX_BRIDGE_STEPS_EVENT, events });
    expect((await event("ses-person", "claude-code", [{ kind: "turn_start" }, { kind: "tool", id: "toolu_x", name: "Read" }])).status).toBe(200);
    expect((await event(session, "codex", [{ kind: "turn_start" }, { kind: "tool", id: "toolu_y", name: "Read" }])).status).toBe(200);
    await Bun.sleep(300);
    expect(await steps(launchId)).toBeNull();

    expect((await event(session, host, [{ kind: "turn_start" }, { kind: "tool", id: "toolu_1", name: "Read", input: { file_path: "/w/sync.ts" } }])).status).toBe(200);
    await until(async () => (await steps(launchId))?.steps.map((step) => step.label).join() === "Read sync.ts");
  });
});

// The turn's last words: the agent's message when an Inbox item began the turn and it said nothing in that thread.
describe("an agent's last words of a turn", () => {
  test("become its message once; never when it wrote in the thread that turn, nor for a turn the Inbox did not begin", async () => {
    const { server, client, project } = await setup();
    const session = "session-words";
    const say = (body: Record<string, unknown>) => bridge(server, INBOX_BRIDGE_EVENT_PATH, { session, host: "claude-code", ...body });
    const words = async (text: string) => ((await (await say({ type: INBOX_BRIDGE_WORDS_EVENT, text })).json()) as { posted: boolean }).posted;
    const take = async (id: string) => {
      const handed = parseInboxBridgeCommands(await (await bridge(server, INBOX_BRIDGE_POLL_PATH, { session, host: "claude-code", project_path: project, waitMs: 0 })).text());
      expect(handed.map((c) => c.id)).toContain(id);
      expect((await say({ type: "delivered", id })).status).toBe(200);
      expect((await say({ type: "state", busy: true })).status).toBe(200);
    };
    const idle = () => say({ type: "state", busy: false, idle_since: Date.now() });
    const bodies = async (threadId: string) => (await thread(server, threadId)).messages.map((m) => m.body);

    const asked = await agentSends(client, project, session, "Which retry delay?");
    await take(await personReplies(server, asked.message_id, "Try 500 ms."));
    expect(await words("Set it to 500 ms and pushed.")).toBe(true);
    expect(await words("Set it to 500 ms and pushed.")).toBe(false);
    const after = await thread(server, asked.thread_id);
    expect(after.messages.map((m) => m.body)).toEqual(["Which retry delay?", "Try 500 ms.", "Set it to 500 ms and pushed."]);
    expect(after.messages.at(-1)!.author).toMatchObject({ kind: "agent", host: "claude-code", session, name: "Claude Code" });

    await idle();
    const second = await personReplies(server, after.messages.at(-1)!.id, "And the cap?");
    await take(second);
    await agentSends(client, project, session, "Capped at 30 s.", second);
    expect(await words("Done: capped at 30 s, and I told the thread.")).toBe(false);

    await idle();
    expect((await say({ type: "state", busy: true })).status).toBe(200);
    expect(await words("Words from a turn the person began in the terminal.")).toBe(false);
    expect(await bodies(asked.thread_id)).toEqual(["Which retry delay?", "Try 500 ms.", "Set it to 500 ms and pushed.", "And the cap?", "Capped at 30 s."]);
  });
});
