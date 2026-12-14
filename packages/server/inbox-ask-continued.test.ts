/**
 * Ask AI in a thread whose agent's conversation went on under a new session id (Claude Code's /clear, a fork, a
 * resume: inbox-continuations.ts). The thread's owner is the old id, which no longer polls; the session continuing it
 * polls saying it can answer. The question goes to that session, and its answer comes back to the thread. Never to a
 * continuing session that did not say `ask`, nor to one of another agent; then the thread's read says why (`ask_reason`).
 *
 * The live sessions and the ask routes over a real store in a temp folder, called directly: no server, no Inbox process.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionBridge } from "@plannotator/ai/session-bridge";
import { runPullSessionBridgeClient } from "@plannotator/ai/session-bridge-pull-client";
import { INBOX_ASK_POLL_FIELD, INBOX_CONTINUES_POLL_FIELD, inboxAskBridgeBase } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxAsk } from "./inbox-ask";
import { createInboxLiveSessions } from "./inbox-sessions";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const BASE = "http://127.0.0.1:1";
const TOKEN = "test-token";

function world(host = "claude-code") {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-ask-continued-"));
  const store = InboxStore.open(dir);
  let now = Date.now();
  const live = createInboxLiveSessions({ store, serverSession: "s", resolveRoot: async (path) => path, now: () => now });
  const ask = createInboxAsk({
    store,
    serverSession: "s",
    readBody: async (req) => (await req.json()) as Record<string, unknown>,
    json: (body, status = 200) => Response.json(body, { status }),
    onChange: () => {},
    token: TOKEN,
    askerOf: (session, host) => live.askerOf(session, host),
    // As the Inbox wires it (inbox.ts).
    ended: (session) => store.hasWakingMessage(session) && !live.askerLive(session),
    times: { connectWaitMs: 2_000 },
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
  const read = async () => (await (await route(window(`/api/inbox/threads/${thread.thread_id}/ask`)))!.json()) as { can_ask: boolean; ask_reason?: string };
  const canAsk = async () => (await read()).can_ask;
  return { ask, poll, window, route, read, canAsk, threadId: thread.thread_id, pass: (ms: number) => void (now += ms) };
}

const CONTINUES = { [INBOX_CONTINUES_POLL_FIELD]: ["ses-old"] };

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
  const stopClient = new AbortController();
  const client = runPullSessionBridgeClient({
    baseUrl: `${BASE}${inboxAskBridgeBase("ses-new")}`,
    token: TOKEN,
    bridge,
    signal: stopClient.signal,
    pollWaitMs: 100,
    fetch: (async (input: Request | string | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      return ask.hostRoute(req, new URL(req.url));
    }) as typeof fetch,
  });
  cleanups.push(() => stopClient.abort());

  const claim = (await (await asked)!.json()) as { provider_id: string | null };
  expect(claim.provider_id).not.toBeNull();
  const made = (await (await ask.aiRoute(window("/api/ai/session", { providerId: claim.provider_id }), "/api/ai/session", "local"))!.json()) as { sessionId: string };
  const query = await ask.aiRoute(window("/api/ai/query", { sessionId: made.sessionId, prompt: "Why ARM?" }), "/api/ai/query", "local");
  await query!.text();
  expect(heard.length).toBe(1);

  const read = (await (await route(window(`/api/inbox/threads/${threadId}/ask`)))!.json()) as { conversation: { turns: { id: string; answer?: string }[] } };
  expect(read.conversation.turns).toEqual([expect.objectContaining({ id: "turn-continued-1", answer: "Cheaper minutes." })]);
  stopClient.abort();
  await client.catch(() => {});
});

test("no continuing session, one that did not say it can answer, or one of another agent: the thread cannot be asked, and the read says why", async () => {
  const alone = world();
  alone.pass(60 * 60_000);
  expect(await alone.read()).toMatchObject({ can_ask: false, ask_reason: "session_ended" });

  const silent = world();
  await silent.poll("ses-new", "claude-code", CONTINUES);
  expect(await silent.read()).toMatchObject({ can_ask: false, ask_reason: "not_connected" });

  const other = world();
  await other.poll("ses-new", "opencode", { ...CONTINUES, [INBOX_ASK_POLL_FIELD]: true });
  expect(await other.read()).toMatchObject({ can_ask: false, ask_reason: "not_connected" });

  // An agent that never answers live: whatever its connection says.
  const codex = world("codex");
  await codex.poll("ses-old", "codex", { [INBOX_ASK_POLL_FIELD]: true });
  expect(await codex.read()).toMatchObject({ can_ask: false, ask_reason: "agent_cannot_answer" });

  const asks = world();
  await asks.poll("ses-new", "claude-code", { ...CONTINUES, [INBOX_ASK_POLL_FIELD]: true });
  expect(await asks.read()).not.toHaveProperty("ask_reason");
});
