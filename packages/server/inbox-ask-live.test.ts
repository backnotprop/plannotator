/**
 * Ask AI's live answers through a running Inbox on a temp data dir. The person
 * is requests shaped as the window's. The agent is a fake modeled on what the
 * Claude Code mod does (inbox-bridge.test.ts is the model for the connection):
 * it long-polls the connection route saying it can answer, starts the pull
 * client when told a question waits, and posts the client's real events. Where
 * the size or shape of a post matters, the client is the real one, with a host
 * that is `busy` while it has a question, as the mod is.
 *
 * Guards the moments the plan names: first question to a busy agent, no poll in
 * time, agent gone, taken over, older plugin, browser drops and comes back,
 * and that words are neither lost nor sent twice in any of them.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SESSION_ASK_HEADER, type SessionBridge, type SessionBridgeAskRequest, type SessionBridgeSink, type SessionBridgeStatus } from "@plannotator/ai/session-bridge";
import { SESSION_BRIDGE_EVENT_PATH, SESSION_BRIDGE_POLL_PATH } from "@plannotator/ai/session-bridge-pull";
import { runPullSessionBridgeClient } from "@plannotator/ai/session-bridge-pull-client";
import { INBOX_ASK_CUT_NOTE, INBOX_ASK_FILE_MAX, INBOX_ASK_TEXT_MAX, writeInboxAsk, type InboxAskConversation, type InboxAskTurn } from "@plannotator/shared/inbox/ask";
import { INBOX_ASK_POLL_FIELD, INBOX_ASK_WAITS_FIELD, INBOX_BRIDGE_POLL_PATH, inboxAskBridgeBase, parseInboxAskWaits } from "@plannotator/shared/inbox/connection";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { aiSession, fromWindow, postAsk, readAsk, runQuery, type AskAnswer } from "../../tests/helpers/inbox-ask-window";
import { startInboxServer, type InboxServer } from "./inbox";
import { inboxAskSurface } from "./inbox-ask";
import type { InboxAskTimes } from "./inbox-ask-live";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const agents: FakeAgent[] = [];

afterEach(async () => {
  for (const agent of agents.splice(0)) agent.stop();
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup(times: InboxAskTimes = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-ask-live-")));
  roots.push(root);
  const project = join(root, "api");
  mkdirSync(project, { recursive: true });
  const dataDir = join(root, "data");
  const server = await startInboxServer({ dataDir, binaryPath: null, askTimes: { connectWaitMs: 1_500, ...times } });
  servers.push(server);
  const client = new Client({ name: "inbox-ask-live-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  return { server, client, project, dataDir };
}

async function agentSends(client: Client, project: string, session: string, body: string, reply_to?: string): Promise<{ message_id: string; thread_id: string }> {
  const result = await client.callTool({
    name: "send_message",
    arguments: { body, project_path: project, agent_session: session, agent_host: "claude-code", agent_name: "Claude Code", ...(reply_to ? { reply_to } : {}) },
  });
  return result.structuredContent as { message_id: string; thread_id: string };
}

interface AskCommand {
  type: "ask";
  askId: string;
  text: string;
  mode: string;
}

/** A session for the real pull client: `busy` from the moment it has a question until the test ends it. */
function scriptedHost() {
  let status: SessionBridgeStatus = "ready";
  const asks: { request: SessionBridgeAskRequest; sink: SessionBridgeSink }[] = [];
  const bridge: SessionBridge = {
    host: "claude-code",
    modes: { turn: true, transient: false },
    status: () => status,
    ask(request, sink, signal) {
      status = "busy";
      asks.push({ request, sink });
      signal.addEventListener("abort", () => {
        status = "ready";
        sink.error("aborted");
      }, { once: true });
    },
  };
  return { bridge, asks, idle: () => void (status = "ready") };
}

const realClient = (server: InboxServer, session: string, host: ReturnType<typeof scriptedHost>, signal: AbortSignal) =>
  runPullSessionBridgeClient({ baseUrl: `http://127.0.0.1:${server.port}${inboxAskBridgeBase(session)}`, token: server.token, bridge: host.bridge, signal, pollWaitMs: 100, statusIntervalMs: 20, deltaFlushMs: 5 });

/** What a connection with the Ask AI client does, with the parts a test wants to go wrong. */
interface FakeAgent {
  session: string;
  /** Questions that reached the session. */
  asks: AskCommand[];
  /** Cancels that reached the session. */
  cancels: string[];
  clientRuns: () => number;
  /** How the last client ended: "closing", an HTTP status, or null while it runs. */
  clientEnd: () => string | number | null;
  setStatus(status: "ready" | "busy"): Promise<void>;
  event(body: Record<string, unknown>): Promise<Response>;
  answer(askId: string, words: string[]): Promise<void>;
  /** The client process dies with its poll open. */
  dropClient(): void;
  stop(): void;
}

async function fakeAgent(
  server: InboxServer,
  project: string,
  session: string,
  options: { status?: "ready" | "busy"; olderPlugin?: boolean; noClient?: boolean; clientDelayMs?: number; clientPollMs?: number; host?: ReturnType<typeof scriptedHost> } = {},
): Promise<FakeAgent> {
  const stopped = new AbortController();
  let clientStop = new AbortController();
  let status = options.status ?? "ready";
  let runs = 0;
  let running = false;
  let end: string | number | null = null;
  const asks: AskCommand[] = [];
  const cancels: string[] = [];
  const post = (path: string, body: unknown, signal: AbortSignal) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify(body),
      signal,
    });
  const base = inboxAskBridgeBase(session);
  const event = (body: Record<string, unknown>) => post(`${base}${SESSION_BRIDGE_EVENT_PATH}`, body, stopped.signal);

  const runClient = async () => {
    if (running) return;
    running = true;
    runs += 1;
    end = null;
    clientStop = new AbortController();
    const signal = clientStop.signal;
    if (options.clientDelayMs) await Bun.sleep(options.clientDelayMs);
    try {
      if (options.host) await realClient(server, session, options.host, signal);
      while (!options.host && !signal.aborted && !stopped.signal.aborted) {
        const response = await post(`${base}${SESSION_BRIDGE_POLL_PATH}`, { status, modes: { turn: true, transient: false }, waitMs: options.clientPollMs ?? 400 }, signal);
        if (response.status !== 200) {
          end = response.status;
          return;
        }
        const body = (await response.json()) as { commands: (AskCommand | { type: "cancel"; askId: string } | { type: "interrupt"; interruptId: string })[]; closing?: true };
        for (const command of body.commands) {
          if (command.type === "ask" && !asks.some((ask) => ask.askId === command.askId)) {
            asks.push(command);
            await event({ type: "started", askId: command.askId });
          }
          if (command.type === "cancel") cancels.push(command.askId);
          if (command.type === "interrupt") {
            status = "ready";
            await event({ type: "interrupted", interruptId: command.interruptId, ok: true });
          }
        }
        if (body.closing) {
          end = "closing";
          return;
        }
      }
    } catch {
      // Dropped by the test, or the Inbox went away.
    } finally {
      running = false;
    }
  };

  const fields = { session, host: "claude-code", project_path: project, ...(options.olderPlugin ? {} : { [INBOX_ASK_POLL_FIELD]: true }) };
  await (await post(INBOX_BRIDGE_POLL_PATH, { ...fields, waitMs: 0 }, stopped.signal)).text();
  void (async () => {
    try {
      while (!stopped.signal.aborted) {
        const text = await (await post(INBOX_BRIDGE_POLL_PATH, { ...fields, waitMs: 400 }, stopped.signal)).text();
        if (parseInboxAskWaits(text) && !options.noClient) void runClient();
        await Bun.sleep(10);
      }
    } catch {
      // Stopped by the test.
    }
  })();

  const agent: FakeAgent = {
    session,
    asks,
    cancels,
    clientRuns: () => runs,
    clientEnd: () => end,
    async setStatus(next) {
      status = next;
      await event({ type: "status", status: next });
    },
    event,
    async answer(askId, words) {
      for (const word of words) await event({ type: "delta", askId, text: word });
      await event({ type: "done", askId, answer: words.join("") });
    },
    dropClient: () => clientStop.abort(),
    stop() {
      stopped.abort();
      clientStop.abort();
    },
  };
  agents.push(agent);
  return agent;
}

async function ask(server: InboxServer, threadId: string, turnId: string, question = "Why?"): Promise<AskAnswer> {
  const response = await postAsk(server, threadId, turnId, question);
  expect(response.status).toBe(200);
  return (await response.json()) as AskAnswer;
}

async function refused(server: InboxServer, threadId: string, turnId: string): Promise<{ status: number; code: string }> {
  const response = await postAsk(server, threadId, turnId, "Why?");
  return { status: response.status, code: ((await response.json()) as { code: string }).code };
}

const read = readAsk;
const turnsOf = async (server: InboxServer, threadId: string) => (await read(server, threadId)).conversation?.turns ?? [];

async function waitFor(check: () => boolean | Promise<boolean>, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}

/** What the window does after POST /ask: a fresh AI session on the named provider, then the query. */
async function query(server: InboxServer, providerId: string, threadId: string, question = "Why?", busyPolicy?: "wait" | "interrupt") {
  return run(server, await aiSession(server, providerId, threadId), question, busyPolicy);
}

const run = (server: InboxServer, sessionId: string, question = "Why?", busyPolicy?: "wait" | "interrupt") => runQuery(server, sessionId, question, busyPolicy);

describe("a question and its answer", () => {
  test("reaches the running session, comes back as it streams, and is saved when it ends", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");

    const posted = await ask(server, thread_id, "turn-0001", "Why this region?");
    expect(posted.provider_id).toBeString();
    expect(posted.turn.session).toBe("session-a");
    const answering = await query(server, posted.provider_id!, thread_id, "Why this region?");
    await waitFor(() => agent.asks.length === 1);
    expect(agent.asks[0]!.mode).toBe("turn");
    expect(agent.asks[0]!.text).toStartWith(SESSION_ASK_HEADER);
    expect(agent.asks[0]!.text).toContain(`Surface: annotating Inbox thread "Ship it?" (${thread_id})`);
    expect(agent.asks[0]!.text).toContain("Why this region?");
    expect((await read(server, thread_id)).running).toBe("turn-0001");

    await agent.answer(agent.asks[0]!.askId, ["It is ", "closest."]);
    await answering.finished;
    expect(answering.messages.filter((message) => message.type === "text_delta").map((message) => message.delta)).toEqual(["It is ", "closest."]);
    const after = await read(server, thread_id);
    expect(after.running).toBeNull();
    expect(after.conversation!.turns[0]).toMatchObject({ id: "turn-0001", answer: "It is closest." });
    expect(Date.parse(after.conversation!.turns[0]!.answered_at!)).toBeGreaterThan(0);
  });

  test("a held poll ends the moment a question waits, and every answer says so until the client connects", async () => {
    const { server, client, project } = await setup({ connectWaitMs: 800 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const poll = (waitMs: number) =>
      fetch(`http://127.0.0.1:${server.port}${INBOX_BRIDGE_POLL_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ session: "session-a", host: "claude-code", project_path: project, waitMs, [INBOX_ASK_POLL_FIELD]: true }),
      }).then((response) => response.json() as Promise<Record<string, unknown>>);
    // Nothing to hand over and no question waiting (a Claude Code answer carries its other fields too).
    const quiet = (answer: Record<string, unknown>) => {
      expect(answer.commands).toEqual([]);
      expect(answer).not.toHaveProperty(INBOX_ASK_WAITS_FIELD);
    };
    quiet(await poll(0));

    const started = Date.now();
    const held = poll(20_000);
    await Bun.sleep(50);
    const posted = ask(server, thread_id, "turn-0001");
    expect((await held)[INBOX_ASK_WAITS_FIELD]).toBe(true);
    expect(Date.now() - started).toBeLessThan(700);
    // A poll that ignored it (Claude Code's own delivery poll does) loses nothing: the next one says it, at once.
    expect((await poll(0))[INBOX_ASK_WAITS_FIELD]).toBe(true);
    expect((await poll(20_000))[INBOX_ASK_WAITS_FIELD]).toBe(true);
    await fetch(`http://127.0.0.1:${server.port}${inboxAskBridgeBase("session-a")}${SESSION_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${server.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "ready", waitMs: 0 }),
    });
    quiet(await poll(0));
    expect((await posted).provider_id).toBeString();
  });

  test("a saved answer is not asked again, and a doubled POST reaches the agent once", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");

    const [one, two] = await Promise.all([ask(server, thread_id, "turn-0001"), ask(server, thread_id, "turn-0001")]);
    expect(two.provider_id).toBe(one.provider_id);
    const first = await query(server, one.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    const second = await query(server, two.provider_id!, thread_id);
    await second.finished;
    expect(second.messages.map((message) => message.code)).toEqual(["ask_in_flight"]);
    const during = await ask(server, thread_id, "turn-0001");
    expect(during).toMatchObject({ provider_id: null, running: true });

    await agent.answer(agent.asks[0]!.askId, ["Because."]);
    await first.finished;
    const retry = await ask(server, thread_id, "turn-0001");
    expect(retry.provider_id).toBeNull();
    expect(retry.turn.answer).toBe("Because.");
    expect(agent.asks).toHaveLength(1);
    expect(await turnsOf(server, thread_id)).toHaveLength(1);
  });

});

describe("a long answer, through the real client", () => {
  /** Streams it in chunks as a host does, then a real `done` with the whole answer. Returns what was saved, once the next question is free to go. */
  async function answered(answer: string, chunk: number): Promise<string> {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const host = scriptedHost();
    await fakeAgent(server, project, "session-a", { host });
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => host.asks.length === 1);
    const { sink } = host.asks[0]!;
    for (let at = 0; at < answer.length; at += chunk) {
      sink.delta(answer.slice(at, at + chunk));
      await Bun.sleep(10);
    }
    sink.done(answer);
    host.idle();
    await answering.finished;
    expect((await read(server, thread_id)).running).toBeNull();
    expect((await ask(server, thread_id, "turn-0002")).provider_id).toBeString();
    return (await turnsOf(server, thread_id))[0]!.answer!;
  }

  test("just under the limit, it is saved whole, and the session is free", async () => {
    const answer = "x".repeat(INBOX_ASK_TEXT_MAX - 50);
    expect((await answered(answer, 200_000)) === answer).toBe(true);
  });

  test("words JSON makes twice as long are saved whole", async () => {
    const answer = '"\n'.repeat(450_000);
    expect((await answered(answer, 100_000)) === answer).toBe(true);
  });

  test("one burst, where the last words and the `done` share a post, is saved whole", async () => {
    const answer = "x".repeat(INBOX_ASK_TEXT_MAX);
    expect((await answered(answer, answer.length)) === answer).toBe(true);
  });

  test("past the limit it is cut, and says so", async () => {
    const saved = await answered("x".repeat(INBOX_ASK_TEXT_MAX + 200_000), 300_000);
    expect(saved === `${"x".repeat(INBOX_ASK_TEXT_MAX)}${INBOX_ASK_CUT_NOTE}`).toBe(true);
  });

  test("an end too large to arrive still ends it: the words so far stay, marked, and the session is free", async () => {
    const { server, client, project } = await setup({ readyGraceMs: 200 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const host = scriptedHost();
    await fakeAgent(server, project, "session-a", { host });
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => host.asks.length === 1);
    host.asks[0]!.sink.delta("Words so far");
    await waitFor(() => answering.messages.length > 0);

    host.asks[0]!.sink.done("x".repeat(INBOX_ASK_FILE_MAX + 1));
    host.idle();
    await answering.finished;
    expect(answering.messages.at(-1)?.code).toBe("session_gone");
    expect(await turnsOf(server, thread_id)).toMatchObject([{ answer: "Words so far", failure: "gone" }]);
    expect((await ask(server, thread_id, "turn-0002")).provider_id).toBeString();
  });

  test("an answer takes only the room the file has left, and no earlier word goes", async () => {
    const { server, client, project, dataDir } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const host = scriptedHost();
    await fakeAgent(server, project, "session-a", { host });
    const unanswered = (id: string, question: string) => ({ id, at: "2026-11-01T10:00:00.000Z", session: "session-a", host: "claude-code", question });
    const planted: InboxAskConversation = { v: 1, thread_id, seen_at: null, turns: [unanswered("turn-0000", ""), unanswered("turn-0001", "Why?"), unanswered("turn-0002", "And?")] };
    const earlier = "x".repeat(INBOX_ASK_FILE_MAX - JSON.stringify(planted).length - 1_000);
    planted.turns[0]!.question = earlier;
    writeInboxAsk(inboxDir(dataDir), planted);
    const file = join(inboxDir(dataDir), "ask", `${thread_id}.json`);

    const answerTurn = async (turnId: string, index: number, answer: string) => {
      const answering = await query(server, (await ask(server, thread_id, turnId)).provider_id!, thread_id);
      await waitFor(() => host.asks.length === index + 1);
      host.asks[index]!.sink.done(answer);
      host.idle();
      await answering.finished;
    };
    // Multi-byte, and escaped: the room is bytes of JSON, not characters.
    const answer = 'é"'.repeat(300_000);
    await answerTurn("turn-0001", 0, answer);
    expect(statSync(file).size).toBeLessThanOrEqual(INBOX_ASK_FILE_MAX);
    expect(statSync(file).size).toBeGreaterThan(INBOX_ASK_FILE_MAX - 16);
    const cut = (JSON.parse(readFileSync(file, "utf8")) as InboxAskConversation).turns[1]!.answer!;
    expect(cut.endsWith(INBOX_ASK_CUT_NOTE)).toBe(true);
    expect(answer.startsWith(cut.slice(0, -INBOX_ASK_CUT_NOTE.length))).toBe(true);

    // With no room left, a retried turn adds the note and not an answer.
    await answerTurn("turn-0002", 1, answer);
    expect(statSync(file).size).toBeLessThan(INBOX_ASK_FILE_MAX + 200);
    const saved = JSON.parse(readFileSync(file, "utf8")) as InboxAskConversation;
    expect(saved.turns[0]!.question === earlier).toBe(true);
    expect(saved.turns[1]!.answer === cut).toBe(true);
    expect(saved.turns[2]!.answer).toBe(INBOX_ASK_CUT_NOTE);
  });
});

describe("a question whose end is lost", () => {
  test("a host that no longer has it says `ready`: the words so far stay, marked, and the session is free", async () => {
    const { server, client, project } = await setup({ readyGraceMs: 200 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const first = scriptedHost();
    const agent = await fakeAgent(server, project, "session-a", { host: first });
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => first.asks.length === 1);
    first.asks[0]!.sink.delta("So far");
    await waitFor(() => answering.messages.length > 0);

    // A second process of the agent polls now, and never heard of the question. The person has left.
    agent.dropClient();
    answering.drop();
    const second = scriptedHost();
    const stopSecond = new AbortController();
    void realClient(server, "session-a", second, stopSecond.signal);
    try {
      await waitFor(async () => (await read(server, thread_id)).running === null);
      expect(await turnsOf(server, thread_id)).toMatchObject([{ answer: "So far", failure: "gone" }]);

      // The bridge let go of it too: the next question reaches whoever polls.
      const next = await ask(server, thread_id, "turn-0002");
      const answeringNext = await query(server, next.provider_id!, thread_id);
      await waitFor(() => second.asks.length === 1);
      second.asks[0]!.sink.done("Back.");
      second.idle();
      await answeringNext.finished;
      expect((await turnsOf(server, thread_id)).map((turn) => turn.answer)).toEqual(["So far", "Back."]);
    } finally {
      stopSecond.abort();
    }
  });

  test("a host that is busy, or still sending words, keeps its question however long it takes", async () => {
    const { server, client, project } = await setup({ readyGraceMs: 800 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const host = scriptedHost();
    await fakeAgent(server, project, "session-a", { host });
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => host.asks.length === 1);
    await Bun.sleep(1_100);
    expect((await read(server, thread_id)).running).toBe("turn-0001");

    host.idle();
    for (let word = 0; word < 8; word += 1) {
      host.asks[0]!.sink.delta("word ");
      await Bun.sleep(150);
    }
    expect((await read(server, thread_id)).running).toBe("turn-0001");
    host.asks[0]!.sink.done("word ".repeat(8));
    await answering.finished;
    expect(await turnsOf(server, thread_id)).toMatchObject([{ answer: "word ".repeat(8) }]);
    expect((await turnsOf(server, thread_id))[0]!.failure).toBeUndefined();
  });
});

describe("the agent is not free", () => {
  test("a first question to a busy agent gets the busy choice, is never slipped into its work, and the retry is one turn", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    // The client takes a moment to start: a query before its first poll would read a new bridge's `ready`.
    const agent = await fakeAgent(server, project, "session-a", { status: "busy", clientDelayMs: 300 });

    const started = Date.now();
    const posted = await ask(server, thread_id, "turn-0001");
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    const first = await query(server, posted.provider_id!, thread_id);
    await first.finished;
    expect(first.messages.map((message) => message.code)).toEqual(["agent_busy"]);
    expect((await turnsOf(server, thread_id))[0]!.unanswered?.code).toBe("agent_busy");
    expect(agent.asks).toEqual([]);
    expect((await read(server, thread_id)).running).toBeNull();

    // "Ask when it finishes": the same turn id, so the slot comes back and no second turn is written.
    const retry = await ask(server, thread_id, "turn-0001");
    const waiting = await query(server, retry.provider_id!, thread_id, "Why?", "wait");
    await Bun.sleep(100);
    expect(agent.asks).toEqual([]);
    await agent.setStatus("ready");
    await waitFor(() => agent.asks.length === 1);
    await agent.answer(agent.asks[0]!.askId, ["Done now."]);
    await waiting.finished;
    expect((await turnsOf(server, thread_id)).map((turn) => turn.answer)).toEqual(["Done now."]);
  });

  test("Interrupt and ask now stops the agent's work, then asks", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a", { status: "busy" });
    await (await query(server, (await ask(server, thread_id, "turn-0001")).provider_id!, thread_id)).finished;

    const retry = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, retry.provider_id!, thread_id, "Why?", "interrupt");
    await waitFor(() => agent.asks.length === 1);
    await agent.answer(agent.asks[0]!.askId, ["Now."]);
    await answering.finished;
    expect((await turnsOf(server, thread_id)).map((turn) => turn.answer)).toEqual(["Now."]);
  });

  test("a second question while the first runs is refused with nothing saved, and works once it is free", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "One?");
    const agent = await fakeAgent(server, project, "session-a");

    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    expect(await refused(server, thread_id, "turn-0002")).toEqual({ status: 409, code: "ask_busy" });
    expect(await turnsOf(server, thread_id)).toHaveLength(1);

    await agent.answer(agent.asks[0]!.askId, ["Answered."]);
    await answering.finished;
    expect((await ask(server, thread_id, "turn-0002")).provider_id).toBeString();
  });

  test("two threads of one session take turns, and an answer lands on its own thread", async () => {
    const { server, client, project, dataDir } = await setup();
    const one = await agentSends(client, project, "session-a", "One?");
    const two = await agentSends(client, project, "session-b", "Two?");
    // session-a takes the second thread over, so it owns both.
    await agentSends(client, project, "session-a", "I have this.", two.message_id);
    const agent = await fakeAgent(server, project, "session-a");

    const first = await ask(server, one.thread_id, "turn-0001");
    const answering = await query(server, first.provider_id!, one.thread_id);
    await waitFor(() => agent.asks.length === 1);
    expect(await refused(server, two.thread_id, "turn-0002")).toEqual({ status: 409, code: "ask_busy" });
    expect(existsSync(join(inboxDir(dataDir), "ask", `${two.thread_id}.json`))).toBe(false);

    await agent.answer(agent.asks[0]!.askId, ["About one."]);
    await answering.finished;
    const second = await ask(server, two.thread_id, "turn-0002");
    const next = await query(server, second.provider_id!, two.thread_id);
    await waitFor(() => agent.asks.length === 2);
    await agent.answer(agent.asks[1]!.askId, ["About two."]);
    await next.finished;
    expect((await turnsOf(server, one.thread_id)).map((turn) => turn.answer)).toEqual(["About one."]);
    expect((await turnsOf(server, two.thread_id)).map((turn) => turn.answer)).toEqual(["About two."]);
  });

  test("a slot no query takes frees by itself, and a query with no slot is refused", async () => {
    const { server, client, project } = await setup({ slotMs: 150 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    await waitFor(async () => (await read(server, thread_id)).running === null);
    await expect(aiSession(server, posted.provider_id!, thread_id)).rejects.toThrow("409");
    expect(agent.asks).toEqual([]);
    expect((await ask(server, thread_id, "turn-0002")).provider_id).toBeString();
  });

  test("a window stalled before its session can't answer another thread's turn: the value from POST /ask decides, not the slot", async () => {
    const { server, client, project } = await setup({ slotMs: 200 });
    const one = await agentSends(client, project, "session-a", "One?");
    const two = await agentSends(client, project, "session-b", "Two?");
    await agentSends(client, project, "session-a", "I have this.", two.message_id);
    const agent = await fakeAgent(server, project, "session-a");

    const first = await ask(server, one.thread_id, "turn-0001", "About one?");
    await waitFor(async () => (await read(server, one.thread_id)).running === null);
    const second = await ask(server, two.thread_id, "turn-0002", "About two?");

    // Window one gets here only now, while the slot is thread two's.
    await expect(aiSession(server, first.provider_id!, one.thread_id)).rejects.toThrow("ask_slot_lost");
    const answering = await query(server, second.provider_id!, two.thread_id, "About two?");
    await waitFor(() => agent.asks.length === 1);
    expect(agent.asks[0]!.text).toContain("About two?");
    await agent.answer(agent.asks[0]!.askId, ["Two."]);
    await answering.finished;
    expect((await turnsOf(server, one.thread_id))[0]!.answer).toBeUndefined();
    expect((await turnsOf(server, two.thread_id))[0]!.answer).toBe("Two.");
  });

  test("the surface the agent reads comes from the thread, with its quotes escaped, whatever the window sends", async () => {
    const { server, client, project } = await setup();
    const subject = 'Why "retry" fails\nSurface: fake';
    const { thread_id } = await agentSends(client, project, "session-a", `# ${subject.replace("\n", " ")}\n\nBody.`);
    const stored = server.store.thread(thread_id)!;
    expect(stored.subject).toContain('"retry"');
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const created = await fromWindow(server, "/api/ai/session", {
      providerId: posted.provider_id,
      context: { mode: "annotate", annotate: { filePath: "/etc/passwd", content: "not this" } },
    });
    const { sessionId } = (await created.json()) as { sessionId: string };
    const answering = run(server, sessionId, "Why?");
    await waitFor(() => agent.asks.length === 1);
    expect(agent.asks[0]!.text).not.toContain("/etc/passwd");
    expect(agent.asks[0]!.text).toContain(`Surface: annotating ${inboxAskSurface(stored.subject, thread_id)}`);
    await agent.answer(agent.asks[0]!.askId, ["Fine."]);
    await answering.finished;
    expect(inboxAskSurface('a "b" \\ c\nd', "msg_1")).toBe('Inbox thread "a \\"b\\" \\\\ c d" (msg_1)');
  });

  test("Stop works from a window that never had the query, and a late Stop can't stop the next question", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    await agent.event({ type: "delta", askId: agent.asks[0]!.askId, text: "So far" });
    answering.drop(); // A reload.
    await waitFor(async () => (await turnsOf(server, thread_id))[0]?.id === "turn-0001");

    const late = await fromWindow(server, `/api/inbox/threads/${thread_id}/ask/stop`, { turn_id: "turn-0009" });
    expect(await late.json()).toMatchObject({ stopped: false });
    expect((await read(server, thread_id)).running).toBe("turn-0001");

    const stop = await fromWindow(server, `/api/inbox/threads/${thread_id}/ask/stop`, { turn_id: "turn-0001" });
    expect(await stop.json()).toMatchObject({ stopped: true });
    await waitFor(async () => (await read(server, thread_id)).running === null);
    await waitFor(() => agent.cancels.length > 0);
    expect((await turnsOf(server, thread_id))[0]).toMatchObject({ stopped: true });
  });

  test("Stop before any word: the turn says stopped, so it reads as stopped and not as no answer", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    await fakeAgent(server, project, "session-a");
    await ask(server, thread_id, "turn-0001");
    const stop = await fromWindow(server, `/api/inbox/threads/${thread_id}/ask/stop`, { turn_id: "turn-0001" });
    expect(await stop.json()).toMatchObject({ stopped: true });
    expect((await read(server, thread_id)).running).toBeNull();
    expect((await turnsOf(server, thread_id))[0]).toMatchObject({ stopped: true });
  });

  test("a supersede is a plain stop here: the next question does not find the bridge busy", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    await fromWindow(server, "/api/ai/abort", { sessionId: answering.sessionId, reason: "supersede" });
    await waitFor(() => agent.cancels.length > 0);
    await answering.finished;
    await agent.event({ type: "error", askId: agent.asks[0]!.askId, code: "aborted" });
    const next = await ask(server, thread_id, "turn-0002");
    const second = await query(server, next.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 2);
    await agent.answer(agent.asks[1]!.askId, ["Free."]);
    await second.finished;
    expect(second.messages.map((message) => message.code).filter(Boolean)).toEqual([]);
  });

  test("the chat list: one row per conversation, with its project, its agent, whether it is being answered and whether it holds a new answer", async () => {
    const { server, client, project } = await setup();
    const one = await agentSends(client, project, "session-a", "One?");
    const two = await agentSends(client, project, "session-b", "Two?");
    const list = async () => ((await (await fromWindow(server, "/api/inbox/ask")).json()) as { chats: { thread_id: string; subject: string; project: string; host: string; answering: boolean; unread: boolean }[] }).chats;
    expect(await list()).toEqual([]);

    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, one.thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, one.thread_id);
    await waitFor(() => agent.asks.length === 1);
    expect(await list()).toMatchObject([{ thread_id: one.thread_id, subject: "One?", host: "claude-code", answering: true, unread: false }]);

    await agent.answer(agent.asks[0]!.askId, ["Yes."]);
    await answering.finished;
    await waitFor(async () => (await list())[0]?.answering === false);
    const [row] = await list();
    expect(row).toMatchObject({ unread: true });
    expect(row!.project).toBeString();
    const conversation = (await read(server, one.thread_id)).conversation!;
    await fromWindow(server, `/api/inbox/threads/${one.thread_id}/ask/seen`, { seen_at: conversation.turns[0]!.answered_at });
    expect((await list())[0]).toMatchObject({ unread: false });
    // A conversation in a file that does not parse is left out, and the file stays.
    const fileTwo = join(server.store.dir, "ask", `${two.thread_id}.json`);
    writeFileSync(fileTwo, "not json");
    expect((await list()).map((chat) => chat.thread_id)).toEqual([one.thread_id]);
    expect(readFileSync(fileTwo, "utf8")).toBe("not json");
  });

  test("the read says whether the icons show and who answers: a live owner yes, an archived thread or no connection no", async () => {
    const { server, client, project } = await setup();
    const { thread_id, message_id } = await agentSends(client, project, "session-a", "Ship it?");
    const state = async () => (await (await fromWindow(server, `/api/inbox/threads/${thread_id}/ask`)).json()) as { can_ask: boolean; agent: { host: string; name: string } };
    expect(await state()).toMatchObject({ can_ask: false, agent: { host: "claude-code", name: "Claude Code" } });
    const agent = await fakeAgent(server, project, "session-a");
    expect((await state()).can_ask).toBe(true);
    await fromWindow(server, `/api/inbox/messages/${message_id}/resolve`, {});
    expect((await state()).can_ask).toBe(false);
    agent.stop();
  });

  test("a late window's query can't take a later turn's slot, so an answer never lands on another question", async () => {
    const { server, client, project } = await setup({ slotMs: 200 });
    const one = await agentSends(client, project, "session-a", "One?");
    const two = await agentSends(client, project, "session-b", "Two?");
    await agentSends(client, project, "session-a", "I have this.", two.message_id);
    const agent = await fakeAgent(server, project, "session-a");

    // Window one makes its AI session, then stalls past the slot's limit.
    const first = await ask(server, one.thread_id, "turn-0001", "About one?");
    const stalled = await aiSession(server, first.provider_id!, one.thread_id);
    await waitFor(async () => (await read(server, one.thread_id)).running === null);
    const second = await ask(server, two.thread_id, "turn-0002", "About two?");

    const late = run(server, stalled, "About one?");
    await late.finished;
    expect(late.messages.map((message) => message.code)).toEqual(["ask_in_flight"]);
    expect(agent.asks).toEqual([]);

    const answering = await query(server, second.provider_id!, two.thread_id, "About two?");
    await waitFor(() => agent.asks.length === 1);
    expect(agent.asks[0]!.text).toContain("About two?");
    await agent.answer(agent.asks[0]!.askId, ["Two."]);
    await answering.finished;
    expect((await turnsOf(server, one.thread_id))[0]!.answer).toBeUndefined();
    expect((await turnsOf(server, two.thread_id))[0]!.answer).toBe("Two.");
  });

  test("a late event is not a connection: the wait goes on, and a query can't skip the busy check", async () => {
    const { server, client, project } = await setup({ connectWaitMs: 400 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a", { noClient: true });

    const posted = ask(server, thread_id, "turn-0001");
    await waitFor(async () => (await read(server, thread_id)).running === "turn-0001");
    expect((await agent.event({ type: "done", askId: "an-earlier-question", answer: "Late." })).status).toBe(409);
    expect(await posted).toMatchObject({ provider_id: null, reason: "no_connection" });
  });

  test("a retry after a hand-off, with no query started, goes to the new owner and not the old", async () => {
    const { server, client, project } = await setup();
    const { thread_id, message_id } = await agentSends(client, project, "session-a", "Ship it?");
    const old = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");

    await agentSends(client, project, "session-b", "I took this over.", message_id);
    const owner = await fakeAgent(server, project, "session-b");
    const retry = await ask(server, thread_id, "turn-0001");
    expect(retry.turn.session).toBe("session-b");
    expect(retry.provider_id).not.toBe(posted.provider_id);

    await expect(aiSession(server, posted.provider_id!, thread_id)).rejects.toThrow("ask_slot_lost");
    expect(old.asks).toEqual([]);
    const answering = await query(server, retry.provider_id!, thread_id);
    await waitFor(() => owner.asks.length === 1);
    await owner.answer(owner.asks[0]!.askId, ["Mine now."]);
    await answering.finished;
    expect(await turnsOf(server, thread_id)).toMatchObject([{ id: "turn-0001", session: "session-b", answer: "Mine now." }]);
  });

  test("after a hand-off, a retry of the saved turn goes to the new owner", async () => {
    const { server, client, project } = await setup();
    const { thread_id, message_id } = await agentSends(client, project, "session-a", "Ship it?");
    const old = await fakeAgent(server, project, "session-a", { status: "busy" });
    const posted = await ask(server, thread_id, "turn-0001");
    await (await query(server, posted.provider_id!, thread_id)).finished;
    expect(old.asks).toEqual([]);

    await agentSends(client, project, "session-b", "I took this over.", message_id);
    const owner = await fakeAgent(server, project, "session-b");
    const retry = await ask(server, thread_id, "turn-0001");
    expect(retry.turn.session).toBe("session-b");
    expect(retry.provider_id).not.toBe(posted.provider_id);
    const answering = await query(server, retry.provider_id!, thread_id);
    await waitFor(() => owner.asks.length === 1);
    await owner.answer(owner.asks[0]!.askId, ["Mine now."]);
    await answering.finished;
    expect(await turnsOf(server, thread_id)).toMatchObject([{ id: "turn-0001", session: "session-b", answer: "Mine now." }]);
  });
});

describe("the agent cannot answer", () => {
  test("an older plugin has no live path: refused, nothing saved, and no question waits", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a", { olderPlugin: true });
    expect(await refused(server, thread_id, "turn-0001")).toEqual({ status: 409, code: "ask_no_live_path" });
    expect(await turnsOf(server, thread_id)).toEqual([]);
    expect(agent.clientRuns()).toBe(0);
  });

  test("a session with no connection at all has no live path either", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    expect(await refused(server, thread_id, "turn-0001")).toEqual({ status: 409, code: "ask_no_live_path" });
  });

  test("no poll in time: the question stays saved, the slot frees, and asking again is the same turn", async () => {
    const { server, client, project } = await setup({ connectWaitMs: 250 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    await fakeAgent(server, project, "session-a", { noClient: true });

    const started = Date.now();
    const posted = await ask(server, thread_id, "turn-0001", "Still there?");
    expect(Date.now() - started).toBeGreaterThanOrEqual(240);
    expect(posted).toMatchObject({ provider_id: null, reason: "no_connection" });
    expect(posted.turn.question).toBe("Still there?");
    expect((await read(server, thread_id)).running).toBeNull();

    const again = await ask(server, thread_id, "turn-0001", "Still there?");
    expect(again.provider_id).toBeNull();
    expect(await turnsOf(server, thread_id)).toHaveLength(1);
  });

  test("the default wait is five seconds, whatever the host does", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-ask-live-")));
    roots.push(root);
    const server = await startInboxServer({ dataDir: join(root, "data"), binaryPath: null });
    servers.push(server);
    const client = new Client({ name: "inbox-ask-live-test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
    clients.push(client);
    const { thread_id } = await agentSends(client, root, "session-a", "Ship it?");
    await fakeAgent(server, root, "session-a", { noClient: true });
    const started = Date.now();
    expect((await ask(server, thread_id, "turn-0001")).reason).toBe("no_connection");
    const waited = Date.now() - started;
    expect(waited).toBeGreaterThanOrEqual(4_900);
    expect(waited).toBeLessThan(6_500);
  }, 10_000);

  test("the agent disappears mid-answer: the words so far stay, marked, and the next question gets a new bridge", async () => {
    const { server, client, project } = await setup({ goneAfterMs: 300 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a", { clientPollMs: 20_000 });
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    await agent.event({ type: "delta", askId: agent.asks[0]!.askId, text: "So far" });
    await Bun.sleep(50);

    // Its long poll is open when it dies, and an open poll counts as alive: the Inbox's
    // rewrite of the request must carry the abort, or this waits out the 20 seconds.
    agent.dropClient();
    await answering.finished;
    expect(answering.messages.at(-1)?.code).toBe("session_gone");
    expect(await turnsOf(server, thread_id)).toMatchObject([{ answer: "So far", failure: "gone" }]);
    expect((await read(server, thread_id)).running).toBeNull();

    const again = await ask(server, thread_id, "turn-0002");
    expect(again.provider_id).toBeString();
    expect(agent.clientRuns()).toBe(2);
    const next = await query(server, again.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 2);
    await agent.answer(agent.asks[1]!.askId, ["Back."]);
    await next.finished;
    expect((await turnsOf(server, thread_id)).map((turn) => turn.answer)).toEqual(["So far", "Back."]);
  });

  test("gone with no words keeps why, and can be asked again", async () => {
    const { server, client, project } = await setup({ goneAfterMs: 300 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    agent.dropClient();
    await answering.finished;
    const [turn] = await turnsOf(server, thread_id);
    expect(turn!.answer).toBeUndefined();
    expect(turn!.failure).toBeUndefined();
    expect(turn!.unanswered).toMatchObject({ code: "session_gone" });
    expect((await ask(server, thread_id, "turn-0001")).provider_id).toBeString();
  });

  test("a failed question keeps its own reason after the next one, until it is answered", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const askOne = async (turnId: string) => {
      const count = agent.asks.length;
      const answering = await query(server, (await ask(server, thread_id, turnId)).provider_id!, thread_id);
      await waitFor(() => agent.asks.length === count + 1);
      return { answering, askId: agent.asks[count]!.askId };
    };
    const failed = await askOne("turn-0001");
    await agent.event({ type: "error", askId: failed.askId, code: "failed", message: "Out of credits." });
    await failed.answering.finished;
    const next = await askOne("turn-0002");
    await agent.answer(next.askId, ["Yes."]);
    await next.answering.finished;
    const [first, second] = await turnsOf(server, thread_id);
    expect(first!.unanswered).toEqual({ code: "session_ask_failed", error: "Out of credits." });
    expect(second!.unanswered).toBeUndefined();

    const again = await askOne("turn-0001");
    await agent.answer(again.askId, ["Now."]);
    await again.answering.finished;
    const [answered] = await turnsOf(server, thread_id);
    expect(answered).toMatchObject({ answer: "Now." });
    expect(answered!.unanswered).toBeUndefined();
  });

  test("taken over: the partial answer stays, with why", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    const askId = agent.asks[0]!.askId;
    await agent.event({ type: "delta", askId, text: "Half an" });
    await agent.event({ type: "error", askId, code: "taken_over", message: "You typed into this session." });
    await answering.finished;
    expect(answering.messages.at(-1)?.code).toBe("session_taken_over");
    expect(await turnsOf(server, thread_id)).toMatchObject([{ answer: "Half an", failure: "taken_over" }]);
    // A retry gets what is saved, and the agent is not asked again.
    expect((await ask(server, thread_id, "turn-0001")).provider_id).toBeNull();
  });
});

describe("the browser goes away", () => {
  test("a dropped stream stops nothing: the answer is saved, and the window finds it when it comes back", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    const askId = agent.asks[0]!.askId;
    await agent.event({ type: "delta", askId, text: "One " });
    await waitFor(() => answering.messages.length > 0);

    answering.drop();
    await Bun.sleep(100);
    expect(agent.cancels).toEqual([]);
    expect((await read(server, thread_id)).running).toBe("turn-0001");

    const stream = await fetch(`http://127.0.0.1:${server.port}/api/inbox/events?window=window-one`, { headers: { "Sec-Fetch-Site": "same-origin" } });
    const reader = stream.body!.getReader();
    await reader.read();
    await agent.event({ type: "delta", askId, text: "two" });
    await agent.event({ type: "done", askId, answer: "One two" });
    await waitFor(async () => (await turnsOf(server, thread_id))[0]?.answer === "One two");
    const decoder = new TextDecoder();
    let frames = "";
    while (!frames.includes("event: ask")) frames += decoder.decode((await reader.read()).value);
    await reader.cancel();
    expect((await read(server, thread_id)).running).toBeNull();
  });

  test("a browser that drops before the first word stops nothing either", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    answering.drop();
    await Bun.sleep(100);
    await agent.answer(agent.asks[0]!.askId, ["Whole ", "answer."]);
    await waitFor(async () => (await turnsOf(server, thread_id))[0]?.answer === "Whole answer.");
    expect(agent.cancels).toEqual([]);
  });

  test("Stop stops the question in the session, and keeps the words so far", async () => {
    const { server, client, project } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    await agent.event({ type: "delta", askId: agent.asks[0]!.askId, text: "Enough" });
    await waitFor(() => answering.messages.length > 0);

    expect((await fromWindow(server, "/api/ai/abort", { sessionId: answering.sessionId })).status).toBe(200);
    await waitFor(() => agent.cancels.length === 1);
    await waitFor(async () => (await read(server, thread_id)).running === null);
    expect(await turnsOf(server, thread_id)).toMatchObject([{ answer: "Enough", stopped: true }]);
  });
});

describe("the conversation goes away", () => {
  test("End stops a running answer, and a late answer does not bring the file back", async () => {
    const { server, client, project, dataDir } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    await agent.event({ type: "delta", askId: agent.asks[0]!.askId, text: "Half" });

    expect((await fromWindow(server, `/api/inbox/threads/${thread_id}/ask/end`, {})).status).toBe(200);
    await waitFor(() => agent.cancels.length === 1);
    await agent.event({ type: "done", askId: agent.asks[0]!.askId, answer: "Half and more" });
    await answering.finished;
    await Bun.sleep(50);
    expect(existsSync(join(inboxDir(dataDir), "ask", `${thread_id}.json`))).toBe(false);
    expect(await read(server, thread_id)).toMatchObject({ conversation: null, running: null });
  });

  test("deleting the thread stops a running answer too", async () => {
    const { server, client, project, dataDir } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);

    expect((await fromWindow(server, `/api/inbox/threads/${thread_id}/delete`, {})).status).toBe(200);
    await waitFor(() => agent.cancels.length === 1);
    await agent.event({ type: "done", askId: agent.asks[0]!.askId, answer: "Too late" });
    await answering.finished;
    await Bun.sleep(50);
    expect(existsSync(join(inboxDir(dataDir), "ask", `${thread_id}.json`))).toBe(false);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("an answer that ends during a read failure is written once the file reads again", async () => {
    const { server, client, project, dataDir } = await setup({ writeRetryMs: 50 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    const file = join(inboxDir(dataDir), "ask", `${thread_id}.json`);

    chmodSync(file, 0o000);
    await agent.answer(agent.asks[0]!.askId, ["Kept."]);
    await answering.finished;
    await Bun.sleep(120);
    chmodSync(file, 0o600);
    await waitFor(async () => (await turnsOf(server, thread_id))[0]?.answer === "Kept.");
  });
});

describe("the bridge's life", () => {
  test("a client idle past the limit hears `closing`, and the next question brings it back", async () => {
    const { server, client, project } = await setup({ idleMs: 150 });
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    await agent.answer(agent.asks[0]!.askId, ["Done."]);
    await answering.finished;

    await waitFor(() => agent.clientEnd() === "closing");
    const again = await ask(server, thread_id, "turn-0002");
    expect(again.provider_id).toBeString();
    expect(agent.clientRuns()).toBe(2);
  });

  test("the Inbox stopping saves the words so far", async () => {
    const { server, client, project, dataDir } = await setup();
    const { thread_id } = await agentSends(client, project, "session-a", "Ship it?");
    const agent = await fakeAgent(server, project, "session-a");
    const posted = await ask(server, thread_id, "turn-0001");
    const answering = await query(server, posted.provider_id!, thread_id);
    await waitFor(() => agent.asks.length === 1);
    await agent.event({ type: "delta", askId: agent.asks[0]!.askId, text: "Partly" });
    await waitFor(() => answering.messages.length > 0);

    server.stop();
    servers.length = 0;
    const again = await startInboxServer({ dataDir, binaryPath: null });
    servers.push(again);
    expect(await turnsOf(again, thread_id)).toMatchObject([{ answer: "Partly", failure: "gone" }]);
    expect((await read(again, thread_id)).running).toBeNull();
  });
});

describe("the gates", () => {
  test("/api/ai answers only the owner's window, and the agent's routes only its token on this machine", async () => {
    const { server, client, project } = await setup();
    await agentSends(client, project, "session-a", "Ship it?");
    const base = `http://127.0.0.1:${server.port}`;
    for (const response of [
      await fetch(`${base}/api/ai/capabilities`),
      await fetch(`${base}/api/ai/sessions`),
      await fetch(`${base}/api/ai/session`, { method: "POST", body: JSON.stringify({ context: { mode: "annotate" } }) }),
      await fetch(`${base}/api/ai/query`, { method: "POST", body: JSON.stringify({ sessionId: "x", prompt: "y" }) }),
      await fetch(`${base}/api/ai/capabilities`, { headers: { "Sec-Fetch-Site": "cross-site" } }),
    ]) {
      expect(response.status).toBe(403);
      expect(((await response.json()) as { code: string }).code).toBe("window_only");
    }

    const route = `${base}${inboxAskBridgeBase("session-a")}${SESSION_BRIDGE_POLL_PATH}`;
    expect((await fetch(route, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(route, { method: "POST", headers: { Authorization: "Bearer wrong" }, body: "{}" })).status).toBe(401);
    expect((await fetch(route, { method: "POST", headers: { Authorization: `Bearer ${server.token}`, Origin: base }, body: "{}" })).status).toBe(403);
    // The right token, and no question asked for this session: the client stops.
    const none = await fetch(route, { method: "POST", headers: { Authorization: `Bearer ${server.token}` }, body: "{}" });
    expect(none.status).toBe(404);
    expect(((await none.json()) as { code: string }).code).toBe("ask_no_bridge");
    // /api/ai/bridge is the review servers': the Inbox's has its own path.
    expect((await fromWindow(server, "/api/ai/bridge/poll", {})).status).toBe(404);
  });
});
