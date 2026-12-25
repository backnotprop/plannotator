/**
 * Ask AI in a thread whose agent's conversation went on under a new session id (Claude Code's /clear, a fork, a
 * resume: inbox-continuations.ts). The thread's owner is the old id, which no longer polls; the session continuing it
 * polls saying it can answer. The question goes to that session, and its answer comes back to the thread. Never to a
 * continuing session that did not say `ask`, nor to one of another agent; then the thread's read says why (`ask_reason`).
 * Who answers can change mid-question (the owner's own session is back, or the continuing one went away): the running
 * question finishes or ends where it started, and the next one goes to whoever answers now.
 *
 * The live sessions and the ask routes over a real store in a temp folder, called directly: no server, no Inbox process.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionBridge } from "@plannotator/ai/session-bridge";
import { runPullSessionBridgeClient } from "@plannotator/ai/session-bridge-pull-client";
import type { InboxAskTurn } from "@plannotator/shared/inbox/ask";
import { INBOX_ASK_POLL_FIELD, INBOX_CONTINUES_POLL_FIELD, INBOX_SESSION_LIVE_MS, inboxAskBridgeBase } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxAsk, OWN_READ_KEPT } from "./inbox-ask";
import type { InboxAskTimes } from "./inbox-ask-live";
import { createInboxLiveSessions } from "./inbox-sessions";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const BASE = "http://127.0.0.1:1";
const TOKEN = "test-token";

function world(host = "claude-code", times: InboxAskTimes = { connectWaitMs: 2_000 }, far: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-ask-continued-"));
  const store = InboxStore.open(dir);
  let now = Date.now();
  // `far`: sessions a linked computer lists as live (inbox-far-tags.ts), as the Inbox wires them.
  const live = createInboxLiveSessions({
    store,
    serverSession: "s",
    resolveRoot: async (path) => path,
    now: () => now,
    farLive: (session) => far.includes(session),
    farConnection: (session) => (far.includes(session) ? { busy: false, send_now: true } : null),
  });
  const told: string[] = [];
  const ask = createInboxAsk({
    store,
    serverSession: "s",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: (threadId) => void told.push(threadId),
    token: TOKEN,
    askerOf: (session, host) => live.askerOf(session, host),
    // As the Inbox wires it (inbox.ts).
    ended: (session) => store.hasWakingMessage(session) && !live.askerLive(session),
    connected: (session) => live.connectionOf(session) !== null,
    times,
  });
  cleanups.push(() => {
    ask.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const project = store.ensureProject({ name: "harbor", root: "/work/harbor" });
  const thread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host, session: "ses-old", name: "Claude Code" }, body: "Which runner should the nightly use?", subject: "Runner", wakes: true }).message;
  /** One poll, as a connection sends it: the session is live for the live window after it. */
  const poll = async (session: string, host: string, body: Record<string, unknown>) => (await live.pollStarted(session, host, body))();
  const window = (path: string, body?: Record<string, unknown>) =>
    new Request(`${BASE}${path}`, { method: body ? "POST" : "GET", headers: { "sec-fetch-site": "same-origin", "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const route = (req: Request) => ask.route(req, new URL(req.url), "local");
  const read = async () => (await (await route(window(`/api/inbox/threads/${thread.thread_id}/ask`)))!.json()) as { can_ask: boolean; ask_reason?: string; ask_possible?: boolean };
  const canAsk = async () => (await read()).can_ask;
  const turns = async () => ((await (await route(window(`/api/inbox/threads/${thread.thread_id}/ask`)))!.json()) as { running: string | null; conversation: { turns: InboxAskTurn[] } });
  /**
   * The window asks; `session`'s client connects once its poll is told a question waits (as a host's does), and the
   * window runs the query. `answered` settles when the answer's stream ends; `stop` ends the client.
   */
  const question = async (turnId: string, text: string, session: string, bridge: SessionBridge) => {
    const posted = route(window(`/api/inbox/threads/${thread.thread_id}/ask`, { turn_id: turnId, question: text }));
    await until(() => ask.waits(session));
    const stop = connect(ask, session, bridge);
    const claim = (await (await posted)!.json()) as { provider_id: string | null };
    const made = (await (await ask.aiRoute(window("/api/ai/session", { providerId: claim.provider_id }), "/api/ai/session", "local"))!.json()) as { sessionId: string };
    const query = await ask.aiRoute(window("/api/ai/query", { sessionId: made.sessionId, prompt: text }), "/api/ai/query", "local");
    return { answered: query!.text(), stop };
  };
  const another = () => store.sendMessage({ project_id: project.id, author: { kind: "agent", host, session: "ses-other", name: "Claude Code" }, body: "And this one?", subject: "Other", wakes: true }).message.thread_id;
  return { told, another, ask, poll, window, route, read, canAsk, turns, question, threadId: thread.thread_id, pass: (ms: number) => void (now += ms) };
}

const CONTINUES = { [INBOX_CONTINUES_POLL_FIELD]: ["ses-old"] };

/** A session's Ask client, connected at its own id's path; the returned function stops it (its process went away). */
function connect(ask: ReturnType<typeof createInboxAsk>, session: string, bridge: SessionBridge): () => Promise<void> {
  const stop = new AbortController();
  const client = runPullSessionBridgeClient({
    baseUrl: `${BASE}${inboxAskBridgeBase(session)}`,
    token: TOKEN,
    bridge,
    signal: stop.signal,
    pollWaitMs: 100,
    fetch: (async (input: Request | string | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      return ask.hostRoute(req, new URL(req.url));
    }) as typeof fetch,
  });
  cleanups.push(() => stop.abort());
  return async () => {
    stop.abort();
    await client.catch(() => {});
  };
}

/** An agent that starts its answer and finishes it when told. */
function slowAnswer() {
  const heard: string[] = [];
  let answering = false;
  let finish = (_answer: string) => {};
  const bridge: SessionBridge = {
    host: "claude-code",
    modes: { turn: true, transient: false },
    status: () => (answering ? "busy" : "ready"),
    ask(request, sink) {
      heard.push(request.text);
      answering = true;
      sink.delta("Cheaper");
      finish = (answer) => {
        answering = false;
        sink.done(answer);
      };
    },
  };
  return { bridge, heard, finish: (answer: string) => finish(answer) };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 300 && !check(); i++) await Bun.sleep(10);
};

test("a question in a thread whose session went on under a new id reaches that session, and its answer comes back to the thread", async () => {
  const { ask, poll, window, route, canAsk, threadId } = world();
  await poll("ses-new", "claude-code", { ...CONTINUES, [INBOX_ASK_POLL_FIELD]: true });
  expect(await canAsk()).toBe(true);

  const asked = route(window(`/api/inbox/threads/${threadId}/ask`, { turn_id: "turn-continued-1", question: "Why ARM?" }));
  // The continuing session's poll is told a question waits; the old id's is not.
  for (let i = 0; i < 100 && !ask.waits("ses-new"); i++) await Bun.sleep(10);
  expect(ask.waits("ses-new")).toBe(true);
  expect(ask.waits("ses-old")).toBe(false);

  // The continuing session's client connects at its own id's path, and answers.
  const heard: string[] = [];
  const bridge: SessionBridge = {
    host: "claude-code",
    modes: { turn: true, transient: false },
    status: () => "ready",
    ask(request, sink) {
      heard.push(request.text);
      sink.delta("Cheaper minutes.");
      sink.done("Cheaper minutes.");
    },
  };
  const stopClient = connect(ask, "ses-new", bridge);

  const claim = (await (await asked)!.json()) as { provider_id: string | null };
  expect(claim.provider_id).not.toBeNull();
  const made = (await (await ask.aiRoute(window("/api/ai/session", { providerId: claim.provider_id }), "/api/ai/session", "local"))!.json()) as { sessionId: string };
  const query = await ask.aiRoute(window("/api/ai/query", { sessionId: made.sessionId, prompt: "Why ARM?" }), "/api/ai/query", "local");
  await query!.text();
  expect(heard.length).toBe(1);

  const read = (await (await route(window(`/api/inbox/threads/${threadId}/ask`)))!.json()) as { conversation: { turns: { id: string; answer?: string }[] } };
  expect(read.conversation.turns).toEqual([expect.objectContaining({ id: "turn-continued-1", answer: "Cheaper minutes." })]);
  await stopClient();
});

test("no continuing session, one that did not say it can answer, or one of another agent: the thread cannot be asked, and the read says why", async () => {
  // No connection at all: not connected, and once the session is known gone, ended.
  const alone = world();
  expect(await alone.read()).toMatchObject({ can_ask: false, ask_reason: "not_connected" });
  alone.pass(60 * 60_000);
  expect(await alone.read()).toMatchObject({ can_ask: false, ask_reason: "session_ended" });

  // Connected, but it can't take a question: never "not connected".
  const silent = world();
  await silent.poll("ses-new", "claude-code", CONTINUES);
  expect(await silent.read()).toMatchObject({ can_ask: false, ask_reason: "agent_cannot_answer" });

  const olderMod = world();
  await olderMod.poll("ses-old", "claude-code", {});
  // Its kind can answer (`ask_possible`): Side's Debug can find out why this one doesn't.
  expect(await olderMod.read()).toMatchObject({ can_ask: false, ask_reason: "agent_cannot_answer", ask_possible: true });

  const linked = world("claude-code", undefined, ["ses-old"]);
  linked.pass(60 * 60_000);
  expect(await linked.read()).toMatchObject({ can_ask: false, ask_reason: "agent_cannot_answer", ask_possible: true });

  const other = world();
  await other.poll("ses-new", "opencode", { ...CONTINUES, [INBOX_ASK_POLL_FIELD]: true });
  expect(await other.read()).toMatchObject({ can_ask: false, ask_reason: "agent_cannot_answer" });

  // OpenCode 2's plugin answers live: an older one that never says `ask` can't, and Side's Debug can find out why.
  const olderOpenCode = world("opencode");
  await olderOpenCode.poll("ses-old", "opencode", {});
  expect(await olderOpenCode.read()).toMatchObject({ can_ask: false, ask_reason: "agent_cannot_answer", ask_possible: true });
  const openCode = world("opencode");
  await openCode.poll("ses-old", "opencode", { [INBOX_ASK_POLL_FIELD]: true });
  expect(await openCode.read()).not.toHaveProperty("ask_reason");

  // An agent that never answers live: whatever its connection says.
  const codex = world("codex");
  await codex.poll("ses-old", "codex", { [INBOX_ASK_POLL_FIELD]: true });
  expect(await codex.read()).toMatchObject({ can_ask: false, ask_reason: "agent_cannot_answer", ask_possible: false });
  // Pi's extension (Oh My Pi's too, as `pi`) can say `ask`: not connected yet, but its kind can answer.
  const pi = world("pi");
  expect(await pi.read()).toMatchObject({ can_ask: false, ask_reason: "not_connected", ask_possible: true });
  // An older Pi extension that never says it: connected, can't be asked, and Debug can find out why.
  await pi.poll("ses-old", "pi", {});
  expect(await pi.read()).toMatchObject({ can_ask: false, ask_reason: "agent_cannot_answer", ask_possible: true });
  const piAsks = world("pi");
  await piAsks.poll("ses-old", "pi", { [INBOX_ASK_POLL_FIELD]: true });
  expect(await piAsks.read()).toMatchObject({ can_ask: true });

  const asks = world();
  await asks.poll("ses-new", "claude-code", { ...CONTINUES, [INBOX_ASK_POLL_FIELD]: true });
  expect(await asks.read()).not.toHaveProperty("ask_reason");
});

test("the owner's own session comes back while the continuing one answers: that answer still lands in the thread, a second question is busy meanwhile, and the next goes to the owner", async () => {
  const { ask, poll, route, window, turns, question, threadId } = world("claude-code", { connectWaitMs: 300 });
  await poll("ses-new", "claude-code", { ...CONTINUES, [INBOX_ASK_POLL_FIELD]: true });
  const heir = slowAnswer();
  const first = await question("turn-back-1", "Why ARM?", "ses-new", heir.bridge);
  await until(() => heir.heard.length > 0);
  expect(heir.heard.length).toBe(1);

  await poll("ses-old", "claude-code", { [INBOX_ASK_POLL_FIELD]: true });
  await expect(route(window(`/api/inbox/threads/${threadId}/ask`, { turn_id: "turn-back-2", question: "And x86?" }))).rejects.toMatchObject({ code: "ask_busy" });

  heir.finish("Cheaper minutes.");
  await first.answered;
  expect(await turns()).toMatchObject({ running: null, conversation: { turns: [{ id: "turn-back-1", answer: "Cheaper minutes." }] } });

  const next = route(window(`/api/inbox/threads/${threadId}/ask`, { turn_id: "turn-back-3", question: "And x86?" }));
  await until(() => ask.waits("ses-old"));
  expect(ask.waits("ses-old")).toBe(true);
  expect(ask.waits("ses-new")).toBe(false);
  await next;
});

test("the continuing session goes away mid-answer and another goes on: the question ends as gone with its words, the slot frees, and the next question goes to the new one", async () => {
  const { ask, poll, route, window, turns, question, threadId, pass } = world("claude-code", { connectWaitMs: 300, goneAfterMs: 200 });
  await poll("ses-new", "claude-code", { ...CONTINUES, [INBOX_ASK_POLL_FIELD]: true });
  const heir = slowAnswer();
  const first = await question("turn-gone-1", "Why ARM?", "ses-new", heir.bridge);
  await until(() => heir.heard.length > 0);
  expect(heir.heard.length).toBe(1);

  await first.stop();
  pass(INBOX_SESSION_LIVE_MS + 1);
  await poll("ses-newer", "claude-code", { ...CONTINUES, [INBOX_ASK_POLL_FIELD]: true });
  await first.answered;
  expect(await turns()).toMatchObject({ running: null, conversation: { turns: [{ id: "turn-gone-1", answer: "Cheaper", failure: "gone" }] } });

  const next = route(window(`/api/inbox/threads/${threadId}/ask`, { turn_id: "turn-gone-2", question: "And x86?" }));
  await until(() => ask.waits("ses-newer"));
  expect(ask.waits("ses-newer")).toBe(true);
  expect(ask.waits("ses-new")).toBe(false);
  await next;
});

// The window reads a chat again only when it is told: an open thread the server forgot would keep a wrong Ask icon.
test("a thread left open is told when its agent can be asked, however many threads were read after it; one that did not move is not told", async () => {
  const w = world();
  expect(await w.canAsk()).toBe(false);
  for (let i = 0; i < OWN_READ_KEPT; i++) await w.route(w.window(`/api/inbox/threads/${w.another()}/ask`));
  // Told as it leaves the last ones read: the window that has it open reads it again.
  expect(w.told).toEqual([w.threadId]);
  await w.read();
  for (let i = 0; i < OWN_READ_KEPT + 5; i++) await w.route(w.window(`/api/inbox/threads/${w.another()}/ask`));
  expect(w.told.filter((id) => id === w.threadId)).toHaveLength(1);
  w.told.length = 0;
  w.ask.recheck();
  expect(w.told).toEqual([]);
  await w.poll("ses-old", "claude-code", { [INBOX_ASK_POLL_FIELD]: true });
  w.ask.recheck();
  expect(w.told).toEqual([w.threadId]);
});

test("the agent drops, a window reads that, and it is back before the next look: the thread is told", async () => {
  const w = world();
  await w.poll("ses-old", "claude-code", { [INBOX_ASK_POLL_FIELD]: true });
  expect(await w.canAsk()).toBe(true);
  w.pass(INBOX_SESSION_LIVE_MS + 1);
  expect(await w.canAsk()).toBe(false);
  await w.poll("ses-old", "claude-code", { [INBOX_ASK_POLL_FIELD]: true });
  w.told.length = 0;
  w.ask.recheck();
  expect(w.told).toEqual([w.threadId]);
  await w.read();
  w.ask.recheck();
  expect(w.told).toEqual([w.threadId]);
});
