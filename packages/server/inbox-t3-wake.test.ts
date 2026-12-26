/**
 * The T3 Code wake (inbox-t3-wake.ts), through the Inbox's real doors: a T3
 * thread's send_message over MCP as the shim sends it, the person's reply
 * route, and a scripted T3 MCP endpoint behind a grant saved the way
 * `plannotator t3 login` saves it. No T3 server is run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { T3Credentials } from "@plannotator/t3-code/auth";
import type { T3Rpc } from "@plannotator/t3-code/t3-client";
import type { InboxThread } from "@plannotator/core/inbox-types";
import { INBOX_WAKES_META_KEY } from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";
import { INBOX_ASKER_RESTART_GRACE_MS } from "./inbox-sessions";
import { INBOX_REPLY_ARRIVES_TEXT, INBOX_REPLY_READ_LATER_TEXT, INBOX_REPLY_T3_WHILE_RUNNING_TEXT, inboxSubagentThreadText } from "./inbox-mcp";
import { t3CeilingOfScope, t3GrantModeOf } from "./inbox-t3-wake";
import { type FakeT3, startFakeT3, type T3Access, type T3RuntimeMode, T3_THREAD_ID_FORMS, t3ScopeOf } from "../../tests/helpers/fake-t3";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const THREAD = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const ENDPOINT = new URL("http://127.0.0.1:3773/mcp");

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A T3 environment that has `threads`; `fail` makes the next sends throw that text. */
function fakeT3(threads: string[]) {
  const sends: Record<string, unknown>[] = [];
  const attempts: unknown[] = [];
  /** `gate`: a send waits on it once T3 has it (`attempts`), so a test holds that send in flight. */
  const state = { fail: null as string | null, down: false, gate: null as Promise<void> | null };
  const rpc: T3Rpc = {
    async call(name, args) {
      const threadId = args.threadId as string;
      if (state.down) throw new Error("fetch failed");
      if (!threads.includes(threadId)) throw new Error(`T3 ${name}: The thread was not found.`);
      if (name === "t3_thread_read") {
        return {
          thread: { threadId, projectId: "p", status: "idle", activeRunId: null, latestRunId: null, itemCount: 0, worktreePath: null, archived: false, pendingRequestCount: 0 },
          recentRuns: [], items: [], nextPosition: null, hasMore: false,
        };
      }
      attempts.push(args.clientRequestId);
      if (state.gate) await state.gate;
      if (state.fail) throw new Error(`T3 ${name}: ${state.fail}`);
      sends.push(args);
      return { threadId, messageId: `m${sends.length}`, runId: "r", status: "queued", delivery: "queued" };
    },
  };
  return { rpc, sends, attempts, state, threads };
}

async function world(options: { grant?: boolean; threads?: string[]; now?: () => number; sessionsNow?: () => number; grantCheckMs?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "plannotator-t3-wake-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const login = (epoch: string) => new T3Credentials(dataDir, ENDPOINT).save({ endpoint: ENDPOINT.href, epoch, tokens: { access_token: "tok", token_type: "Bearer" } });
  if (options.grant !== false) login("e1");
  const t3 = fakeT3(options.threads ?? [THREAD]);
  const server = await startInboxServer({
    dataDir,
    t3Wake: { connect: async () => t3.rpc, ...(options.now ? { now: options.now } : {}), ...(options.grantCheckMs ? { grantCheckMs: options.grantCheckMs } : {}) },
    ...(options.sessionsNow ? { sessionsNow: options.sessionsNow, setAsideDelayMs: 50 } : {}),
  });
  servers.push(server);
  const client = new Client({ name: "claude-code", version: "2.1.316" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const base = `http://127.0.0.1:${server.port}`;
  const send = async (body: string, thread = THREAD, host = "t3") => {
    const result = await client.callTool({ name: "send_message", arguments: { body, project_path: root, agent_session: thread, agent_host: host, agent_name: "T3 Code" } });
    return { ...(result.structuredContent as { message_id: string; thread_id: string }), text: (result.content as { text: string }[])[0]!.text };
  };
  const reply = async (messageId: string, words: string, key = "k1") => {
    const response = await fetch(`${base}/api/inbox/messages/${messageId}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: key, words }),
    });
    return ((await response.json()) as { reply: { id: string } }).reply.id;
  };
  const thread = async (id: string) => ((await (await fetch(`${base}/api/inbox/threads/${id}`)).json()) as { thread: InboxThread }).thread;
  return { server, client, t3, send, reply, thread, login };
}

/** Waits for `done`, up to 3 s. */
async function until(done: () => boolean): Promise<void> {
  for (let waited = 0; !done() && waited < 3_000; waited += 25) await Bun.sleep(25);
}

describe("a reply to a T3 Code thread", () => {
  test("goes in once as a queued T3 turn, and is delivered when T3 takes it", async () => {
    const w = await world();
    const sent = await w.send("Ship the worker today?");
    expect(sent.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    expect((await w.thread(sent.thread_id)).messages[0]).toMatchObject({ author: { host: "t3", session: THREAD }, wakes: true });

    const replyId = await w.reply(sent.message_id, "Yes, ship it.");
    await w.server.t3Wake.sweep();
    await w.server.t3Wake.sweep();

    expect(w.t3.sends).toHaveLength(1);
    const call = w.t3.sends[0]!;
    expect(call).toMatchObject({ threadId: THREAD, mode: "queue" });
    expect(call.clientRequestId).toBe(`plannotator-inbox-${replyId}`);
    const message = String(call.message);
    expect(message.split("\n")[0]).toBe(`Plannotator Inbox: a reply (${replyId})`);
    expect(message).toContain("Yes, ship it.");
    // The tools as an MCP client lists them, never the plannotator_inbox tool T3's agent does not have.
    expect(message).not.toContain("plannotator_inbox");
    expect((await w.thread(sent.thread_id)).messages.at(-1)!.delivery).toMatchObject({ host: "t3", session: THREAD });
  });

  test("a failed send is tried again under the same request id; a thread T3 lost is ended until it calls again", async () => {
    const w = await world();
    const sent = await w.send("Which cache?");
    w.t3.state.fail = "connection reset";
    await w.reply(sent.message_id, "The edge one.");
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toHaveLength(0);
    expect(w.server.t3Wake.status(THREAD)).toBe("alive");

    // T3 lost the thread: ended, and nothing more is tried for it.
    w.t3.state.fail = "The thread was not found.";
    const second = await w.send("Second question?");
    await w.reply(second.message_id, "Second answer.", "k2");
    await w.server.t3Wake.sweep();
    expect(w.server.t3Wake.status(THREAD)).toBe("dead");

    // The thread calls the Inbox again: alive, and both replies go in.
    w.t3.state.fail = null;
    await w.client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, agent_host: "t3", project_path: "/" } });
    await w.server.t3Wake.sweep();
    expect(w.server.t3Wake.status(THREAD)).toBe("alive");
    expect(w.t3.sends.map((call) => String(call.message))).toEqual([expect.stringContaining("The edge one."), expect.stringContaining("Second answer.")]);
    // T3 takes a request id once: the retry of a send that may have landed can never be a second turn.
    expect(w.t3.sends[0]!.clientRequestId).toBe(w.t3.attempts[0]);
  });

  test("a retry that came due stops once the thread is ended: no sweep loop while nothing can be sent", async () => {
    let clock = Date.now();
    const w = await world({ now: () => clock });
    const sent = await w.send("Which cache?");
    w.t3.state.fail = "connection reset";
    await w.reply(sent.message_id, "The edge one.");
    await w.server.t3Wake.sweep();
    clock += 60_000;
    w.t3.state.fail = "The thread was not found.";
    await w.server.t3Wake.sweep();
    expect(w.server.t3Wake.status(THREAD)).toBe("dead");
    // The sweep the store's last line queued runs first: it is work, not a retry.
    await Bun.sleep(0);
    await w.server.t3Wake.sweep();
    let sweeps = 0;
    const pendingFor = w.server.store.pendingRepliesFor.bind(w.server.store);
    w.server.store.pendingRepliesFor = (...args) => (sweeps++, pendingFor(...args));
    await Bun.sleep(100);
    expect(sweeps).toBe(0);
  });

  test("a lookup that could not reach T3 is tried again, never taken for a missing grant", async () => {
    let clock = Date.now();
    const w = await world({ now: () => clock });
    const sent = await w.send("Which cache?");
    w.t3.state.fail = "connection reset";
    await w.reply(sent.message_id, "The edge one.");
    await w.server.t3Wake.sweep();
    // The send failed, and T3 is then down for the lookup too.
    w.t3.state.fail = null;
    w.t3.state.down = true;
    clock += 31_000;
    await w.server.t3Wake.sweep();
    // Back within a minute: the thread is still found, and the reply goes on its next try.
    w.t3.state.down = false;
    expect(await w.server.t3Wake.wakes("t3", THREAD)).toBe(true);
    clock += 61_000;
    await w.server.t3Wake.sweep();
    expect(w.t3.sends.map((call) => String(call.message))).toEqual([expect.stringContaining("The edge one.")]);
  });

  test("a thread no saved grant reaches any more is not offered as one the Inbox wakes", async () => {
    let clock = Date.now();
    const w = await world({ now: () => clock });
    const sent = await w.send("Which cache?");
    expect(w.server.t3Wake.status(THREAD)).toBe("alive");
    w.t3.state.fail = "connection reset";
    await w.reply(sent.message_id, "The edge one.");
    await w.server.t3Wake.sweep();
    // The grant's environment no longer has the thread: T3 answers the next lookup with "not found".
    w.t3.threads.length = 0;
    clock += 31_000;
    await w.server.t3Wake.sweep();
    expect(w.server.t3Wake.status(THREAD)).toBeNull();
  });

  test("without a grant that reaches the thread, the agent is told to read it later and nothing is sent", async () => {
    for (const options of [{ grant: false }, { threads: [] }]) {
      const w = await world(options);
      const sent = await w.send("Anyone there?");
      expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
      await w.reply(sent.message_id, "Here.");
      await w.server.t3Wake.sweep();
      expect(w.t3.sends).toHaveLength(0);
    }
  });

  test("a reply to a thread that sent before any grant reached it goes in once one does, with nothing more from the thread", async () => {
    const w = await world({ grant: false, grantCheckMs: 50 });
    const sent = await w.send("Anyone there?");
    expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    const replyId = await w.reply(sent.message_id, "Here.");
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toHaveLength(0);
    // `plannotator t3 login` runs in another process and tells the Inbox nothing.
    w.login("e1");
    await until(() => w.t3.sends.length > 0);
    expect(w.t3.sends).toEqual([expect.objectContaining({ threadId: THREAD, mode: "queue", clientRequestId: `plannotator-inbox-${replyId}` })]);
    expect((await w.thread(sent.thread_id)).messages.at(-1)!.delivery).toMatchObject({ host: "t3", session: THREAD });
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toHaveLength(1);
  });

  test("a reply to a thread that sent before any grant reached it is not taken by another agent's read meanwhile (#3339)", async () => {
    const w = await world({ grant: false, grantCheckMs: 50 });
    const sent = await w.send("Anyone there?");
    const replyId = await w.reply(sent.message_id, "Here.");
    await w.server.t3Wake.sweep();
    await w.client.callTool({ name: "read_thread", arguments: { thread_id: sent.thread_id, agent_session: "ses_another_reader" } });
    w.login("e1");
    await until(() => w.t3.sends.length > 0);
    expect(w.t3.sends).toEqual([expect.objectContaining({ threadId: THREAD, clientRequestId: `plannotator-inbox-${replyId}` })]);
  });

  test("T3 closed when the thread sent: another agent's read meanwhile does not take the reply, which goes in once T3 answers", async () => {
    let clock = Date.now();
    const w = await world({ now: () => clock });
    w.t3.state.down = true;
    const sent = await w.send("Anyone there?");
    expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    const replyId = await w.reply(sent.message_id, "Here.");
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toHaveLength(0);
    await w.client.callTool({ name: "read_thread", arguments: { thread_id: sent.thread_id, agent_session: "ses_another_reader" } });
    w.t3.state.down = false;
    clock += 61_000;
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toEqual([expect.objectContaining({ threadId: THREAD, clientRequestId: `plannotator-inbox-${replyId}` })]);
  });
});

/**
 * A T3 thread whose Claude runs the Claude Code mod: the mod polls the bridge as host t3 and the thread, and puts
 * the reply in as a turn of the running session itself. The failure these catch: one reply going in twice (the
 * mod's turn and a T3 send), or a reply left waiting once T3 stopped that Claude.
 */
describe("a reply to a T3 thread whose Claude runs the Claude Code mod: one owner", () => {
  async function modWorld(options: { grant?: boolean } = {}) {
    const clock = { now: Date.now() };
    const w = await world({ ...options, sessionsNow: () => clock.now });
    const poll = async () => {
      const response = await fetch(`http://127.0.0.1:${w.server.port}/api/inbox/bridge/poll`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.server.token}` },
        body: JSON.stringify({ session: THREAD, host: "t3", waitMs: 0, tags: true }),
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { commands: { id: string }[] }).commands.map((command) => command.id);
    };
    const delivered = (id: string) =>
      fetch(`http://127.0.0.1:${w.server.port}/api/inbox/bridge/event`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.server.token}` },
        body: JSON.stringify({ session: THREAD, host: "t3", type: "delivered", id }),
      });
    return { ...w, clock, poll, delivered };
  }

  test("while the mod polls, the reply is the mod's: handed out on its poll, never sent through T3, and delivered once", async () => {
    const w = await modWorld();
    await w.poll();
    const sent = await w.send("Ship the worker today?");
    // The send says the reply arrives: the thread's own connection wakes it, grant or not.
    expect(sent.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    const replyId = await w.reply(sent.message_id, "Yes, ship it.");
    await w.server.t3Wake.sweep();
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toHaveLength(0);
    expect(await w.poll()).toEqual([replyId]);
    await w.delivered(replyId);
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toHaveLength(0);
    expect((await w.thread(sent.thread_id)).messages.at(-1)!.delivery).toMatchObject({ host: "t3", session: THREAD });
  });

  test("with no grant at all, a polling thread is told its reply arrives only while T3 keeps it running", async () => {
    const clock = { now: Date.now() };
    const w = await world({ grant: false, sessionsNow: () => clock.now });
    await fetch(`http://127.0.0.1:${w.server.port}/api/inbox/bridge/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.server.token}` },
      body: JSON.stringify({ session: THREAD, host: "t3", waitMs: 0 }),
    });
    const text = (await w.send("Anyone there?")).text;
    expect(text).toContain(INBOX_REPLY_T3_WHILE_RUNNING_TEXT);
    expect(text).not.toContain(INBOX_REPLY_ARRIVES_TEXT);
  });

  test("only a T3 thread the mod wakes, with no grant, gets the while-running line: every other sender's line is unchanged", async () => {
    const ARRIVES = "The person's reply arrives in this session by itself, as a new message once the session is idle: end your turn, or go on with other work.";
    const LOOK = "If it has not arrived when you next work, call read_thread with this thread_id.";
    const LATER = "The person's reply won't arrive in this session by itself. If the person is in this chat, tell them in your reply now: that you put this in their Plannotator Inbox, this link, what you are waiting for, and to tell you here when they have answered. When they next write here, call read_thread with this thread_id before you answer. With no one in the chat, go on with your work and call read_thread with this thread_id later.";
    for (const grant of [false, true]) {
      const w = await world({ grant });
      // `wakes`: the sender's own connection says it wakes the session, as the Claude Code mod and the plugins do.
      const send = async (host: string | undefined, session: string, wakes: boolean) => {
        const result = await w.client.callTool({
          name: "send_message",
          arguments: { body: "Which queue?", project_path: "/tmp", agent_session: session, ...(host ? { agent_host: host } : {}) },
          ...(wakes ? { _meta: { [INBOX_WAKES_META_KEY]: true } } : {}),
        });
        // A Claude Code sender is also asked to name the thread to its subagents: that sentence is Claude Code's alone
        // and comes off here. The thread's link ends the first line; the reply line is the second.
        const text = (result.content as { text: string }[])[0]!.text;
        const own = inboxSubagentThreadText(String((result.structuredContent as { thread_id: string }).thread_id));
        expect(text.includes(own)).toBe(host === "claude-code");
        return text.replace(own, "").split("\n")[1]!;
      };
      const ends = (text: string, line: string) => expect(text === line || text.endsWith(` ${line}`)).toBe(true);
      // An interactive Claude Code session, Pi and OpenCode 2, each woken by its own connection.
      for (const host of ["claude-code", "pi", "opencode"]) ends(await send(host, `ses_${host}`, true), ARRIVES);
      // `claude -p` or another SDK session not under T3: the mod sends without the wake. An MCP-over-HTTP agent.
      ends(await send("claude-code", "ses_headless", false), LATER);
      ends(await send(undefined, "ses_http", false), LATER);
      // Codex with no `codex queue` here is not woken: its line is unchanged.
      ends(await send("codex", "019a0000-0000-7000-8000-000000000001", false), LATER);
      // The T3 thread its mod wakes: unchanged with a grant that reaches it, the while-running line without one.
      const t3 = await send("t3", THREAD, true);
      if (grant) ends(t3, `${ARRIVES} ${LOOK}`);
      else ends(t3, INBOX_REPLY_T3_WHILE_RUNNING_TEXT);
    }
  });

  test("with no grant, once T3 released that Claude, the thread's reply says it waits for a sign-in, and clears when it goes in", async () => {
    const w = await modWorld({ grant: false });
    await w.poll();
    const sent = await w.send("Ship the worker today?");
    const replyId = await w.reply(sent.message_id, "Yes, ship it.");
    await w.server.t3Wake.sweep();
    // The mod's while it polls: nothing holds it.
    expect((await w.thread(sent.thread_id)).messages.at(-1)!.t3_wait ?? null).toBeNull();
    w.clock.now += 31_000;
    await w.server.t3Wake.sweep();
    expect((await w.thread(sent.thread_id)).messages.at(-1)!.t3_wait).toBe("sign_in");
    w.login("e1");
    await w.server.t3Wake.sweep();
    const last = (await w.thread(sent.thread_id)).messages.at(-1)!;
    expect(last.delivery).toMatchObject({ host: "t3", session: THREAD });
    expect(last.t3_wait ?? null).toBeNull();
    expect(w.t3.sends).toEqual([expect.objectContaining({ clientRequestId: `plannotator-inbox-${replyId}` })]);
  });

  test("once the mod stopped polling (T3 released that Claude), the T3 wake sends what still waits, once", async () => {
    const w = await modWorld();
    await w.poll();
    const sent = await w.send("Ship the worker today?");
    const replyId = await w.reply(sent.message_id, "Yes, ship it.");
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toHaveLength(0);
    w.clock.now += 31_000;
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toEqual([expect.objectContaining({ threadId: THREAD, clientRequestId: `plannotator-inbox-${replyId}` })]);
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toHaveLength(1);
  });

  test("a mod that polls again while the T3 wake's send is in flight is not handed that reply", async () => {
    const w = await modWorld();
    await w.poll();
    const sent = await w.send("Ship the worker today?");
    const replyId = await w.reply(sent.message_id, "Yes, ship it.");
    await w.server.t3Wake.sweep();
    // The mod's poll is stale (T3 released that Claude): the T3 wake sends, and T3 holds the send open.
    let release!: () => void;
    w.t3.state.gate = new Promise<void>((resolve) => (release = resolve));
    w.clock.now += 31_000;
    const sweep = w.server.t3Wake.sweep();
    const end = Date.now() + 5_000;
    while (w.t3.attempts.length === 0 && Date.now() < end) await Bun.sleep(5);
    expect(w.t3.attempts).toEqual([`plannotator-inbox-${replyId}`]);
    // A new Claude's mod polls while the send is in flight: it is handed nothing.
    expect(await w.poll()).toEqual([]);
    release();
    await sweep;
    expect(w.t3.sends).toHaveLength(1);
    expect(await w.poll()).toEqual([]);
  });
});

/**
 * The same wake over T3's real wire: the T3 client the Inbox ships (T3Client,
 * streamable HTTP, the saved grant's Bearer token) against a scripted T3 on
 * loopback (tests/helpers/fake-t3.ts).
 */
describe("a reply to a T3 Code thread, over T3's MCP on loopback", () => {
  const fakes: FakeT3[] = [];
  afterEach(() => {
    for (const fake of fakes.splice(0)) fake.stop();
  });

  /**
   * `access` is the mode T3 approved the grant with; `scoped` saves the scope T3 granted for it, as
   * `plannotator t3 login` does (a grant saved without one is a grant whose mode is learned only from a denial).
   */
  async function loopback(options: { token?: string; now?: () => number; access?: T3Access; scoped?: boolean; modes?: Record<string, T3RuntimeMode>; lookupTimeoutMs?: number; grantCheckMs?: number } = {}) {
    const t3 = startFakeT3({ threads: [THREAD, OTHER], ...(options.access ? { access: options.access } : {}), ...(options.modes ? { modes: options.modes } : {}) });
    fakes.push(t3);
    const root = mkdtempSync(join(tmpdir(), "plannotator-t3-loopback-"));
    roots.push(root);
    const dataDir = join(root, "data");
    const grant = new T3Credentials(dataDir, t3.endpoint);
    const login = (epoch: string, token = options.token ?? t3.state.token) =>
      grant.save({ endpoint: t3.endpoint.href, epoch, tokens: { access_token: token, token_type: "Bearer", ...(options.scoped ? { scope: t3ScopeOf(t3.state.access) } : {}) } });
    login("e1");
    const logs: string[] = [];
    const server = await startInboxServer({
      dataDir,
      t3Wake: {
        log: (line) => logs.push(line),
        ...(options.now ? { now: options.now } : {}),
        ...(options.lookupTimeoutMs ? { lookupTimeoutMs: options.lookupTimeoutMs } : {}),
        ...(options.grantCheckMs ? { grantCheckMs: options.grantCheckMs } : {}),
      },
    });
    servers.push(server);
    const client = new Client({ name: "claude-code", version: "2.1.317" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
    clients.push(client);
    const base = `http://127.0.0.1:${server.port}`;
    const send = async (body: string, thread = THREAD) => {
      const result = await client.callTool({ name: "send_message", arguments: { body, project_path: root, agent_session: thread, agent_host: "t3", agent_name: "T3 Code" } });
      return { ...(result.structuredContent as { message_id: string; thread_id: string }), text: (result.content as { text: string }[])[0]!.text };
    };
    const reply = async (messageId: string, words: string, key: string) => {
      const response = await fetch(`${base}/api/inbox/messages/${messageId}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: key, words }),
      });
      return ((await response.json()) as { reply: { id: string } }).reply.id;
    };
    const thread = async (id: string) => ((await (await fetch(`${base}/api/inbox/threads/${id}`)).json()) as { thread: InboxThread }).thread;
    /** Another agent's read_thread, as a session new to the thread. */
    const readAsAnother = (threadId: string) => client.callTool({ name: "read_thread", arguments: { thread_id: threadId, agent_session: "ses_another_reader" } });
    return { t3, server, send, reply, thread, readAsAnother, logs, login, logout: () => grant.forget() };
  }

  test("goes in once under the item's request id, and is delivered when T3 takes it", async () => {
    const w = await loopback();
    const sent = await w.send("Ship the worker today?");
    expect(sent.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    const replyId = await w.reply(sent.message_id, "Yes, ship it.", "k1");
    await w.server.t3Wake.sweep();
    await w.server.t3Wake.sweep();
    expect(w.t3.turns).toEqual([{ threadId: THREAD, message: expect.stringContaining("Yes, ship it."), clientRequestId: `plannotator-inbox-${replyId}`, mode: "queue" }]);
    expect((await w.thread(sent.thread_id)).messages.at(-1)!.delivery).toMatchObject({ host: "t3", session: THREAD });
  });

  test("a send T3 denies for the grant's mode is refused, never retried, and the log names the grant's mode", async () => {
    let clock = Date.now();
    const w = await loopback({ now: () => clock });
    const sent = await w.send("Which cache?");
    w.t3.state.deny = { code: "runtime_mode_escalation_denied", message: "Child runtime mode full-access is broader than parent mode auto." };
    const replyId = await w.reply(sent.message_id, "The edge one.", "k1");
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(1);
    expect(w.t3.turns).toHaveLength(0);
    // Saved for the agent's next read, as an uncertain send is: no backoff, no second try.
    expect(w.server.t3Wake.uncertain(THREAD, replyId)).toBe(true);
    const line = w.logs.find((entry) => entry.includes("runtime_mode_escalation_denied"));
    expect(line).toContain(replyId);
    expect(line).toContain("(auto)");
    expect(line).toContain(`plannotator t3 login --url ${w.t3.endpoint.href}`);
    clock += 11 * 60_000;
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(1);
    // Under this grant the thread is not offered as one the Inbox wakes: its agent is told to read the thread later,
    // and what it gets next is not sent either.
    expect(await w.server.t3Wake.wakes("t3", THREAD)).toBe(false);
    expect(w.server.t3Wake.status(THREAD)).toBeNull();
    const second = await w.send("And the TTL?");
    expect(second.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(1);

    // A new login with a mode that covers the thread: the reply T3 denied goes in under it, then the next one.
    w.t3.state.deny = null;
    w.login("e2");
    const third = await w.send("Ready?");
    expect(third.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    await w.reply(third.message_id, "Go.", "k3");
    await w.server.t3Wake.sweep();
    expect(w.t3.turns.map((turn) => turn.message)).toEqual([expect.stringContaining("The edge one."), expect.stringContaining("Go.")]);
    expect(w.t3.turns[0]!.clientRequestId).toBe(`plannotator-inbox-${replyId}`);
    expect(w.server.t3Wake.uncertain(THREAD, replyId)).toBe(false);
  });

  test("a Read only grant (capability_denied) is named as read-only", async () => {
    const w = await loopback();
    const sent = await w.send("Which cache?");
    w.t3.state.deny = { code: "capability_denied", message: "This tool changes the environment, and this MCP client was approved for read-only access." };
    await w.reply(sent.message_id, "The edge one.", "k1");
    await w.server.t3Wake.sweep();
    expect(w.logs.find((entry) => entry.includes("capability_denied"))).toContain("(read-only)");
    expect(w.t3.sendCalls).toBe(1);
  });

  test("a grant T3 refuses (401) wakes nothing: the agent reads later, and nothing is sent", async () => {
    const w = await loopback({ token: "lapsed" });
    const sent = await w.send("Anyone there?");
    expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    await w.reply(sent.message_id, "Here.", "k1");
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(0);
  });

  test("a grant that lapses after the agent sent: the reply waits, and the log asks for a login once", async () => {
    let clock = Date.now();
    const w = await loopback({ now: () => clock });
    const sent = await w.send("Anyone there?");
    expect(sent.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    // T3 revokes the grant (or its 30 days run out): every request is a 401 from now on.
    w.t3.state.token = "revoked";
    await w.reply(sent.message_id, "Here.", "k1");
    await w.server.t3Wake.sweep();
    clock += 31_000;
    await w.server.t3Wake.sweep();
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(0);
    expect(w.logs.filter((entry) => entry.startsWith(`No T3 grant reaches thread ${THREAD}`) && entry.includes("plannotator t3 login"))).toHaveLength(1);
    expect(await w.server.t3Wake.wakes("t3", THREAD)).toBe(false);
  });

  test("the grant's mode in a denial line is T3's, an interaction mode named as one", () => {
    expect(t3GrantModeOf("T3 t3_thread_send: {\"code\":\"interaction_mode_escalation_denied\",\"message\":\"Child interaction mode default is broader than parent mode plan.\"}")).toBe("interaction mode plan");
    expect(t3GrantModeOf("Child runtime mode full-access is broader than parent mode auto.")).toBe("auto");
    expect(t3CeilingOfScope(t3ScopeOf("read-only"))).toBe("read-only");
    expect(t3CeilingOfScope(t3ScopeOf("auto"))).toBe("below-full-access");
    expect(t3CeilingOfScope(t3ScopeOf("full-access"))).toBe("full-access");
  });

  test("a Read only sign-in promises no wake, from the first message: nothing is sent and the log says why", async () => {
    const w = await loopback({ access: "read-only", scoped: true });
    const sent = await w.send("Which cache?");
    expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    await w.reply(sent.message_id, "The edge one.", "k1");
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(0);
    expect(w.server.t3Wake.status(THREAD)).toBeNull();
    const line = w.logs.find((entry) => entry.includes(`cannot send into thread ${THREAD}`));
    expect(line).toContain("(read-only)");
    expect(line).toContain(`plannotator t3 login --url ${w.t3.endpoint.href}`);
  });

  test("a sign-in below Full access promises no wake into a Full access thread, from the first message", async () => {
    const w = await loopback({ access: "approval-required", scoped: true, modes: { [THREAD]: "full-access", [OTHER]: "approval-required" } });
    const sent = await w.send("Which cache?");
    expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    await w.reply(sent.message_id, "The edge one.", "k1");
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(0);
    expect(w.logs.find((entry) => entry.includes(`cannot send into thread ${THREAD}`))).toContain("grant (below Full access) cannot send into thread");
    expect(w.logs.find((entry) => entry.includes(`cannot send into thread ${THREAD}`))).toContain("(it runs full-access)");
    // A thread the sign-in covers still wakes.
    const other = await w.send("And the TTL?", OTHER);
    expect(other.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    await w.reply(other.message_id, "An hour.", "k2");
    await w.server.t3Wake.sweep();
    expect(w.t3.turns.map((turn) => turn.threadId)).toEqual([OTHER]);
  });

  test("a sign-in saved without its scope learns its mode from T3's first denial, for every thread under it", async () => {
    for (const [access, modes] of [["read-only", {}], ["auto", { [THREAD]: "full-access", [OTHER]: "full-access" }]] as const) {
      const w = await loopback({ access, modes });
      // Nothing says the grant's mode yet: the first message is promised, and T3 denies the send.
      const sent = await w.send("Which cache?");
      expect(sent.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
      await w.reply(sent.message_id, "The edge one.", "k1");
      await w.server.t3Wake.sweep();
      expect(w.t3.sendCalls).toBe(1);
      // From then on no thread the grant does not cover is promised, the denied one or another.
      expect((await w.send("Second?", OTHER)).text).toContain(INBOX_REPLY_READ_LATER_TEXT);
      expect((await w.send("Third?")).text).toContain(INBOX_REPLY_READ_LATER_TEXT);
      await w.server.t3Wake.sweep();
      expect(w.t3.sendCalls).toBe(1);
    }
  });

  test("a T3 error on the lookup (orchestration_error) is not taken for a missing grant: no login line, and tried again", async () => {
    let clock = Date.now();
    const w = await loopback({ now: () => clock });
    const sent = await w.send("Which cache?");
    w.t3.state.token = "restarting";
    await w.reply(sent.message_id, "The edge one.", "k1");
    await w.server.t3Wake.sweep();
    // T3 answers again, but its lookup fails for a moment.
    w.t3.state.token = "t3-test-access";
    w.t3.state.readFailure = { code: "orchestration_error", message: "The operation could not be completed." };
    clock += 31_000;
    await w.server.t3Wake.sweep();
    expect(w.logs.some((entry) => entry.startsWith("No T3 grant reaches thread"))).toBe(false);
    expect(w.logs.some((entry) => entry.startsWith(`T3 could not be reached for thread ${THREAD}`))).toBe(true);
    w.t3.state.readFailure = null;
    clock += 61_000;
    await w.server.t3Wake.sweep();
    expect(w.t3.turns.map((turn) => turn.message)).toEqual([expect.stringContaining("The edge one.")]);
  });

  test("after `plannotator t3 logout`, a thread found before is no longer promised a wake", async () => {
    const w = await loopback();
    expect((await w.send("Which cache?")).text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    expect(w.server.t3Wake.status(THREAD)).toBe("alive");
    w.logout();
    expect(w.server.t3Wake.status(THREAD)).toBeNull();
    expect((await w.send("Still there?")).text).toContain(INBOX_REPLY_READ_LATER_TEXT);
  });

  test("a Read only sign-in, then one that covers the thread: the reply kept for the agent's next read goes in then", async () => {
    const w = await loopback({ access: "read-only", scoped: true, modes: { [THREAD]: "approval-required" }, grantCheckMs: 50 });
    const sent = await w.send("Which cache?");
    expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    const replyId = await w.reply(sent.message_id, "The edge one.", "k1");
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(0);
    // The person signs in again and picks Supervised, as the log line asks.
    w.t3.state.access = "approval-required";
    w.login("e2");
    await until(() => w.t3.turns.length > 0);
    expect(w.t3.turns).toEqual([{ threadId: THREAD, message: expect.stringContaining("The edge one."), clientRequestId: `plannotator-inbox-${replyId}`, mode: "queue" }]);
    expect(w.server.t3Wake.uncertain(THREAD, replyId)).toBe(false);
    expect((await w.thread(sent.thread_id)).messages.at(-1)!.delivery).toMatchObject({ host: "t3", session: THREAD });
  });

  test("a reply T3 denied for a Read only grant goes in, once, under the next login that covers the thread", async () => {
    const w = await loopback({ access: "read-only", grantCheckMs: 50 });
    // No scope saved: the first message is promised, and T3 denies the send.
    const sent = await w.send("Which cache?");
    expect(sent.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    const replyId = await w.reply(sent.message_id, "The edge one.", "k1");
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(1);
    expect(w.server.t3Wake.uncertain(THREAD, replyId)).toBe(true);
    w.t3.state.access = "full-access";
    w.login("e2");
    await until(() => w.t3.turns.length > 0);
    expect(w.t3.turns).toEqual([{ threadId: THREAD, message: expect.stringContaining("The edge one."), clientRequestId: `plannotator-inbox-${replyId}`, mode: "queue" }]);
    expect(w.server.t3Wake.uncertain(THREAD, replyId)).toBe(false);
    await w.server.t3Wake.sweep();
    expect(w.t3.sendCalls).toBe(2);
  });

  test("a thread T3 deleted is ended on T3's own words (\"Thread <id> was not found.\"), not tried again", async () => {
    let clock = Date.now();
    const w = await loopback({ now: () => clock });
    const sent = await w.send("Which cache?");
    w.t3.threads.splice(w.t3.threads.indexOf(THREAD), 1);
    await w.reply(sent.message_id, "The edge one.", "k1");
    await w.server.t3Wake.sweep();
    expect(w.server.t3Wake.status(THREAD)).toBe("dead");
    expect(w.logs.some((entry) => entry.startsWith(`T3 no longer has thread ${THREAD}`))).toBe(true);
    clock += 11 * 60_000;
    await w.server.t3Wake.sweep();
    expect(w.logs.some((entry) => entry.startsWith("T3 send failed"))).toBe(false);
  });

  test("a lapsed grant renewed, or a sign-in raised to the thread's mode: another agent's read meanwhile does not take the reply (#3339)", async () => {
    for (const setup of ["lapsed", "read-only"] as const) {
      const w = await loopback(setup === "lapsed" ? { token: "lapsed", grantCheckMs: 50 } : { access: "read-only", scoped: true, modes: { [THREAD]: "approval-required" }, grantCheckMs: 50 });
      const sent = await w.send("Which cache?");
      expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
      const replyId = await w.reply(sent.message_id, "The edge one.", "k1");
      await w.server.t3Wake.sweep();
      await w.readAsAnother(sent.thread_id);
      if (setup === "read-only") w.t3.state.access = "approval-required";
      w.login("e2", w.t3.state.token);
      await until(() => w.t3.turns.length > 0);
      expect([setup, w.t3.turns]).toEqual([setup, [{ threadId: THREAD, message: expect.stringContaining("The edge one."), clientRequestId: `plannotator-inbox-${replyId}`, mode: "queue" }]]);
    }
  });

  test("T3 too slow for send_message, then restarting at the reply: another agent's read does not take it; once T3 says the thread is gone, it does", async () => {
    let clock = Date.now();
    const w = await loopback({ lookupTimeoutMs: 200, now: () => clock });
    w.t3.state.stallMs = 400;
    const sent = await w.send("Which cache?");
    expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    w.t3.state.stallMs = 0;
    // The lookup goes on after send_message gave up on it, and finds the thread.
    await Bun.sleep(800);
    w.t3.state.token = "restarting";
    const replyId = await w.reply(sent.message_id, "The edge one.", "k1");
    await w.server.t3Wake.sweep();
    expect(w.t3.turns).toHaveLength(0);
    await w.readAsAnother(sent.thread_id);
    w.t3.state.token = "t3-test-access";
    clock += 61_000;
    await w.server.t3Wake.sweep();
    expect(w.t3.turns).toEqual([{ threadId: THREAD, message: expect.stringContaining("The edge one."), clientRequestId: `plannotator-inbox-${replyId}`, mode: "queue" }]);

    // The next reply finds the thread deleted: nothing will send it, so another agent's read settles it, as before.
    w.t3.threads.splice(w.t3.threads.indexOf(THREAD), 1);
    const again = await w.reply(sent.message_id, "Or the origin one.", "k2");
    await w.server.t3Wake.sweep();
    expect(w.server.t3Wake.gone(THREAD)).toBe(true);
    expect(w.server.store.pendingReplies(THREAD).map((m) => m.id)).toEqual([again]);
    await w.readAsAnother(sent.thread_id);
    expect(w.server.store.pendingReplies(THREAD)).toEqual([]);
  });

  test("a T3 that does not answer holds an agent's send_message only a few seconds, and is not promised", async () => {
    const w = await loopback({ lookupTimeoutMs: 300 });
    w.t3.state.stallMs = 5_000;
    const started = Date.now();
    const sent = await w.send("Which cache?");
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    w.t3.state.stallMs = 0;
  });
});

test("a wake T3 Code holds in its queue never says nothing open, since the agent may ask first; the person's words stay", async () => {
  const w = await world();
  const sent = await w.send("A plain update.");
  await w.reply(sent.message_id, "Keep going, nothing open on my side.");
  await w.server.t3Wake.sweep();
  const text = String(w.t3.sends[0]!.message);
  expect(text.split("\n")[2]).toBe(`[Thread ${sent.thread_id}: 2 messages. Your last message was just now]`);
  expect(text.split("nothing open")).toHaveLength(2);
  expect(text).toContain("Keep going, nothing open on my side.");
});

test("a reply moved back to the T3 thread that took its stop notice goes in as its own request, and only that delivers it", async () => {
  const WORDS = "Yours again: use the ARM runner.";
  const clock = { now: Date.now() };
  const w = await world({ sessionsNow: () => clock.now });
  const sent = await w.send("Which runner?");
  const base = `http://127.0.0.1:${w.server.port}`;
  const post = (path: string, body: Record<string, unknown>) =>
    fetch(`${base}/api/inbox/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: w.server.serverSession, ...body }) });
  await fetch(`${base}/api/inbox/bridge/poll`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.server.token}` },
    body: JSON.stringify({ session: "session-new-owner", host: "pi", waitMs: 0, tags: true }),
  });
  const id = ((await (await post(`messages/${sent.message_id}/reply`, { idempotency_key: "k1", words: WORDS, tags: [{ host: "pi", session: "session-new-owner", mode: "handoff" }] })).json()) as { reply: { id: string } }).reply.id;
  const message = async () => (await w.thread(sent.thread_id)).messages.find((m) => m.id === id)!;
  for (let waited = 0; w.t3.sends.length === 0 && waited < 3_000; waited += 25) {
    await w.server.t3Wake.sweep();
    await Bun.sleep(25);
  }
  expect(w.t3.sends).toHaveLength(1);
  expect((await message()).tags?.[0]?.delivery).toBeTruthy();

  clock.now += INBOX_ASKER_RESTART_GRACE_MS + 1;
  await w.send("Still here.");
  expect((await post(`messages/${id}/to`, { to: { host: "t3", session: THREAD } })).status).toBe(200);
  await w.server.t3Wake.sweep();
  await w.server.t3Wake.sweep();

  // T3 took it: that send is what says Delivered, so it is the words.
  expect(w.t3.sends).toHaveLength(2);
  expect(String(w.t3.sends[1]!.message)).toContain(WORDS);
  expect(w.t3.sends[1]!.clientRequestId).not.toBe(w.t3.sends[0]!.clientRequestId);
  expect((await message()).delivery).toMatchObject({ session: THREAD });
}, 30_000);

describe("every form of id T3 gives a thread", () => {
  const FORMS = Object.entries(T3_THREAD_ID_FORMS);

  test.each(FORMS)("a %s thread is promised a wake, and the reply goes in once under the item's request id", async (_form, id) => {
    const w = await world({ threads: [id] });
    const sent = await w.send("Ship the worker today?", id);
    expect(sent.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    expect((await w.thread(sent.thread_id)).messages[0]).toMatchObject({ author: { host: "t3", session: id }, wakes: true });
    const replyId = await w.reply(sent.message_id, "Yes, ship it.");
    await w.server.t3Wake.sweep();
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toEqual([expect.objectContaining({ threadId: id, mode: "queue", clientRequestId: `plannotator-inbox-${replyId}` })]);
    expect((await w.thread(sent.thread_id)).messages.at(-1)!.delivery).toMatchObject({ host: "t3", session: id });
    expect(w.server.t3Wake.status(id)).toBe("alive");
  });

  test("a thread the person tags with @ is woken whatever its form", async () => {
    const tagged = T3_THREAD_ID_FORMS.provider;
    const w = await world({ threads: [THREAD, tagged] });
    await w.send("I can take the infra part.", tagged);
    const sent = await w.send("Which runner?");
    const response = await fetch(`http://127.0.0.1:${w.server.port}/api/inbox/messages/${sent.message_id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: w.server.serverSession, idempotency_key: "k1", words: "The ARM one; check it with the other thread.", tags: [{ host: "t3", session: tagged }] }),
    });
    expect(response.status).toBe(200);
    await w.server.t3Wake.sweep();
    await w.server.t3Wake.sweep();
    expect(w.t3.sends.map((call) => call.threadId).sort()).toEqual([THREAD, tagged].sort());
  });

  test("a tag names a T3 thread's own id only under t3: another host's agent with such an id, or a hostile id, is refused and nothing is written", async () => {
    const w = await world();
    const sent = await w.send("Which runner?");
    // Agents the Inbox knows, so the tags reach the id rule.
    await w.send("Me too.", T3_THREAD_ID_FORMS.delegated, "cursor");
    await w.send("And me.", "a/../b");
    for (const tag of [{ host: "cursor", session: T3_THREAD_ID_FORMS.delegated }, { host: "t3", session: "a/../b" }]) {
      const response = await fetch(`http://127.0.0.1:${w.server.port}/api/inbox/messages/${sent.message_id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverSession: w.server.serverSession, idempotency_key: `k-${tag.host}`, words: "Take a look.", tags: [tag] }),
      });
      expect(response.status).toBe(422);
      expect(((await response.json()) as { code: string }).code).toBe("validation_error");
    }
    expect((await w.thread(sent.thread_id)).messages).toHaveLength(1);
    await w.server.t3Wake.sweep();
    expect(w.t3.sends).toHaveLength(0);
  });

  test("a send held for one thread is that thread's alone, though another thread's id ends in its id", async () => {
    // A provider's native id may end in `.<uuid>`: the held send keyed `<item>.<that id>` is not the UUID thread's.
    const suffixed = `thread:provider:codex:native-thread:resumed.${THREAD}`;
    const w = await world({ threads: [THREAD, suffixed] });
    const asked = await w.send("Which cache?", suffixed);
    w.t3.state.fail = "capability_denied: approved for read-only access";
    const held = await w.reply(asked.message_id, "The edge one.");
    await w.server.t3Wake.sweep();
    expect(w.server.t3Wake.uncertainItems(suffixed)).toEqual([held]);
    expect(w.server.t3Wake.uncertainItems(THREAD)).toEqual([]);
  });
});

test("a reply T3 did not take goes before the next one, at once, and both are delivered", async () => {
  let clock = Date.now();
  const w = await world({ now: () => clock });
  const sent = await w.send("Ship?");
  const words = () => w.t3.sends.map((call) => /FIRST|SECOND/.exec(String(call.message))![0]);
  w.t3.state.fail = "connection reset";
  await w.reply(sent.message_id, "FIRST", "a");
  await w.server.t3Wake.sweep();
  w.t3.state.fail = null;
  clock += 2_000;
  await w.reply(sent.message_id, "SECOND", "b");
  await w.server.t3Wake.sweep();
  expect(words()).toEqual(["FIRST", "SECOND"]);
  expect((await w.thread(sent.thread_id)).messages.slice(1).map((m) => !!m.delivery)).toEqual([true, true]);
});
