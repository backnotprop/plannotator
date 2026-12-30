/**
 * The Codex wake (inbox-codex-wake.ts), through the Inbox's real doors: a
 * Codex thread's send_message over MCP (the SDK client, with the `_meta`
 * Codex puts on every tool call), the person's reply route, the tag and New
 * message routes, and a fake `codex` on a scratch PATH that logs its argv
 * (tests/helpers/fake-agents.ts). The real Codex is never run.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TailscaleRunner } from "@plannotator/shared/tailscale";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_CODEX_MESSAGE_MAX_BYTES, codexQueueMessage, codexWakeText } from "./inbox-codex-wake";
import { INBOX_TIDY_INSTRUCTION, codexCallWakes, codexCliQueues, codexThreadOfCall, codexTurnStartedAt, codexTurnTrigger, isCodexThreadId, parseCodexCliVersion, type InboxThread, type InboxTidyPlan } from "@plannotator/core/inbox-types";
import {
  INBOX_BRIDGE_POLL_PATH,
  INBOX_MESSAGE_INSTRUCTION,
  INBOX_TAGGED_INSTRUCTION,
  INBOX_TAGS_POLL_FIELD,
  INBOX_WAKE_INSTRUCTION,
  inboxWakeText,
} from "@plannotator/shared/inbox/connection";
import { createFakeAgents, type FakeAgents } from "../../tests/helpers/fake-agents";
import { createAgentEnvironmentFor, type AgentRunResult } from "./inbox-agents";
import { startInboxServer, type InboxServer } from "./inbox";
import { windowPress } from "../../tests/helpers/window-press";
import { INBOX_ASKER_RESTART_GRACE_MS } from "./inbox-sessions";
import { INBOX_REPLY_ARRIVES_TEXT, INBOX_REPLY_LOOK_TEXT, INBOX_REPLY_READ_LATER_TEXT } from "./inbox-mcp";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const THREAD = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5b";
const OTHER_THREAD = "019a2b3c-4d5e-7f00-8a9b-0c1d2e3f4a5c";

const fakes: FakeAgents[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  // Throws when a fake CLI outlived the test.
  for (const fake of fakes.splice(0)) fake.remove();
});

interface World {
  fake: FakeAgents;
  dataDir: string;
  project: string;
  server: InboxServer;
  client: Client;
  start: () => Promise<InboxServer>;
}

const scratchTailscale: TailscaleRunner = (args) => ({ status: 0, stdout: args[1] === "status" ? "{}" : "", stderr: "" });

async function world(options: {
  rollout?: boolean;
  codex?: boolean;
  env?: Record<string, string> | ((root: string) => Record<string, string>);
  storeNow?: () => Date;
  queueTimeoutMs?: number;
  cutWaitMs?: number;
  now?: () => number;
  sessionsNow?: () => number;
  machines?: boolean;
  queueHelp?: () => Promise<Partial<AgentRunResult>>;
  resumeWarning?: boolean;
} = {}): Promise<World> {
  const fake = createFakeAgents("plannotator-codex-wake-");
  fakes.push(fake);
  if (options.codex !== false) fake.install("codex");
  const dataDir = join(fake.root, "data");
  const project = join(fake.root, "ledger");
  mkdirSync(project, { recursive: true });
  // Codex writes a thread's rollout when the thread starts, before any tool call.
  if (options.rollout !== false) codexRollout(fake.env.CODEX_HOME!);
  const extraEnv = typeof options.env === "function" ? options.env(fake.root) : options.env;
  const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, ...extraEnv } });
  const run = environment.run;
  environment.run = async (argv, opts) => {
    if (argv[1] === "help" && argv[2] === "queue" && options.queueHelp) {
      return { stdout: "", stderr: "", exitCode: 0, timedOut: false, ...await options.queueHelp() };
    }
    const result = await run(argv, opts);
    if (argv[1] === "queue" && argv.includes("--resume") && options.resumeWarning) {
      return { ...result, stderr: "Warning: message was queued, but could not resume thread: already has an active writer" };
    }
    return result;
  };
  const start = async () => {
    const server = await startInboxServer({
      dataDir,
      agentEnvironment: environment,
      ...(options.machines ? { binaryPath: null, phones: false, tailscale: scratchTailscale, readProjectRepo: async () => null } : {}),
      codexWake: { extraClis: [], wholeReadLookMs: 100, cutLookMs: 50, ...(options.cutWaitMs ? { cutWaitMs: options.cutWaitMs } : {}), ...(options.queueTimeoutMs ? { queueTimeoutMs: options.queueTimeoutMs } : {}), ...(options.now ? { now: options.now } : {}) },
      ...(options.storeNow ? { storeNow: options.storeNow } : {}),
      ...(options.sessionsNow ? { sessionsNow: options.sessionsNow, setAsideDelayMs: 50 } : {}),
    });
    servers.push(server);
    return server;
  };
  const server = await start();
  const client = await connect(server);
  return { fake, dataDir, project, server, client, start };
}

async function connect(server: InboxServer): Promise<Client> {
  const client = new Client({ name: "codex-mcp-client", version: "0.160.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  return client;
}

/** What Codex puts on every tool call (seen on codex-cli 0.160.0: `turn_trigger` is `user` in the TUI, `exec` in `codex exec`). */
function codexMeta(thread: string, turnStartedAt = Date.now(), trigger = "user") {
  return {
    threadId: thread,
    sessionId: thread,
    "x-codex-turn-metadata": { thread_id: thread, turn_started_at_unix_ms: turnStartedAt, turn_trigger: trigger, codex_version: "0.160.0" },
  };
}

/** A wake line as Codex reads it: its MCP tools by their own names. */
const asCodex = (line: string) => line.split("plannotator_inbox ").join("");

async function codexSends(client: Client, project: string, body: string, thread = THREAD, trigger = "user") {
  const result = await client.callTool({
    name: "send_message",
    arguments: { body, project_path: project, agent_session: thread, agent_host: "codex", agent_name: "Codex" },
    _meta: codexMeta(thread, Date.now(), trigger),
  });
  const text = (result.content as { text: string }[])[0]!.text;
  return { ...(result.structuredContent as { message_id: string; thread_id: string }), text };
}

const base = (server: InboxServer) => `http://127.0.0.1:${server.port}`;

function reply(server: InboxServer, messageId: string, body: Record<string, unknown>) {
  return fetch(`${base(server)}/api/inbox/messages/${messageId}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: server.serverSession, ...body }),
  });
}

async function thread(server: InboxServer, threadId: string): Promise<InboxThread> {
  return ((await (await fetch(`${base(server)}/api/inbox/threads/${threadId}`)).json()) as { thread: InboxThread }).thread;
}

const queues = (fake: FakeAgents) => fake.calls().filter((call) => call.name === "codex" && call.args[0] === "queue");
/** The thread/queue/delete requests the wake made of Codex's app-server. */
const unqueues = (fake: FakeAgents) =>
  (fake.calls() as { name: string; args: string[]; rpc?: { method: string; params: { threadId: string; queuedSubmissionId: string } } }[])
    .filter((call) => call.name === "codex" && call.rpc?.method === "thread/queue/delete")
    .map((call) => call.rpc!.params);
/** Codex's record of a tool call's output, as its rollout keeps it (what proves the answer reached the thread). */
function codexRollout(codexHome: string): string {
  const dir = join(codexHome, "sessions", "2026", "12", "17");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `rollout-2026-12-17T09-00-00-${THREAD}.jsonl`);
  if (!existsSync(file)) writeFileSync(file, `${JSON.stringify({ type: "session_meta", payload: { id: THREAD } })}\n`);
  return file;
}
function codexRecords(w: World, call: string, output: unknown) {
  const file = codexRollout(w.fake.env.CODEX_HOME!);
  appendFileSync(file, `${JSON.stringify({ type: "response_item", payload: { type: "function_call_output", call_id: call, output: JSON.stringify(output) } })}\n`);
}
async function settle(check: () => boolean) {
  for (let waited = 0; waited < 5000 && !check(); waited += 25) await Bun.sleep(25);
}
const argOf = (args: string[], name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

describe("the pure parts", () => {
  test("a thread id is a UUID; nothing else is ever handed to codex queue", () => {
    expect(isCodexThreadId(THREAD)).toBe(true);
    for (const bad of ["", "abc", `${THREAD} `, `-${THREAD.slice(1)}`, "--yolo", "ses_01ABC", `${THREAD}x`]) expect(isCodexThreadId(bad)).toBe(false);
  });

  test("codex queue needs Codex CLI 0.149 or later; the ChatGPT app's alpha versions count", () => {
    expect(parseCodexCliVersion("codex-cli 0.160.0\n")).toEqual([0, 160, 0]);
    expect(parseCodexCliVersion("codex-cli 0.164.0-alpha.11.1")).toEqual([0, 164, 0]);
    expect(parseCodexCliVersion("0.160.0")).toBeNull();
    expect(codexCliQueues([0, 149, 0])).toBe(true);
    expect(codexCliQueues([0, 148, 9])).toBe(false);
    expect(codexCliQueues([1, 0, 0])).toBe(true);
    expect(codexCliQueues(null)).toBe(false);
  });

  test("a call's thread is read only from Codex (its client name or its turn metadata)", () => {
    expect(codexThreadOfCall(codexMeta(THREAD))).toBe(THREAD);
    expect(codexThreadOfCall({ threadId: THREAD }, "codex-mcp-client")).toBe(THREAD);
    expect(codexThreadOfCall({ threadId: THREAD })).toBeNull();
    expect(codexThreadOfCall({ threadId: "abc" }, "codex-mcp-client")).toBeNull();
    expect(codexTurnStartedAt(codexMeta(THREAD, 1234))).toBe(1234);
    expect(codexTurnStartedAt({ threadId: THREAD })).toBeNull();
    expect(codexTurnTrigger(codexMeta(THREAD, 1, "exec"))).toBe("exec");
    // A `codex exec` run exits after its turn: it is never woken.
    expect(codexCallWakes(codexMeta(THREAD), THREAD)).toBe(true);
    expect(codexCallWakes(codexMeta(THREAD, 1, "exec"), THREAD)).toBe(false);
    expect(codexCallWakes(codexMeta(THREAD), OTHER_THREAD)).toBe(false);
    expect(codexCallWakes(undefined, THREAD)).toBe(false);
  });

  test("the wake names the tools as Codex lists them, and never touches the person's words", () => {
    const command = { type: "reply" as const, id: "msg_X", thread_id: "msg_T", reply_to: "msg_A", subject: "S", body: "Ask plannotator_inbox send_message to do it.", url: "u" };
    const text = codexWakeText(command);
    expect(text.split("\n")[1]).toBe(asCodex(INBOX_WAKE_INSTRUCTION));
    expect(text).toContain("answer in the same thread: send_message with reply_to");
    expect(text).toContain("[for context: read_thread");
    expect(text).toContain("Ask plannotator_inbox send_message to do it.");
    expect(text.replace(command.body, "")).not.toContain("plannotator_inbox");
  });

  test("a reply too long for one argument is cut on a character, with where the rest is", () => {
    const body = `${"é".repeat(INBOX_CODEX_MESSAGE_MAX_BYTES)}\u0000`;
    const text = codexQueueMessage({ type: "reply", id: "msg_X", thread_id: "msg_T", reply_to: "msg_A", subject: "S", body, url: "u" });
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(INBOX_CODEX_MESSAGE_MAX_BYTES);
    expect(text).not.toContain("\u0000");
    expect(text).not.toContain("�");
    expect(text).toContain("read_thread with message_id msg_X");
    const short = { type: "reply" as const, id: "msg_X", thread_id: "msg_T", reply_to: "msg_A", subject: "S", body: "-- go", url: "u" };
    expect(codexQueueMessage(short)).toBe(codexWakeText(short));
    expect(codexQueueMessage(short)).toBe(asCodex(inboxWakeText(short)));
  });
});

describe("a reply to a Codex thread", () => {
  test("a failed resume leaves the reply queued once, even after restart, until the thread takes it", async () => {
    let probes = 0;
    const w = await world({
      queueHelp: async () => {
        probes++;
        return { stdout: "Options:\n      --resume\n" };
      },
      resumeWarning: true,
    });
    const sent = await codexSends(w.client, w.project, "Continue when I answer.");
    for (const words of ["First", "Second"]) {
      await reply(w.server, sent.message_id, { idempotency_key: words, words });
      await w.server.codexWake.sweep();
    }
    expect(probes).toBe(1);
    expect(queues(w.fake)).toHaveLength(2);
    for (const call of queues(w.fake)) expect(call.args).toContain("--resume");
    w.server.stop();
    const restarted = await w.start();
    await restarted.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(2);
    const replies = async () => (await thread(restarted, sent.thread_id)).messages.filter((m) => m.author.kind === "person");
    expect((await replies()).map((m) => m.delivery ?? null)).toEqual([null, null]);
    restarted.codexWake.noteToolCall(THREAD, Date.now() + 1);
    for (const m of await replies()) expect(m.delivery).toMatchObject({ host: "codex", session: THREAD });
  });

  test("a reply the thread already read while Codex help was running never starts another turn", async () => {
    const probing = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<string>();
    const w = await world({
      queueHelp: async () => {
        probing.resolve();
        return { stdout: await gate.promise };
      },
    });
    const sent = await codexSends(w.client, w.project, "Which region?");
    await reply(w.server, sent.message_id, { idempotency_key: "race", words: "East." });
    const sweep = w.server.codexWake.sweep();
    try {
      await probing.promise;
      const read = await w.client.callTool({ name: "read_thread", arguments: { thread_id: sent.thread_id, agent_session: THREAD }, _meta: codexMeta(THREAD) });
      expect(JSON.stringify(read.content)).toContain("East.");
    } finally {
      gate.resolve("  --resume");
    }
    await sweep;
    expect(queues(w.fake)).toHaveLength(0);
  });

  for (const [reason, result] of [
    ["unsupported", { stdout: "  --resume-mode <MODE>" }],
    ["failed", { stdout: "  --resume", exitCode: 1 }],
    ["timed out", { stdout: "  --resume", timedOut: true }],
  ] as const) {
    test(`queue help ${reason}: the reply is queued once without --resume`, async () => {
      const w = await world({ queueHelp: async () => result });
      const sent = await codexSends(w.client, w.project, "Which region?");
      await reply(w.server, sent.message_id, { idempotency_key: "fallback", words: "East." });
      await w.server.codexWake.sweep();
      expect(queues(w.fake)).toHaveLength(1);
      expect(queues(w.fake)[0]!.args).not.toContain("--resume");
      expect(argOf(queues(w.fake)[0]!.args, "message")).toContain("East.");
    });
  }

  test("linked Inboxes both ways: a forwarded reply queues --resume once on its Codex owner, never on the other machine or on a repeated Send", async () => {
    const queueHelp = async () => ({ stdout: "  --resume" });
    const a = await world({ machines: true, queueHelp });
    const b = await world({ machines: true, queueHelp });
    const offered = await fetch(`${base(a.server)}/api/inbox/machines/offer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(offered.status).toBe(201);
    const { link } = (await offered.json()) as { link: string };
    const linked = await fetch(`${base(b.server)}/api/inbox/machines/link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ link, address: base(a.server), back: base(b.server) }),
    });
    expect(linked.status).toBe(201);

    for (const [owner, viewer, session] of [[a, b, THREAD], [b, a, OTHER_THREAD]] as const) {
      const ownerQueues = queues(owner.fake).length;
      const viewerQueues = queues(viewer.fake).length;
      const sent = await codexSends(owner.client, owner.project, "Continue when the other machine sends my answer.", session);
      const ownerHealth = await (await fetch(`${base(owner.server)}/api/inbox/health`)).json() as { inbox_id: string };
      const forward = `${base(viewer.server)}/api/inbox/m/${ownerHealth.inbox_id}`;
      const openedResponse = await fetch(`${forward}/threads/${sent.thread_id}`);
      expect(openedResponse.status).toBe(200);
      const opened = (await openedResponse.json()) as { cursor: number; thread: InboxThread };
      expect(opened.thread.messages[0]!.id).toBe(sent.message_id);
      const send = () => fetch(`${forward}/messages/${sent.message_id}/reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base(viewer.server) },
        body: JSON.stringify({ serverSession: viewer.server.serverSession, seen_through_seq: opened.cursor, idempotency_key: `linked-${session}`, words: "Continue the selected task." }),
      });
      const response = await send();
      expect(response.status).toBe(200);
      const replyId = ((await response.json()) as { reply: { id: string } }).reply.id;
      await owner.server.codexWake.sweep();
      await viewer.server.codexWake.sweep();
      expect(queues(owner.fake)).toHaveLength(ownerQueues + 1);
      expect(queues(viewer.fake)).toHaveLength(viewerQueues);
      const call = queues(owner.fake).at(-1)!;
      expect(call.args).toContain("--resume");
      expect(argOf(call.args, "thread")).toBe(session);
      expect(argOf(call.args, "message")).toContain(replyId);
      expect(viewer.server.store.message(replyId)).toBeNull();
      expect((await thread(owner.server, sent.thread_id)).messages.find((m) => m.id === replyId)!.delivery ?? null).toBeNull();

      // A response lost between the machines must not enqueue the same reply again.
      const replay = await send();
      expect(replay.status).toBe(200);
      expect(((await replay.json()) as { reply: { id: string } }).reply.id).toBe(replyId);
      await owner.server.codexWake.sweep();
      await viewer.server.codexWake.sweep();
      expect(queues(owner.fake)).toHaveLength(ownerQueues + 1);
      expect(queues(viewer.fake)).toHaveLength(viewerQueues);

      await owner.client.callTool({ name: "read_thread", arguments: { agent_session: session, thread_id: sent.thread_id }, _meta: codexMeta(session, Date.now() + 1) });
      await owner.server.codexWake.sweep();
      expect((await thread(owner.server, sent.thread_id)).messages.find((m) => m.id === replyId)!.delivery).toMatchObject({ host: "codex", session });
      const farRead = await (await fetch(`${forward}/threads/${sent.thread_id}`)).json() as { thread: InboxThread };
      expect(farRead.thread.messages.find((m) => m.id === replyId)!.delivery).toMatchObject({ host: "codex", session });
    }
  }, 20_000);

  test("goes in once through codex queue, never twice across sweeps and restarts, and is delivered once the thread's next turn calls a tool", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Ship the worker today?");
    // It wakes: the agent is told to end its turn, and the message says so.
    expect(sent.text).toContain(`${INBOX_REPLY_ARRIVES_TEXT} ${INBOX_REPLY_LOOK_TEXT}`);
    const asked = (await thread(w.server, sent.thread_id)).messages[0]!;
    expect(asked.author).toMatchObject({ kind: "agent", host: "codex", session: THREAD });
    expect(asked.wakes).toBe(true);

    const before = Date.now();
    const response = await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "Yes, ship it." });
    expect(response.status).toBe(200);
    const replyId = ((await response.json()) as { reply: { id: string } }).reply.id;
    await w.server.codexWake.sweep();
    await w.server.codexWake.sweep();

    const calls = queues(w.fake);
    expect(calls).toHaveLength(1);
    expect(argOf(calls[0]!.args, "thread")).toBe(THREAD);
    const message = argOf(calls[0]!.args, "message")!;
    const lines = message.split("\n");
    expect(lines[0]).toBe(`Plannotator Inbox: a reply (${replyId})`);
    expect(lines[1]).toBe(asCodex(INBOX_WAKE_INSTRUCTION));
    expect(message).toContain("Yes, ship it.");
    // Every value goes as --name=value, so text that starts with "-" is never read as a flag.
    expect(calls[0]!.args).toEqual(["queue", `--thread=${THREAD}`, `--message=${message}`]);

    // The window: queued, as the next turn (no Send now: Codex never takes a message mid-turn).
    const sessions = (await (await fetch(`${base(w.server)}/api/inbox/threads/${sent.thread_id}/sessions?asker=${THREAD}`)).json()) as {
      asker: { live: boolean; connection: { busy: boolean | null; send_now: boolean } | null };
    };
    expect(sessions.asker.live).toBe(true);
    expect(sessions.asker.connection).toMatchObject({ busy: null, send_now: false });
    expect((await thread(w.server, sent.thread_id)).messages.at(-1)!.delivery ?? null).toBeNull();

    // A restart: the claim is on disk, so it is not queued again.
    w.server.stop();
    const again = await w.start();
    await again.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(1);

    // A tool call from a turn that started BEFORE it was queued (the turn already running) is not its delivery.
    const client = await connect(again);
    await client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: sent.thread_id }, _meta: codexMeta(THREAD, before - 10_000) });
    // read_thread reads it: the reply counts as read (pendingReplies settles), and the claim is done with.
    await again.codexWake.sweep();
    expect(existsSync(join(w.dataDir, "inbox", "codex-queue"))).toBe(true);
    expect(readdirSync(join(w.dataDir, "inbox", "codex-queue")).filter((name) => name !== "dead")).toEqual([]);
    expect(queues(w.fake)).toHaveLength(1);
  });

  test("an item the busy thread reads before its turn ends is taken out of Codex's queue at once", async () => {
    const w = await world({ env: { FAKE_CODEX_QUEUE_DELAY_MS: "300" } });
    const sent = await codexSends(w.client, w.project, "Which region?");
    const running = Date.now() - 60_000;
    await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "us-east." });
    const sweeping = w.server.codexWake.sweep();
    // Read from the turn already running while `codex queue` still runs: taken out once the call says its id.
    await Bun.sleep(100);
    const read = await w.client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: sent.thread_id }, _meta: { ...codexMeta(THREAD, running), callId: "call_r1" } });
    codexRecords(w, "call_r1", read);
    await sweeping;
    await settle(() => unqueues(w.fake).length > 0);
    expect(queues(w.fake)).toHaveLength(1);
    expect(unqueues(w.fake)).toEqual([{ threadId: THREAD, queuedSubmissionId: expect.stringMatching(/^fq-\d+$/) }]);
  });

  test("a reply in a named thread is queued under the thread's short name, never its subject", async () => {
    const w = await world();
    const sent = (await w.client.callTool({
      name: "send_message",
      arguments: { body: "Quota is climbing.", subject: "Quota 93% used", thread: "Latest triage", project_path: w.project, agent_session: THREAD, agent_host: "codex", agent_name: "Codex" },
      _meta: codexMeta(THREAD),
    })).structuredContent as { message_id: string };
    const response = await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "Check the cache." });
    const replyId = ((await response.json()) as { reply: { id: string } }).reply.id;
    await w.server.codexWake.sweep();
    const message = argOf(queues(w.fake)[0]!.args, "message")!;
    expect(message.split("\n")[0]).toBe(`Plannotator Inbox: Latest triage (${replyId})`);
    expect(message).not.toContain("Quota 93% used");
  });

  test("the next turn's first Inbox tool call records the delivery", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Which retry policy?");
    const response = await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "Backoff." });
    const replyId = ((await response.json()) as { reply: { id: string } }).reply.id;
    await w.server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(1);
    // The woken turn answers with send_message: it started after the queue.
    await w.client.callTool({
      name: "send_message",
      arguments: { body: "Going with backoff.", reply_to: sent.message_id, agent_session: THREAD, agent_host: "codex" },
      _meta: codexMeta(THREAD, Date.now() + 5),
    });
    for (let waited = 0; waited < 2000; waited += 25) {
      if ((await thread(w.server, sent.thread_id)).messages.find((m) => m.id === replyId)?.delivery) break;
      await Bun.sleep(25);
    }
    const delivered = (await thread(w.server, sent.thread_id)).messages.find((m) => m.id === replyId)!;
    expect(delivered.delivery).toMatchObject({ state: "delivered", host: "codex", session: THREAD });
    // It reached the thread as its queued turn: nothing is taken out of Codex's queue.
    await w.server.codexWake.sweep();
    await Bun.sleep(200);
    expect(unqueues(w.fake)).toEqual([]);
  });

  test("a turn that starts while codex queue is still running (an idle thread) and calls a tool records the delivery", async () => {
    const w = await world({ env: { FAKE_CODEX_QUEUE_DELAY_MS: "1500" } });
    const sent = await codexSends(w.client, w.project, "Which retry policy?");
    const response = await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "Backoff." });
    const replyId = ((await response.json()) as { reply: { id: string } }).reply.id;
    const sweeping = w.server.codexWake.sweep();
    // Wait for the call to start, then the woken turn answers before it returns.
    for (let waited = 0; waited < 3000 && queues(w.fake).length === 0; waited += 25) await Bun.sleep(25);
    expect(queues(w.fake)).toHaveLength(1);
    await w.client.callTool({
      name: "send_message",
      arguments: { body: "Going with backoff.", reply_to: sent.message_id, agent_session: THREAD, agent_host: "codex" },
      _meta: codexMeta(THREAD, Date.now()),
    });
    // Not yet: the call has not said it queued.
    await Bun.sleep(100);
    expect((await thread(w.server, sent.thread_id)).messages.find((m) => m.id === replyId)!.delivery ?? null).toBeNull();
    // Once it exits 0, the turn that took it counts.
    await sweeping;
    expect((await thread(w.server, sent.thread_id)).messages.find((m) => m.id === replyId)!.delivery).toMatchObject({ host: "codex", session: THREAD });
    await w.server.codexWake.sweep();
    expect(readdirSync(join(w.dataDir, "inbox", "codex-queue"))).toEqual([]);
    expect(queues(w.fake)).toHaveLength(1);
  });

  test("a codex queue that hangs and runs out of time is never sent again and never marked delivered, across a restart; the line says saved", async () => {
    const w = await world();
    w.server.stop();
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: w.fake.home, env: { ...w.fake.env, FAKE_CODEX_QUEUE_DELAY_MS: "20000" } });
    const start = async () => {
      const server = await startInboxServer({ dataDir: w.dataDir, agentEnvironment: environment, codexWake: { extraClis: [], queueTimeoutMs: 400 } });
      servers.push(server);
      return server;
    };
    let server = await start();
    let client = await connect(server);
    const sent = await codexSends(client, w.project, "Ship it?");
    const response = await reply(server, sent.message_id, { idempotency_key: "k1", words: "Yes." });
    const replyId = ((await response.json()) as { reply: { id: string } }).reply.id;
    const before = Date.now();
    await server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(1);
    // The hung call was killed (fake.remove() fails the test if it still runs).
    for (let waited = 0; waited < 2000 && w.fake.live().length > 0; waited += 50) await Bun.sleep(50);
    expect(w.fake.live()).toEqual([]);
    expect(server.codexWake.uncertain(THREAD, replyId)).toBe(true);

    const check = async (s: InboxServer, c: Client) => {
      // The thread's next turn calls a tool: it may never have got the reply, so that is no delivery.
      await c.callTool({ name: "search", arguments: { query: "ship", project_path: w.project }, _meta: codexMeta(THREAD, Date.now() + 5) });
      await Bun.sleep(150);
      expect((await thread(s, sent.thread_id)).messages.find((m) => m.id === replyId)!.delivery ?? null).toBeNull();
      // Its line and its row say saved, not queued.
      const sessions = (await (await fetch(`${base(s)}/api/inbox/threads/${sent.thread_id}/sessions?asker=${THREAD}`)).json()) as { asker: { connection: { uncertain?: string[] } | null } };
      expect(sessions.asker.connection?.uncertain).toEqual([replyId]);
      const rows = (await (await fetch(`${base(s)}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string; delivery: { state: string; reason: string } | null }[] }[] };
      expect(rows.sections.flatMap((section) => section.threads).find((t) => t.thread_id === sent.thread_id)!.delivery).toMatchObject({ state: "saved", reason: "reads" });
      // And it is never sent again.
      await s.codexWake.sweep();
      expect(queues(w.fake)).toHaveLength(1);
    };
    await check(server, client);
    expect(before).toBeLessThan(Date.now());

    // A restart reads the claim back as uncertain, not as queued.
    server.stop();
    server = await start();
    client = await connect(server);
    expect(server.codexWake.uncertain(THREAD, replyId)).toBe(true);
    await check(server, client);

    // The agent reads the thread: the reply is settled the ordinary way, and the claim is done with.
    await client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: sent.thread_id }, _meta: codexMeta(THREAD) });
    await server.codexWake.sweep();
    expect(server.codexWake.uncertain(THREAD, replyId)).toBe(false);
    expect(readdirSync(join(w.dataDir, "inbox", "codex-queue"))).toEqual([]);
  }, 30_000);

  test("a turn during a codex queue that then fails is no delivery: the reply is tried again", async () => {
    const w = await world();
    const failFile = join(w.fake.root, "fail");
    writeFileSync(failFile, "1");
    w.server.stop();
    let clock = Date.now();
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: w.fake.home, env: { ...w.fake.env, FAKE_CODEX_QUEUE_FAIL_FILE: failFile, FAKE_CODEX_QUEUE_DELAY_MS: "800" } });
    const server = await startInboxServer({ dataDir: w.dataDir, agentEnvironment: environment, codexWake: { extraClis: [], now: () => clock } });
    servers.push(server);
    const client = await connect(server);
    const sent = await codexSends(client, w.project, "Ship it?");
    const response = await reply(server, sent.message_id, { idempotency_key: "k1", words: "Yes." });
    const replyId = ((await response.json()) as { reply: { id: string } }).reply.id;
    const sweeping = server.codexWake.sweep();
    for (let waited = 0; waited < 3000 && queues(w.fake).length === 0; waited += 25) await Bun.sleep(25);
    // A turn of that thread calls a tool while the call runs (it started after the queue began).
    await client.callTool({ name: "read_thread", arguments: { agent_session: THREAD }, _meta: codexMeta(THREAD, clock + 1) });
    await sweeping;
    expect((await thread(server, sent.thread_id)).messages.find((m) => m.id === replyId)!.delivery ?? null).toBeNull();
    writeFileSync(failFile, "");
    clock += 31_000;
    await server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(2);
  });

  test("a tool call with no session (search) from the thread's next turn still records the delivery", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Which retry policy?");
    const response = await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "Backoff." });
    const replyId = ((await response.json()) as { reply: { id: string } }).reply.id;
    await w.server.codexWake.sweep();
    await w.client.callTool({ name: "search", arguments: { query: "retry", project_path: w.project }, _meta: codexMeta(THREAD, Date.now() + 5) });
    for (let waited = 0; waited < 2000; waited += 25) {
      if ((await thread(w.server, sent.thread_id)).messages.find((m) => m.id === replyId)?.delivery) break;
      await Bun.sleep(25);
    }
    expect((await thread(w.server, sent.thread_id)).messages.find((m) => m.id === replyId)!.delivery).toMatchObject({ host: "codex", session: THREAD });
  });

  test("a codex exec run is never woken: its agent is told to read the thread later, it is not live, and nothing is queued", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Ship it?", THREAD, "exec");
    expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    expect((await thread(w.server, sent.thread_id)).messages[0]!.wakes).toBeUndefined();
    await Bun.sleep(100);
    const sessions = (await (await fetch(`${base(w.server)}/api/inbox/threads/${sent.thread_id}/sessions`)).json()) as { sessions: { session: string }[] };
    expect(sessions.sessions.map((s) => s.session)).not.toContain(THREAD);
    await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "Yes." });
    await w.server.codexWake.sweep();
    expect(queues(w.fake)).toEqual([]);
    expect(w.server.codexWake.status(THREAD)).toBeNull();
  });

  /** What a command the thread's shell runs sends (`plannotator inbox call`): its session, no Codex `_meta`. */
  const fromShell = (client: Client, project: string, args: Record<string, unknown>, session = THREAD) =>
    client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: session, agent_host: "codex", agent_name: "Codex", ...args } }) as Promise<{ content: { text: string }[]; structuredContent: { message_id: string; thread_id: string } }>;

  test("a command a woken thread's shell runs is that thread: its message wakes, and the person's reply to it goes in", async () => {
    const w = await world();
    await codexSends(w.client, w.project, "Starting.");
    const sent = await fromShell(w.client, w.project, { body: "From a script." });
    expect(sent.content[0]!.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    expect((await thread(w.server, sent.structuredContent.thread_id)).messages.at(-1)!.wakes).toBe(true);
    await reply(w.server, sent.structuredContent.message_id, { idempotency_key: "k1", words: "Thanks." });
    await w.server.codexWake.sweep();
    expect(argOf(queues(w.fake)[0]!.args, "message")).toContain("Thanks.");
    // A reply stays queued until a turn says it reached the thread: a command names no turn.
    await fromShell(w.client, w.project, { reply_to: sent.structuredContent.message_id, body: "Still working." });
    await Bun.sleep(50);
    const reachedIt = (await thread(w.server, sent.structuredContent.thread_id)).messages.find((m) => m.author.kind === "person");
    expect(reachedIt!.delivery ?? null).toBeNull();
  });

  test("a shell's command never makes a thread wake that was not woken: one the Inbox never woke, a codex exec run", async () => {
    const w = await world();
    const unknown = await fromShell(w.client, w.project, { body: "Who is this?" });
    expect(unknown.content[0]!.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    await codexSends(w.client, w.project, "One turn only.", OTHER_THREAD, "exec");
    expect((await fromShell(w.client, w.project, { body: "Still one turn." }, OTHER_THREAD)).content[0]!.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
  });

  test("a Tidy a woken thread answers from a script counts: the command says the wake arrived, and its writes are tidied", async () => {
    const clock = { behind: 3 * 60 * 60_000 };
    const w = await world({ storeNow: () => new Date(Date.now() - clock.behind) });
    const asked = await codexSends(w.client, w.project, ":::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::");
    clock.behind = 0;
    const tidy = await fetch(`${base(w.server)}/api/inbox/tidy`, windowPress(base(w.server), w.server.serverSession, { sessions: [THREAD], idempotency_key: "t1" }));
    expect(tidy.status).toBe(200);
    await w.server.codexWake.sweep();
    expect(argOf(queues(w.fake)[0]!.args, "message")).toContain(`--session codex:${THREAD}`);
    const stateOf = async () => ((await (await fetch(`${base(w.server)}/api/inbox/tidy`)).json()) as InboxTidyPlan).run!.agents[0]!;
    expect((await stateOf()).state).toBe("waiting");
    // The agent read the wake as a turn: a script's result never carries it a second time.
    const first = await fromShell(w.client, w.project, { reply_to: asked.message_id, body: "That one no longer applies.", idempotency_key: "s1" });
    expect(first.content[0]!.text).not.toContain("Tidy");
    await Bun.sleep(5);
    await fromShell(w.client, w.project, { reply_to: asked.message_id, body: "Nothing else to do here.", idempotency_key: "s2" });
    expect(await stateOf()).toMatchObject({ state: "tidied", updated: 1 });
  });

  test("without a Codex CLI that queues, nothing wakes: the message is MCP-only and nothing is run", async () => {
    for (const w of [await world({ codex: false }), await world({ env: { FAKE_CODEX_VERSION: "codex-cli 0.148.0" } })]) {
      const sent = await codexSends(w.client, w.project, "Ship it?");
      expect(sent.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
      expect((await thread(w.server, sent.thread_id)).messages[0]!.wakes).toBeUndefined();
      await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "Yes." });
      await w.server.codexWake.sweep();
      expect(queues(w.fake)).toEqual([]);
      expect(w.server.codexWake.status(THREAD)).toBeNull();
    }
  });

  test("a thread Codex does not know is ended: the reply is saved for the next agent, and it is woken again once the thread is back", async () => {
    const w = await world();
    const unknown = join(w.fake.root, "unknown-threads");
    writeFileSync(unknown, THREAD);
    // The env is the server's, fixed at start: point the fake at the file.
    w.server.stop();
    const fake = w.fake;
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { ...fake.env, FAKE_CODEX_UNKNOWN_FILE: unknown } });
    const server = await startInboxServer({ dataDir: w.dataDir, agentEnvironment: environment, codexWake: { extraClis: [] } });
    servers.push(server);
    const client = await connect(server);
    const sent = await codexSends(client, w.project, "Ship it?");
    await reply(server, sent.message_id, { idempotency_key: "k1", words: "Yes." });
    await server.codexWake.sweep();
    await server.codexWake.sweep();
    expect(queues(fake)).toHaveLength(1);
    expect(server.codexWake.status(THREAD)).toBe("dead");
    const sessions = (await (await fetch(`${base(server)}/api/inbox/threads/${sent.thread_id}/sessions?asker=${THREAD}`)).json()) as { asker: { live: boolean } };
    expect(sessions.asker.live).toBe(false);
    // The row says so: saved, because the session that asked has ended.
    const rows = (await (await fetch(`${base(server)}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string; delivery: { state: string; reason: string } | null }[] }[] };
    const row = rows.sections.flatMap((section) => section.threads).find((t) => t.thread_id === sent.thread_id)!;
    expect(row.delivery).toMatchObject({ state: "saved", reason: "ended" });

    // The thread comes back (resumed under this Codex): its next tool call clears it, and the reply goes.
    writeFileSync(unknown, "");
    await client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: sent.thread_id, format: "full" }, _meta: codexMeta(THREAD) });
    expect(server.codexWake.status(THREAD)).toBe("alive");
  });

  test("another failure is tried again later, and goes once it works", async () => {
    const w = await world();
    const failFile = join(w.fake.root, "fail");
    writeFileSync(failFile, "1");
    w.server.stop();
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: w.fake.home, env: { ...w.fake.env, FAKE_CODEX_QUEUE_FAIL_FILE: failFile } });
    let clock = Date.now();
    const server = await startInboxServer({ dataDir: w.dataDir, agentEnvironment: environment, codexWake: { extraClis: [], now: () => clock } });
    servers.push(server);
    const client = await connect(server);
    const sent = await codexSends(client, w.project, "Ship it?");
    await reply(server, sent.message_id, { idempotency_key: "k1", words: "Yes." });
    await server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(1);
    expect(server.codexWake.status(THREAD)).toBe("alive");
    // Within the back-off nothing runs.
    await server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(1);
    // After it, it is tried again (still failing), then the wait doubles.
    clock += 31_000;
    await server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(2);
    clock += 31_000;
    await server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(2);
    // Codex works again: it goes, once.
    writeFileSync(failFile, "");
    clock += 61_000;
    await server.codexWake.sweep();
    await server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(3);
    clock += 10 * 60_000;
    await server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(3);
  });
});

describe("a Tidy through the Codex wake", () => {
  const QUESTION = ":::question\nShip it?\n\n- [ ] Yes\n- [ ] No\n:::";
  const fromShell = (client: Client, project: string, args: Record<string, unknown>) =>
    client.callTool({ name: "send_message", arguments: { project_path: project, agent_session: THREAD, agent_host: "codex", agent_name: "Codex", ...args } }) as Promise<{ content: { text: string }[]; structuredContent: { message_id: string; thread_id: string } }>;

  /** A question old enough to Tidy, then the Tidy; `file` holds what the fake `codex` reads from its `flag` file. */
  async function tidied(options: { codex?: boolean; env?: (root: string) => Record<string, string>; file?: string; now?: () => number; queueTimeoutMs?: number; trigger?: string } = {}) {
    const clock = { behind: 3 * 60 * 60_000 };
    const w = await world({ ...options, storeNow: () => new Date(Date.now() - clock.behind) });
    if (options.file) writeFileSync(join(w.fake.root, "flag"), options.file);
    const asked = await codexSends(w.client, w.project, QUESTION, THREAD, options.trigger);
    clock.behind = 0;
    const started = await fetch(`${base(w.server)}/api/inbox/tidy`, windowPress(base(w.server), w.server.serverSession, { sessions: [THREAD], idempotency_key: "t1" }));
    expect(started.status).toBe(200);
    await w.server.codexWake.sweep();
    const note = (await thread(w.server, asked.thread_id)).messages.find((m) => m.tidy)!;
    const read = async (turnStartedAt = Date.now() + 5) => {
      const result = (await w.client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: asked.thread_id }, _meta: codexMeta(THREAD, turnStartedAt) })) as { content: { text: string }[]; structuredContent: { tidy?: { id: string } } };
      return { text: result.content.map((part) => part.text).join("\n"), tidy: result.structuredContent.tidy };
    };
    const state = async () => ((await (await fetch(`${base(w.server)}/api/inbox/tidy`)).json()) as InboxTidyPlan).run!.agents[0]!.state;
    return { ...w, asked, note, read, state };
  }

  const STUCK: [string, Parameters<typeof tidied>[0]][] = [
    ["codex queue ran out of time", { env: () => ({ FAKE_CODEX_QUEUE_DELAY_MS: "20000" }), queueTimeoutMs: 400 }],
    ["codex queue keeps failing", { env: (root) => ({ FAKE_CODEX_QUEUE_FAIL_FILE: join(root, "flag") }), file: "1" }],
    ["Codex does not know the thread", { env: (root) => ({ FAKE_CODEX_UNKNOWN_FILE: join(root, "flag") }), file: THREAD }],
  ];
  for (const [name, options] of STUCK) {
    test(`${name}: the thread's next read hands the Tidy over, once`, async () => {
      const t = await tidied(options);
      // The hung call was killed (fake.remove() fails the test if it still runs).
      for (let waited = 0; waited < 2000 && t.fake.live().length > 0; waited += 50) await Bun.sleep(50);
      expect(await t.state()).toBe("waiting");
      const first = await t.read();
      expect(first.text).toContain(INBOX_TIDY_INSTRUCTION);
      expect(first.tidy?.id).toBe(t.note.id);
      expect(await t.state()).toBe("delivered");
      expect((await t.read()).tidy).toBeUndefined();
      await t.server.codexWake.sweep();
    });
  }

  test("a queued wake: a read in the turn already running still hands the Tidy over, since a queue may never become a turn", async () => {
    const t = await tidied();
    expect(queues(t.fake)).toHaveLength(1);
    expect((await t.read(Date.now() - 60_000)).tidy?.id).toBe(t.note.id);
    expect(await t.state()).toBe("delivered");
    expect((await t.read()).tidy).toBeUndefined();
  });

  test("no Codex CLI when the Tidy landed, one found later: a read hands it over", async () => {
    const clock = { ahead: 0 };
    const t = await tidied({ codex: false, now: () => Date.now() + clock.ahead });
    expect(queues(t.fake)).toHaveLength(0);
    t.fake.install("codex");
    // Past the 60 s the empty answer is kept, so this call's own wake check finds the CLI.
    clock.ahead = 61_000;
    expect(await t.server.codexWake.cli()).not.toBeNull();
    expect((await t.read()).tidy?.id).toBe(t.note.id);
    expect(await t.state()).toBe("delivered");
    await t.server.codexWake.sweep();
  });

  test("a disowned thread back in a real turn: its first write stays clean, and the wake queues the Tidy once", async () => {
    const t = await tidied({ env: (root) => ({ FAKE_CODEX_UNKNOWN_FILE: join(root, "flag") }), file: THREAD });
    expect(t.server.codexWake.status(THREAD)).toBe("dead");
    const before = queues(t.fake).length;
    writeFileSync(join(t.fake.root, "flag"), "");
    const write = await codexSends(t.client, t.project, "Back on it.");
    expect(write.text).not.toContain(INBOX_TIDY_INSTRUCTION);
    await t.server.codexWake.sweep();
    expect(queues(t.fake)).toHaveLength(before + 1);
    expect(queues(t.fake).at(-1)!.args.find((arg) => arg.includes(INBOX_TIDY_INSTRUCTION))).toBeDefined();
  });

  test("a codex exec thread a Tidy named is still not a thread that wakes: its shell's message says to read later", async () => {
    const t = await tidied({ trigger: "exec" });
    const sent = await fromShell(t.client, t.project, { reply_to: t.asked.message_id, body: "From a script." });
    expect(sent.content[0]!.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    expect((await thread(t.server, t.asked.thread_id)).messages.find((m) => m.id === sent.structuredContent.message_id)!.wakes).toBeUndefined();
  });

  test("a thread Codex disowned does not wake from its shell, until a turn of its own says it is back", async () => {
    const w = await world({ env: (root) => ({ FAKE_CODEX_UNKNOWN_FILE: join(root, "flag") }) });
    writeFileSync(join(w.fake.root, "flag"), THREAD);
    const sent = await codexSends(w.client, w.project, "Ship it?");
    await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "Yes." });
    await w.server.codexWake.sweep();
    expect(w.server.codexWake.status(THREAD)).toBe("dead");
    // A shell's send names no thread, so each starts its own: read it there.
    const wakesOf = async (result: { structuredContent: { message_id: string; thread_id: string } }) =>
      (await thread(w.server, result.structuredContent.thread_id)).messages.find((m) => m.id === result.structuredContent.message_id)!.wakes;

    const script = await fromShell(w.client, w.project, { body: "From a script." });
    expect(script.content[0]!.text).toContain(INBOX_REPLY_READ_LATER_TEXT);
    expect(await wakesOf(script)).toBeUndefined();
    await w.server.codexWake.sweep();

    writeFileSync(join(w.fake.root, "flag"), "");
    await w.client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: sent.thread_id }, _meta: codexMeta(THREAD) });
    const back = await fromShell(w.client, w.project, { body: "Back." });
    expect(back.content[0]!.text).toContain(INBOX_REPLY_ARRIVES_TEXT);
    expect(await wakesOf(back)).toBe(true);
  });
});

describe("Settings → Agents: whether the Inbox can wake Codex", () => {
  const codexRow = async (server: InboxServer) => {
    const model = (await (await fetch(`${base(server)}/api/inbox/agents`)).json()) as { agents: { id: string; wakes?: boolean; reach: { kind: string; on: boolean } }[] };
    return model.agents.find((agent) => agent.id === "codex")!;
  };
  const connectCodex = (fake: FakeAgents) => {
    mkdirSync(join(fake.home, ".codex"), { recursive: true });
    writeFileSync(join(fake.home, ".codex", "config.toml"), '[mcp_servers.plannotator-inbox]\ncommand = "plannotator"\nargs = ["inbox", "mcp"]\n');
  };

  test("a connected Codex that queues wakes; one before 0.149 does not; a row that is not connected says nothing", async () => {
    const w = await world();
    expect((await codexRow(w.server)).wakes).toBeUndefined();
    connectCodex(w.fake);
    const row = await codexRow(w.server);
    expect(row.reach).toMatchObject({ kind: "mcp", on: true });
    expect(row.wakes).toBe(true);
    const old = await world({ env: { FAKE_CODEX_VERSION: "codex-cli 0.148.0" } });
    connectCodex(old.fake);
    expect((await codexRow(old.server)).wakes).toBe(false);
  });
});

describe("a wake that ran out of time: it is never sent again, so the thread's own read ends it", () => {
  /** A Codex whose `codex queue` hangs, so every wake is given up on (uncertain, claimed). */
  async function hung() {
    const w = await world();
    w.server.stop();
    const environment = createAgentEnvironmentFor({ platform: "linux", homeDir: w.fake.home, env: { ...w.fake.env, FAKE_CODEX_QUEUE_DELAY_MS: "20000" } });
    const server = await startInboxServer({ dataDir: w.dataDir, agentEnvironment: environment, codexWake: { extraClis: [], queueTimeoutMs: 300 } });
    servers.push(server);
    const client = await connect(server);
    const givenUp = async (id: string, session = THREAD) => {
      await server.codexWake.sweep();
      expect(server.codexWake.uncertain(session, id)).toBe(true);
      for (let waited = 0; waited < 2000 && w.fake.live().length > 0; waited += 50) await Bun.sleep(50);
    };
    const read = (session: string, threadId: string, extra: Record<string, unknown> = {}) =>
      client.callTool({ name: "read_thread", arguments: { thread_id: threadId, agent_session: session, ...extra }, _meta: codexMeta(session) });
    const list = async (session = THREAD) =>
      ((await client.callTool({ name: "read_thread", arguments: { project_path: w.project, agent_session: session }, _meta: codexMeta(session) })).structuredContent as { threads: { thread_id: string; unread: boolean; tagged_you?: true }[] }).threads;
    const claims = async () => {
      await server.codexWake.sweep();
      return readdirSync(join(w.dataDir, "inbox", "codex-queue"));
    };
    return { w, server, client, givenUp, read, list, claims };
  }
  const addressed = async (server: InboxServer, threadId: string, words: string) => {
    const response = await fetch(`${base(server)}/api/inbox/threads/${threadId}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, session: THREAD, body: words, idempotency_key: words }),
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { message: { id: string } }).message.id;
  };

  test("a message addressed to the thread: a turn's tool call changes nothing, its read delivers it, the claim goes and nothing is sent again", async () => {
    const { w, server, client, givenUp, read, list, claims } = await hung();
    const sent = await codexSends(client, w.project, "Working on the ledger.");
    const words = await addressed(server, sent.thread_id, "Also bump the version.");
    await givenUp(words);
    await client.callTool({ name: "search", arguments: { query: "ledger", project_path: w.project }, _meta: codexMeta(THREAD, Date.now() + 5) });
    expect((await list()).find((row) => row.thread_id === sent.thread_id)!.unread).toBe(true);

    await read(THREAD, sent.thread_id);
    expect((await thread(server, sent.thread_id)).messages.find((m) => m.id === words)!.delivery).toMatchObject({ host: "codex", session: THREAD });
    expect(await claims()).toEqual([]);
    expect(server.codexWake.uncertain(THREAD, words)).toBe(false);
    expect((await list()).find((row) => row.thread_id === sent.thread_id)!.unread).toBe(false);
    expect(queues(w.fake)).toHaveLength(1);
  }, 30_000);

  test("a page that does not show it, or another session's read, settles nothing", async () => {
    const { w, server, client, givenUp, read, list } = await hung();
    const sent = await codexSends(client, w.project, "Working on the ledger.");
    const words = await addressed(server, sent.thread_id, "Also bump the version.");
    await givenUp(words);

    await read(THREAD, sent.thread_id, { before: words });
    await read(OTHER_THREAD, sent.thread_id);
    expect((await thread(server, sent.thread_id)).messages.find((m) => m.id === words)!.delivery ?? null).toBeNull();
    expect(server.codexWake.uncertain(THREAD, words)).toBe(true);
    expect((await list()).find((row) => row.thread_id === sent.thread_id)!.unread).toBe(true);
  }, 30_000);

  test("a New message in a thread the session never wrote in: its list shows it, and its read settles it", async () => {
    const { w, server, client, givenUp, read, list, claims } = await hung();
    await codexSends(client, w.project, "Working on the ledger.");
    const response = await fetch(`${base(server)}/api/inbox/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, to: { host: "codex", session: THREAD }, body: "Idea: retry the webhook on a 409.", idempotency_key: "n1" }),
    });
    expect(response.status).toBe(200);
    const root = ((await response.json()) as { message: { id: string } }).message.id;
    await givenUp(root);

    expect((await list()).find((row) => row.thread_id === root)).toMatchObject({ unread: true });
    await read(THREAD, root);
    expect(await claims()).toEqual([]);
    expect((await list()).map((row) => row.thread_id)).not.toContain(root);
  }, 30_000);

  test("a waking tag, and a reply the thread owns that tags another: each read settles that session's own copy and no one else's", async () => {
    const { w, server, client, givenUp, read, list, claims } = await hung();
    await codexSends(client, w.project, "Working on the ledger.");
    const claude = (await client.callTool({
      name: "send_message",
      arguments: { body: "Which retry policy?", project_path: w.project, agent_session: "ses-claude", agent_host: "claude-code", agent_name: "Claude Code" },
    })).structuredContent as { message_id: string; thread_id: string };
    const poll = await fetch(`${base(server)}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session: "ses-claude", host: "claude-code", project_path: w.project, waitMs: 0, [INBOX_TAGS_POLL_FIELD]: true }),
    });
    expect(poll.ok).toBe(true);
    const tagging = await reply(server, claude.message_id, { idempotency_key: "k1", words: "@Codex check this too.", tags: [{ host: "codex", session: THREAD }] });
    expect(tagging.status).toBe(200);
    const tagged = ((await tagging.json()) as { reply: { id: string } }).reply.id;
    await givenUp(tagged);
    expect((await list()).find((row) => row.thread_id === claude.thread_id)).toMatchObject({ unread: true, tagged_you: true });

    await read(THREAD, claude.thread_id);
    expect(await claims()).toEqual([]);
    expect((await list()).map((row) => row.thread_id)).not.toContain(claude.thread_id);
    const stored = (await thread(server, claude.thread_id)).messages.find((m) => m.id === tagged)!;
    expect(stored.tags!.find((t) => t.session === THREAD)!.delivery).toMatchObject({ session: THREAD });
    expect(stored.delivery ?? null).toBeNull();

    const asked = await codexSends(client, w.project, "Which store?", OTHER_THREAD);
    const owned = await reply(server, asked.message_id, { idempotency_key: "k2", words: "@Claude this too.", tags: [{ host: "claude-code", session: "ses-claude" }] });
    expect(owned.status).toBe(200);
    const ownedId = ((await owned.json()) as { reply: { id: string } }).reply.id;
    await givenUp(ownedId, OTHER_THREAD);
    await read(OTHER_THREAD, asked.thread_id);
    expect(await claims()).toEqual([]);
    expect((await list(OTHER_THREAD)).find((row) => row.thread_id === asked.thread_id)!.unread).toBe(false);
  }, 30_000);
});

describe("tags and New message", () => {
  test("a Codex thread tagged in a Claude Code thread gets the tagged wake once; the owner is untouched", async () => {
    const w = await world();
    // The Codex thread is seen (its tool call): live, taggable, woken.
    await codexSends(w.client, w.project, "Working on the ledger.");
    const owner = (await w.client.callTool({
      name: "send_message",
      arguments: { body: "Which retry policy?", project_path: w.project, agent_session: "ses-claude", agent_host: "claude-code", agent_name: "Claude Code" },
    })).structuredContent as { message_id: string; thread_id: string };
    // The owner's connection polls (it understands tags).
    await fetch(`${base(w.server)}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.server.token}` },
      body: JSON.stringify({ session: "ses-claude", host: "claude-code", project_path: w.project, waitMs: 0, [INBOX_TAGS_POLL_FIELD]: true }),
    });
    const response = await reply(w.server, owner.message_id, { idempotency_key: "k1", words: "@Codex check this too.", tags: [{ host: "codex", session: THREAD }] });
    expect(response.status).toBe(200);
    await w.server.codexWake.sweep();
    const calls = queues(w.fake);
    expect(calls).toHaveLength(1);
    expect(argOf(calls[0]!.args, "thread")).toBe(THREAD);
    const lines = argOf(calls[0]!.args, "message")!.split("\n");
    expect(lines[1]).toBe(asCodex(INBOX_TAGGED_INSTRUCTION));
  });

  test("New message to a live Codex thread is queued with the New message wake", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Working on the ledger.");
    const sessions = (await (await fetch(`${base(w.server)}/api/inbox/threads/${sent.thread_id}/sessions`)).json()) as { sessions: { session: string; host: string }[] };
    expect(sessions.sessions).toContainEqual(expect.objectContaining({ session: THREAD, host: "codex" }));
    const response = await fetch(`${base(w.server)}/api/inbox/threads/${sent.thread_id}/message`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: w.server.serverSession, session: THREAD, body: "Also bump the version.", idempotency_key: "m1" }),
    });
    expect(response.status).toBe(200);
    await w.server.codexWake.sweep();
    const calls = queues(w.fake);
    expect(calls).toHaveLength(1);
    expect(argOf(calls[0]!.args, "message")!.split("\n")[1]).toBe(asCodex(INBOX_MESSAGE_INSTRUCTION));
  });

  test("two threads each get their own reply, and only theirs", async () => {
    const w = await world();
    const a = await codexSends(w.client, w.project, "A?", THREAD);
    const b = await codexSends(w.client, w.project, "B?", OTHER_THREAD);
    await reply(w.server, a.message_id, { idempotency_key: "ka", words: "for A" });
    await reply(w.server, b.message_id, { idempotency_key: "kb", words: "for B" });
    await w.server.codexWake.sweep();
    const calls = queues(w.fake).map((call) => ({ thread: argOf(call.args, "thread"), message: argOf(call.args, "message")! }));
    expect(calls).toHaveLength(2);
    expect(calls.find((c) => c.thread === THREAD)!.message).toContain("for A");
    expect(calls.find((c) => c.thread === OTHER_THREAD)!.message).toContain("for B");
    expect(calls.find((c) => c.thread === THREAD)!.message).not.toContain("for B");
  });
});

test("a wake Codex holds in its queue never says nothing open, since the agent may ask first; the person's words stay", async () => {
  const w = await world();
  const sent = await codexSends(w.client, w.project, "A plain update.");
  await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "Keep going, nothing open on my side." });
  await w.server.codexWake.sweep();
  const text = argOf(queues(w.fake)[0]!.args, "message")!;
  expect(text.split("\n")[2]).toBe(`[Thread ${sent.thread_id}: 2 messages. Your last message was just now]`);
  expect(text.split("nothing open")).toHaveLength(2);
  expect(text).toContain("Keep going, nothing open on my side.");
});

describe("a reply moved back to the Codex thread told to stop", () => {
  const WORDS = "Yours again: use the ARM runner.";
  const OTHER_SESSION = "session-new-owner";
  const until = async (check: () => boolean | Promise<boolean>) => {
    for (let waited = 0; waited < 3_000; waited += 25) {
      if (await check()) return;
      await Bun.sleep(25);
    }
    throw new Error("timed out");
  };

  /** A Codex thread asks, the person hands the thread to another session, and the notice is queued. */
  async function handedOff() {
    const clock = { now: Date.now() };
    const w = await world({ sessionsNow: () => clock.now });
    const turn = Date.now() - 5_000;
    const toolCall = (body: string, at: number) =>
      w.client.callTool({ name: "send_message", arguments: { body, project_path: w.project, agent_session: THREAD, agent_host: "codex", agent_name: "Codex" }, _meta: codexMeta(THREAD, at) });
    const sent = (await toolCall("Which runner?", turn)).structuredContent as { message_id: string; thread_id: string };
    const poll = await fetch(`${base(w.server)}/api/inbox/bridge/poll`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.server.token}` },
      body: JSON.stringify({ session: OTHER_SESSION, host: "pi", waitMs: 0, tags: true }),
    });
    expect(poll.status).toBe(200);
    const id = ((await (await reply(w.server, sent.message_id, { idempotency_key: "k1", words: WORDS, tags: [{ host: "pi", session: OTHER_SESSION, mode: "handoff" }] })).json()) as { reply: { id: string } }).reply.id;
    await until(async () => {
      await w.server.codexWake.sweep();
      return queues(w.fake).length > 0;
    });
    // Its notice goes once, however many sweeps pass.
    await w.server.codexWake.sweep();
    await w.server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(1);
    const words = () => queues(w.fake).filter((call) => argOf(call.args, "message")!.includes(WORDS));
    const message = async () => (await thread(w.server, sent.thread_id)).messages.find((m) => m.id === id)!;
    const moveBack = async () => {
      clock.now += INBOX_ASKER_RESTART_GRACE_MS + 1;
      await toolCall("Still here.", turn);
      const moved = await fetch(`${base(w.server)}/api/inbox/messages/${id}/to`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serverSession: w.server.serverSession, to: { host: "codex", session: THREAD } }),
      });
      expect(moved.status).toBe(200);
      await w.server.codexWake.sweep();
      await w.server.codexWake.sweep();
    };
    return { ...w, toolCall, turn, words, message, moveBack };
  }

  test("its notice still queued: the words are queued too, and only a later turn's tool call delivers them", async () => {
    const w = await handedOff();
    await w.moveBack();
    expect(w.words()).toHaveLength(1);
    expect((await w.message()).delivery ?? null).toBeNull();
    await w.toolCall("The next turn.", Date.now() + 1_000);
    await until(async () => !!(await w.message()).delivery);
    expect((await w.message()).delivery).toMatchObject({ session: THREAD });
    await w.server.codexWake.sweep();
    expect(w.words()).toHaveLength(1);
  }, 30_000);

  test("its notice taken by a turn: the words are queued once", async () => {
    const w = await handedOff();
    await w.toolCall("The next turn took the notice.", Date.now() + 1_000);
    await until(async () => !!(await w.message()).tags?.[0]?.delivery);
    expect((await w.message()).delivery ?? null).toBeNull();
    await w.moveBack();
    expect(w.words()).toHaveLength(1);
    expect((await w.message()).delivery ?? null).toBeNull();
  }, 30_000);
});

describe("review: the queued copy is taken out only when the thread had the whole item", () => {
  test("a reply the read showed only as one clipped line keeps its queued copy", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Which region?");
    const running = Date.now() - 60_000;
    const long = `Start here. ${"more detail ".repeat(120)}TAIL-ONLY-IN-FULL`;
    await reply(w.server, sent.message_id, { idempotency_key: "k1", words: long });
    await w.server.codexWake.sweep();
    await reply(w.server, sent.message_id, { idempotency_key: "k2", words: "And one more thing." });
    await w.server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(2);
    // The running turn reads the newest message only: the long reply is one clipped line.
    const read = await w.client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: sent.thread_id, limit: 1 }, _meta: { ...codexMeta(THREAD, running), callId: "call_l1" } });
    codexRecords(w, "call_l1", read);
    const text = (read.content as { text: string }[]).map((c) => c.text).join("\n");
    expect(text).toContain("And one more thing.");
    expect(text).not.toContain("TAIL-ONLY-IN-FULL");
    await w.server.codexWake.sweep();
    await settle(() => unqueues(w.fake).length > 0);
    // Many looks later (100 ms each in tests), still one: only the reply shown whole may be taken out; the clipped one
    // must still reach the thread as its queued turn.
    await Bun.sleep(1_000);
    expect(unqueues(w.fake)).toHaveLength(1);
  });

  test("a claim queued without an id (made before the change, or a Codex that words its answer otherwise) still reads queued after a restart", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Which region?");
    const response = await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "us-east." });
    const replyId = ((await response.json()) as { reply: { id: string } }).reply.id;
    await w.server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(1);
    expect(w.server.codexWake.uncertain(THREAD, replyId)).toBe(false);
    writeFileSync(join(w.dataDir, "inbox", "codex-queue", `${replyId}.${THREAD}`, "queued.json"), `${JSON.stringify({ at: Date.now() })}\n`);
    w.server.stop();
    const again = await w.start();
    await again.codexWake.sweep();
    expect(again.codexWake.uncertain(THREAD, replyId)).toBe(false);
  });
});

describe("a queued copy is taken out only once Codex recorded the read that showed it whole", () => {
  const readWhole = (w: World, threadId: string, call: string, client = w.client) =>
    client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: threadId }, _meta: { ...codexMeta(THREAD, Date.now() - 60_000), callId: call } });

  test("read whole, then recorded: taken out once, and the claim is done with", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Which region?");
    await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "us-east." });
    await w.server.codexWake.sweep();
    expect(queues(w.fake)).toHaveLength(1);
    const read = await readWhole(w, sent.thread_id, "call_a");
    await w.server.codexWake.sweep();
    await Bun.sleep(300);
    // Not recorded yet: nothing is taken out, and the claim stays.
    expect(unqueues(w.fake)).toEqual([]);
    expect(readdirSync(join(w.dataDir, "inbox", "codex-queue")).filter((name) => name !== "dead")).toHaveLength(1);
    codexRecords(w, "call_a", read);
    await settle(() => unqueues(w.fake).length > 0);
    expect(unqueues(w.fake)).toEqual([{ threadId: THREAD, queuedSubmissionId: expect.stringMatching(/^fq-\d+$/) }]);
    await settle(() => readdirSync(join(w.dataDir, "inbox", "codex-queue")).filter((name) => name !== "dead").length === 0);
    await w.server.codexWake.sweep();
    await Bun.sleep(300);
    expect(unqueues(w.fake)).toHaveLength(1);
    expect(readdirSync(join(w.dataDir, "inbox", "codex-queue")).filter((name) => name !== "dead")).toEqual([]);
  });

  test("read whole but its answer never reached the thread (the call cut, the turn stopped): the copy runs as its turn", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Which region?");
    await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "us-east." });
    await w.server.codexWake.sweep();
    await readWhole(w, sent.thread_id, "call_b");
    // Codex's stand-in output for a call that never finished carries none of the read.
    codexRecords(w, "call_b", "aborted");
    await Bun.sleep(600);
    // The queued copy starts as the next turn: delivered as before, never taken out.
    await w.client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: sent.thread_id }, _meta: codexMeta(THREAD, Date.now() + 5) });
    await w.server.codexWake.sweep();
    await Bun.sleep(300);
    expect(unqueues(w.fake)).toEqual([]);
    expect(readdirSync(join(w.dataDir, "inbox", "codex-queue")).filter((name) => name !== "dead")).toEqual([]);
  });

  test("no rollout of the thread to be found: the copy runs as its turn", async () => {
    const w = await world({ rollout: false });
    const sent = await codexSends(w.client, w.project, "Which region?");
    await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "us-east." });
    await w.server.codexWake.sweep();
    await readWhole(w, sent.thread_id, "call_m");
    await Bun.sleep(600);
    await w.client.callTool({ name: "read_thread", arguments: { agent_session: THREAD, thread_id: sent.thread_id }, _meta: codexMeta(THREAD, Date.now() + 5) });
    await w.server.codexWake.sweep();
    await Bun.sleep(300);
    expect(unqueues(w.fake)).toEqual([]);
    expect(readdirSync(join(w.dataDir, "inbox", "codex-queue")).filter((name) => name !== "dead")).toEqual([]);
  });

  test("an answer too long for Codex to hand over uncut keeps the copy, though the message was shown whole", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, `Which region? ${"context ".repeat(1_200)}`);
    await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "us-east." });
    await w.server.codexWake.sweep();
    const read = await readWhole(w, sent.thread_id, "call_c");
    codexRecords(w, "call_c", read);
    await Bun.sleep(600);
    await w.server.codexWake.sweep();
    expect(unqueues(w.fake)).toEqual([]);
  });

  test("a restart between the read and Codex's record: the copy is still taken out, once", async () => {
    const w = await world();
    const sent = await codexSends(w.client, w.project, "Which region?");
    await reply(w.server, sent.message_id, { idempotency_key: "k1", words: "us-east." });
    await w.server.codexWake.sweep();
    const read = await readWhole(w, sent.thread_id, "call_d");
    w.server.stop();
    codexRecords(w, "call_d", read);
    const again = await w.start();
    await again.codexWake.sweep();
    await settle(() => unqueues(w.fake).length > 0);
    expect(unqueues(w.fake)).toHaveLength(1);
    await again.codexWake.sweep();
    await Bun.sleep(300);
    expect(unqueues(w.fake)).toHaveLength(1);
    expect(queues(w.fake)).toHaveLength(1);
  });
});

describe("replies the person sends one after another", () => {
  const failing = (root: string) => ({ FAKE_CODEX_QUEUE_FAIL_FILE: join(root, "fail") });
  const words = (w: World) => queues(w.fake).map((call) => /FIRST|SECOND/.exec(call.args.join(" "))![0]);
  const turn = (w: World, at: number) => w.client.callTool({ name: "search", arguments: { query: "nothing", project_path: w.project }, _meta: codexMeta(THREAD, at) });

  test("one whose codex queue failed goes before the next, at once, and both are delivered", async () => {
    let clock = Date.now();
    const w = await world({ now: () => clock, env: failing });
    const sent = await codexSends(w.client, w.project, "Ship?");
    writeFileSync(join(w.fake.root, "fail"), "1");
    await reply(w.server, sent.message_id, { idempotency_key: "a", words: "FIRST" });
    await settle(() => queues(w.fake).length === 1);
    await w.server.codexWake.sweep();
    writeFileSync(join(w.fake.root, "fail"), "0");
    clock += 2_000;
    await reply(w.server, sent.message_id, { idempotency_key: "b", words: "SECOND" });
    await settle(() => queues(w.fake).length === 3);
    await w.server.codexWake.sweep();
    expect(words(w)).toEqual(["FIRST", "FIRST", "SECOND"]);
    await turn(w, clock + 5_000);
    expect((await thread(w.server, sent.thread_id)).messages.slice(1).map((m) => !!m.delivery)).toEqual([true, true]);
  });

  test("one that may not have gone stays marked so after the next is delivered, until the agent reads the thread", async () => {
    const w = await world({ queueTimeoutMs: 700, env: (root) => ({ FAKE_CODEX_QUEUE_DELAY_FILE: join(root, "slow") }) });
    const sent = await codexSends(w.client, w.project, "Ship?");
    writeFileSync(join(w.fake.root, "slow"), "30000");
    await reply(w.server, sent.message_id, { idempotency_key: "a", words: "FIRST" });
    const first = (await thread(w.server, sent.thread_id)).messages[1]!.id;
    await settle(() => w.server.codexWake.uncertain(THREAD, first));
    writeFileSync(join(w.fake.root, "slow"), "0");
    await reply(w.server, sent.message_id, { idempotency_key: "b", words: "SECOND" });
    await settle(() => queues(w.fake).length === 2);
    await w.server.codexWake.sweep();
    await turn(w, Date.now() + 5_000);
    await w.server.codexWake.sweep();
    expect((await thread(w.server, sent.thread_id)).messages.slice(1).map((m) => !!m.delivery)).toEqual([false, true]);
    expect(w.server.codexWake.uncertain(THREAD, first)).toBe(true);
    await w.client.callTool({ name: "read_thread", arguments: { thread_id: sent.thread_id, agent_session: THREAD, project_path: w.project }, _meta: codexMeta(THREAD) });
    await w.server.codexWake.sweep();
    expect(w.server.codexWake.uncertain(THREAD, first)).toBe(false);
    expect(words(w)).toEqual(["FIRST", "SECOND"]);
  });
});

describe("an Inbox that ended while codex queue ran", () => {
  const words = (w: World) => queues(w.fake).map((call) => /FIRST|SECOND/.exec(call.args.join(" "))![0]);
  const rows = async (s: InboxServer, threadId: string) => {
    const { sections } = (await (await fetch(`${base(s)}/api/inbox/threads`)).json()) as { sections: { threads: { thread_id: string; delivery: { state: string; reason: string } | null }[] }[] };
    return sections.flatMap((section) => section.threads).find((t) => t.thread_id === threadId)!.delivery;
  };
  /** Not delivered as the window is given it, with later messages under it: on the message, and on the thread's row. */
  const shownLost = async (s: InboxServer, threadId: string, id: string) => {
    expect((await thread(s, threadId)).messages.filter((m) => m.stuck).map((m) => [m.id, m.stuck])).toEqual([[id, [THREAD]]]);
    expect(await rows(s, threadId)).toMatchObject({ state: "undelivered", reason: "stuck", message_id: id, lost: [`${id} ${THREAD}`] });
  };
  const deliveries = async (s: InboxServer, threadId: string) => (await thread(s, threadId)).messages.slice(1).map((m) => !!m.delivery);
  /** FIRST's call was cut short: its claim is on disk, with no word of how it went. */
  async function cutShort(options: { cutWaitMs?: number; before?: (w: World, asked: string) => void; list?: (wake: string) => string; rollout?: (wake: string) => object[] } = {}) {
    const w = await world({ cutWaitMs: options.cutWaitMs, env: (root) => ({ FAKE_CODEX_QUEUE_DELAY_FILE: join(root, "slow"), FAKE_CODEX_QUEUE_LIST_FILE: join(root, "list") }) });
    const sent = await codexSends(w.client, w.project, "Ship?");
    writeFileSync(join(w.fake.root, "slow"), "30000");
    await reply(w.server, sent.message_id, { idempotency_key: "a", words: "FIRST" });
    await settle(() => queues(w.fake).length === 1);
    const first = (await thread(w.server, sent.thread_id)).messages[1]!.id;
    options.before?.(w, sent.message_id);
    w.server.stop();
    await settle(() => w.fake.live().length === 0);
    const call = queues(w.fake)[0]!;
    const wake = argOf(call.args, "message")!;
    writeFileSync(join(w.fake.root, "slow"), "0");
    if (options.list) writeFileSync(join(w.fake.root, "list"), options.list(wake));
    const record = (...lines: object[]) => {
      for (const line of lines) appendFileSync(codexRollout(w.fake.env.CODEX_HOME!), `${JSON.stringify({ timestamp: new Date().toISOString(), ...line })}\n`);
    };
    record(...(options.rollout?.(wake) ?? []));
    return { w, sent, first, wake, call, record };
  }
  const begun = { type: "event_msg", payload: { type: "task_started", turn_id: "t1" } };
  const asked = { type: "event_msg", payload: { type: "user_message", message: "Ship it when I say so." } };
  const ended = { type: "event_msg", payload: { type: "task_complete", turn_id: "t1" } };
  const queuedAs = (wake: string) => JSON.stringify([{ id: "q-7", input: [{ type: "text", text: wake }], clientUserMessageId: "c" }]);

  test("Codex has it neither in its queue nor on record: sent once, before a later reply", async () => {
    const { w, sent } = await cutShort({
      // As a closed thread's record is: all of it older than the claim.
      rollout: (wake) => [begun, asked, ended, { type: "response_item", payload: { type: "function_call_output", call_id: "c", output: wake } }].map((line) => ({ timestamp: new Date(Date.now() - 3_600_000).toISOString(), ...line })),
    });
    const server = await w.start();
    await reply(server, sent.message_id, { idempotency_key: "b", words: "SECOND" });
    await settle(() => queues(w.fake).length === 3);
    await Bun.sleep(300);
    expect(words(w)).toEqual(["FIRST", "FIRST", "SECOND"]);
    server.codexWake.noteToolCall(THREAD, Date.now() + 1_000);
    expect(await deliveries(server, sent.thread_id)).toEqual([true, true]);
  }, 20_000);

  for (const how of ["delivered", "queued"] as const) {
    test(`a later reply ${how} before it: not sent after that one, and shown as not delivered`, async () => {
      const { w, sent, first } = await cutShort({
        before: (w, asked) => {
          const { id } = w.server.store.sendReply(asked, { idempotency_key: "b", words: "SECOND" }).reply;
          if (how === "delivered") return void w.server.store.recordDelivery(id, { host: "codex", session: THREAD });
          const claim = join(w.dataDir, "inbox", "codex-queue", `${id}.${THREAD}`);
          mkdirSync(claim);
          writeFileSync(join(claim, "queued.json"), JSON.stringify({ at: Date.now() }));
        },
      });
      const server = await w.start();
      await settle(() => server.codexWake.lost(THREAD, first) || queues(w.fake).length > 1);
      await Bun.sleep(300);
      expect(server.codexWake.lost(THREAD, first)).toBe(true);
      expect(words(w)).toEqual(["FIRST"]);
      await shownLost(server, sent.thread_id, first);
    }, 20_000);
  }

  test("a later reply delivered in another thread says nothing about it: sent", async () => {
    const { w, first } = await cutShort({
      before: (w) => {
        const project = w.server.store.ensureProject({ name: "ledger", root: w.project });
        const other = w.server.store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "codex", session: THREAD, name: "Codex" }, subject: "Other", body: "Other?", wakes: true } as never).message;
        w.server.store.recordDelivery(w.server.store.sendReply(other.id, { idempotency_key: "o", words: "OTHER" }).reply.id, { host: "codex", session: THREAD });
      },
    });
    const server = await w.start();
    await settle(() => queues(w.fake).length === 2 || server.codexWake.lost(THREAD, first));
    expect(words(w)).toEqual(["FIRST", "FIRST"]);
  }, 20_000);

  for (const times of [1, Infinity]) {
    test(`looking for a later reply fails ${times === 1 ? "once: sent by the next look" : "every time: not delivered once its time is over"}, and the session's next reply goes`, async () => {
      const { w, sent, first } = await cutShort({ cutWaitMs: 800 });
      const server = await w.start();
      let looks = 0;
      const laterFor = server.store.laterFor.bind(server.store);
      server.store.laterFor = (...args) => {
        if (++looks <= times) throw new Error("no such thread");
        return laterFor(...args);
      };
      await reply(server, sent.message_id, { idempotency_key: "b", words: "SECOND" });
      await settle(() => queues(w.fake).some((call) => call.args.join(" ").includes("SECOND")));
      expect(looks).toBeGreaterThan(1);
      expect(words(w)).toEqual(times === 1 ? ["FIRST", "FIRST", "SECOND"] : ["FIRST", "SECOND"]);
      if (times === 1) return;
      await Bun.sleep(300);
      expect(server.codexWake.lost(THREAD, first)).toBe(true);
      server.codexWake.noteToolCall(THREAD, Date.now() + 1_000);
      expect(await deliveries(server, sent.thread_id)).toEqual([false, true]);
      await shownLost(server, sent.thread_id, first);
    }, 20_000);
  }

  for (const [what, lines] of [
    ["its words are on record", (wake: string) => [begun, { type: "event_msg", payload: { type: "user_message", message: wake } }, ...Array.from({ length: 500 }, () => ({ type: "event_msg", payload: { type: "agent_message", message: "x".repeat(10_000) } })), ended]],
    ["its turn is open", () => [begun]],
  ] as const) {
    test(`the clock was set back an hour after the claim, and ${what}: not sent again`, async () => {
      const { w, sent, first } = await cutShort({ cutWaitMs: 1_000, rollout: lines });
      const ahead = new Date(Date.now() + 3_600_000);
      utimesSync(join(w.dataDir, "inbox", "codex-queue", `${first}.${THREAD}`), ahead, ahead);
      const server = await w.start();
      await settle(() => !server.codexWake.uncertain(THREAD, first) || server.codexWake.lost(THREAD, first));
      await Bun.sleep(300);
      expect(words(w)).toEqual(["FIRST"]);
      expect(await deliveries(server, sent.thread_id)).toEqual([what !== "its turn is open"]);
      expect(server.codexWake.lost(THREAD, first)).toBe(what === "its turn is open");
    }, 20_000);
  }

  test("Codex holds it in its queue: not sent again, and delivered by its turn", async () => {
    const { w, sent, first } = await cutShort({ list: queuedAs });
    const server = await w.start();
    await settle(() => !server.codexWake.uncertain(THREAD, first));
    await Bun.sleep(300);
    expect(words(w)).toEqual(["FIRST"]);
    expect(await deliveries(server, sent.thread_id)).toEqual([false]);
    server.codexWake.noteToolCall(THREAD, Date.now() + 1_000);
    expect(await deliveries(server, sent.thread_id)).toEqual([true]);
  }, 20_000);

  for (const [kind, line] of [
    ["message", (wake: string) => ({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: wake }] } })],
    ["turn item", (wake: string) => ({ type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: wake }] } } })],
  ] as const) {
    test(`the thread's record has it as a turn's words (${kind}): delivered, not sent again`, async () => {
      const { w, sent } = await cutShort({ rollout: (wake) => [begun, line(wake)] });
      const server = await w.start();
      for (let i = 0; i < 100 && !(await deliveries(server, sent.thread_id))[0]; i++) await Bun.sleep(50);
      expect(await deliveries(server, sent.thread_id)).toEqual([true]);
      expect(words(w)).toEqual(["FIRST"]);
    }, 20_000);
  }

  test("Codex cannot say: never sent again, across a restart too, and shown as not delivered", async () => {
    const { w, sent, first } = await cutShort({ cutWaitMs: 300, list: () => "fail" });
    for (const again of [false, true]) {
      const server = await w.start();
      if (again) writeFileSync(join(w.fake.root, "list"), "[]");
      await settle(() => server.codexWake.lost(THREAD, first));
      await Bun.sleep(300);
      expect(await rows(server, sent.thread_id)).toMatchObject({ state: "undelivered", reason: "stuck" });
      const live = (await (await fetch(`${base(server)}/api/inbox/threads/${sent.thread_id}/sessions?asker=${THREAD}`)).json()) as { asker: { stuck?: string[] } };
      expect(live.asker.stuck).toEqual([first]);
      expect(words(w)).toEqual(["FIRST"]);
      server.stop();
    }
  }, 20_000);

  test("a call that outlived the Inbox, or a turn whose words are not on record yet, is waited for", async () => {
    const { w, sent, call, wake, record } = await cutShort();
    // The killed Inbox's own call goes on, and queues the reply only when it ends.
    const orphan = Bun.spawn(["/bin/sh", "-c", "sleep 1.5; exit 0", "codex", ...call.args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const server = await w.start();
    await Bun.sleep(1_000);
    expect(words(w)).toEqual(["FIRST"]);
    record(begun);
    await orphan.exited;
    await Bun.sleep(700);
    expect(words(w)).toEqual(["FIRST"]);
    record({ type: "event_msg", payload: { type: "user_message", message: wake } });
    for (let i = 0; i < 100 && !(await deliveries(server, sent.thread_id))[0]; i++) await Bun.sleep(50);
    expect(await deliveries(server, sent.thread_id)).toEqual([true]);
    expect(words(w)).toEqual(["FIRST"]);
  }, 20_000);
});

test("a late first message of a tagged thread keeps the tool's Codex name, its late line above the words", () => {
  const late = "This was written 43 hours ago.";
  const command = { type: "reply", id: "msg_1", subject: "Start", thread_id: "msg_0", body: "Use plannotator_inbox read_thread first.\n\nGo.", moved: true, notice: "From the coordinator.", lead: "Use plannotator_inbox read_thread first.", late } as unknown as Parameters<typeof codexWakeText>[0];
  const text = codexWakeText(command);
  expect(text.split("\n")[1]).toBe(late);
  expect(text).toContain("Use read_thread first.");
});
