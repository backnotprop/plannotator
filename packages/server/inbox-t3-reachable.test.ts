import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_CODEX_HOST, INBOX_T3_HOST, type InboxComposeProject } from "@plannotator/core/inbox-types";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { T3Credentials } from "@plannotator/t3-code/auth";
import { recipientState, type TaggableModel } from "../inbox/replyRecipients";
import { startFakeT3, t3ScopeOf, type FakeT3 } from "../../tests/helpers/fake-t3";
import { startInboxServer, type InboxServer } from "./inbox";
import { INBOX_BRIDGE_POLL_PATH, INBOX_OFF_POLL_FIELD, INBOX_SESSION_LIVE_MS } from "@plannotator/shared/inbox/connection";
import { INBOX_WAKE_ONLY_LIVE_MS } from "./inbox-sessions";
import { t3Reachable } from "./inbox-t3-reachable";
import { createInboxT3Wake } from "./inbox-t3-wake";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
realProcessTimeout();

const T3_THREAD = "thread:project:11111111-2222-4333-8444-555555555555:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CODEX_SESSION = "019a0000-0000-7000-8000-000000000001";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const fakeT3s: FakeT3[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const t3 of fakeT3s.splice(0)) t3.stop();
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows file handles from closed SQLite stores can briefly linger.
    }
  }
});

async function until<T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>, ms = 5_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await Bun.sleep(25);
  }
}

function makeTempProject(prefix: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(root);
  const project = join(root, "repo");
  const dataDir = join(root, "data");
  mkdirSync(project, { recursive: true });
  return { root, project, dataDir };
}

function createT3LaunchThread(store: InboxStore, projectId: string, t3Thread: string) {
  const { message } = store.startPersonThread({
    project_id: projectId,
    body: "Check why the build is failing.",
    to: { host: INBOX_T3_HOST, session: "launch:l1" },
    idempotency_key: `launch-${t3Thread}`,
    launch: {
      id: "l1",
      agent: INBOX_CODEX_HOST,
      state: "running",
      t3: { provider: "codex", model: "gpt-5.5" },
      session_ref: "launch:l1",
    },
  });
  return store.settleLaunch(message.id, {
    to: { host: INBOX_T3_HOST, session: t3Thread },
    session_ref: t3Thread,
    t3: { provider: "codex", model: "gpt-5.5" },
  });
}

describe("t3Reachable unit behavior", () => {
  test("ignores a T3 launch before an agent writes, then tracks and holds it once Codex writes", () => {
    const { project, dataDir } = makeTempProject("plannotator-t3-reach-unit-");
    const store = InboxStore.open(join(dataDir, "inbox"));
    const proj = store.ensureProject({ name: "repo", root: project });
    let clock = Date.now();
    let status: "alive" | "dead" | null = "alive";
    const eligible: { session: string; root: string }[] = [];

    const reach = t3Reachable(
      store,
      { status: () => status },
      () => clock,
      { onEligible: (session, root) => eligible.push({ session, root }) },
    );

    const settled = createT3LaunchThread(store, proj.id, T3_THREAD);
    expect(reach.sessions().size).toBe(0);
    expect(reach.holds(T3_THREAD)).toBe(false);
    expect(eligible).toEqual([]);

    store.sendMessage({
      project_id: proj.id,
      reply_to: settled.id,
      author: { kind: "agent", host: INBOX_CODEX_HOST, session: CODEX_SESSION, name: "Codex" },
      body: "Found the root cause.",
      idempotency_key: "c1",
    });

    expect(eligible).toEqual([{ session: T3_THREAD, root: project }]);
    expect(reach.sessions().get(T3_THREAD)?.root).toBe(project);
    expect(reach.holds(T3_THREAD)).toBe(true);

    // Dead or unknown (null / revoked grant) status, or stale (>7d), stops holding immediately.
    status = "dead";
    expect(reach.holds(T3_THREAD)).toBe(false);
    status = null;
    expect(reach.holds(T3_THREAD)).toBe(false);
    status = "alive";
    expect(reach.holds(T3_THREAD)).toBe(true);

    clock += 8 * 24 * 60 * 60 * 1000;
    expect(reach.sessions().size).toBe(0);
    expect(reach.holds(T3_THREAD)).toBe(false);

    reach.stop();
  });

  test("real InboxT3Wake reports alive status after wakes() via local T3 even without a remote grant", async () => {
    const { project, dataDir } = makeTempProject("plannotator-t3-reach-local-wake-");
    const store = InboxStore.open(join(dataDir, "inbox"));
    const proj = store.ensureProject({ name: "repo", root: project });
    const wake = createInboxT3Wake({
      store,
      dataDir,
      commandOf: () => {
        throw new Error("unused");
      },
      local: {
        installed: () => true,
        running: () => true,
        settled: () => true,
        onceRunning: () => {},
        onceStopped: () => {},
        has: async (id) => id === T3_THREAD,
        send: async () => ({ notRunning: "unused" }),
        read: async () => "unknown",
        look: async () => "unknown",
        threadOfCodexThread: async () => null,
        stop: () => {},
      },
      log: () => {},
    });
    const reach = t3Reachable(store, wake);
    try {
      const settled = createT3LaunchThread(store, proj.id, T3_THREAD);
      store.sendMessage({
        project_id: proj.id,
        reply_to: settled.id,
        author: { kind: "agent", host: INBOX_CODEX_HOST, session: CODEX_SESSION, name: "Codex" },
        body: "Codex replied in T3.",
        idempotency_key: "c-local",
      });
      expect(await wake.wakes(INBOX_T3_HOST, T3_THREAD)).toBe(true);
      expect(wake.status(T3_THREAD)).toBe("alive");
      expect(reach.holds(T3_THREAD)).toBe(true);
    } finally {
      reach.stop();
      wake.stop();
    }
  });

  test("keeps an eligible T3 thread live when person replies keep it active past 7 days, and drops it on thread deletion", () => {
    const { project, dataDir } = makeTempProject("plannotator-t3-reach-person-move-");
    let clock = Date.now();
    const store = InboxStore.open(join(dataDir, "inbox"), { now: () => new Date(clock) });
    const proj = store.ensureProject({ name: "repo", root: project });
    const reach = t3Reachable(store, { status: () => "alive" }, () => clock);

    const settled = createT3LaunchThread(store, proj.id, T3_THREAD);
    const codexReply = store.sendMessage({
      project_id: proj.id,
      reply_to: settled.id,
      author: { kind: "agent", host: INBOX_CODEX_HOST, session: CODEX_SESSION, name: "Codex" },
      body: "Initial analysis before switch to Claude.",
      idempotency_key: "c-day0",
    });
    expect(reach.holds(T3_THREAD)).toBe(true);

    // Day 6: only a person reply arrives (Claude in T3 does not call Inbox MCP).
    clock += 6 * 24 * 60 * 60 * 1000;
    store.sendReply(codexReply.message.id, {
      words: "Continue in Claude.",
      questions: [],
      idempotency_key: "p-day6",
    });

    // Day 8 from Codex's write (day 2 from the person's reply): still live!
    clock += 2 * 24 * 60 * 60 * 1000;
    expect(reach.sessions().has(T3_THREAD)).toBe(true);
    expect(reach.holds(T3_THREAD)).toBe(true);

    // Deleting the thread updates reloadCount() and invalidates the cache immediately.
    store.deleteThread(settled.thread_id);
    expect(reach.sessions().has(T3_THREAD)).toBe(false);
    expect(reach.holds(T3_THREAD)).toBe(false);

    reach.stop();
  });

  test("excludes deleted launches and fallback launches", () => {
    const { project, dataDir } = makeTempProject("plannotator-t3-reach-del-");
    const store = InboxStore.open(join(dataDir, "inbox"));
    const proj = store.ensureProject({ name: "repo", root: project });
    const reach = t3Reachable(store, { status: () => "alive" });

    const settled = createT3LaunchThread(store, proj.id, T3_THREAD);
    store.sendMessage({
      project_id: proj.id,
      reply_to: settled.id,
      author: { kind: "agent", host: INBOX_CODEX_HOST, session: CODEX_SESSION, name: "Codex" },
      body: "Working on it.",
      idempotency_key: "c2",
    });
    expect(reach.sessions().has(T3_THREAD)).toBe(true);

    store.settleLaunch(settled.id, { deleted_at: new Date().toISOString() });
    expect(reach.sessions().has(T3_THREAD)).toBe(false);
    expect(reach.holds(T3_THREAD)).toBe(false);

    const refusedRoot = store.startPersonThread({
      project_id: proj.id,
      body: "Fallback launch",
      to: { host: INBOX_T3_HOST, session: "launch:l2" },
      idempotency_key: "launch-refused",
      launch: {
        id: "l2",
        agent: INBOX_CODEX_HOST,
        state: "running",
        t3: { provider: "codex", model: "gpt-5.5", refused: true, why: "project" },
        session_ref: T3_THREAD,
      },
    }).message;
    store.sendMessage({
      project_id: proj.id,
      reply_to: refusedRoot.id,
      author: { kind: "agent", host: INBOX_CODEX_HOST, session: CODEX_SESSION, name: "Codex" },
      body: "Ran in background.",
      idempotency_key: "c3",
    });
    expect(reach.sessions().has(T3_THREAD)).toBe(false);

    reach.stop();
  });

  test("tracks direct agentSessionsOfHost('t3') sessions and emits onEligible when a t3 agent posts", () => {
    const { project, dataDir } = makeTempProject("plannotator-t3-reach-direct-");
    const store = InboxStore.open(join(dataDir, "inbox"));
    const proj = store.ensureProject({ name: "repo", root: project });
    const eligible: string[] = [];
    const reach = t3Reachable(store, { status: () => "alive" }, undefined, {
      onEligible: (session) => eligible.push(session),
    });

    store.sendMessage({
      project_id: proj.id,
      author: { kind: "agent", host: INBOX_T3_HOST, session: T3_THREAD, name: "T3 Code" },
      body: "Direct reply from T3 thread.",
      idempotency_key: "t3-direct-1",
    });

    expect(eligible).toEqual([T3_THREAD]);
    expect(reach.sessions().get(T3_THREAD)?.root).toBe(project);
    expect(reach.holds(T3_THREAD)).toBe(true);
    reach.stop();
  });
});

describe("recipient picker stays live for an open T3 Code thread (#6142)", () => {
  test("T3 launch where Codex wrote stays live after switching to Claude, past wake-only TTL, and across Inbox restart", async () => {
    const { project, dataDir } = makeTempProject("plannotator-t3-reach-e2e-");
    const t3 = startFakeT3({ threads: [T3_THREAD] });
    fakeT3s.push(t3);
    new T3Credentials(dataDir, t3.endpoint).save({
      endpoint: t3.endpoint.href,
      epoch: "e1",
      tokens: { access_token: "t3-test-access", token_type: "Bearer", scope: t3ScopeOf("full-access") },
    });

    let clock = Date.now();
    const start = async () => {
      const server = await startInboxServer({
        dataDir,
        sessionsNow: () => clock,
        t3Wake: { now: () => clock, log: () => {} },
      });
      servers.push(server);
      return server;
    };

    let server = await start();
    const proj = server.store.ensureProject({ name: "repo", root: project });
    const root = createT3LaunchThread(server.store, proj.id, T3_THREAD);

    const taggableOf = async (srv: InboxServer): Promise<TaggableModel> => {
      const res = await fetch(`http://127.0.0.1:${srv.port}/api/inbox/threads/${root.thread_id}/taggable`);
      expect(res.status).toBe(200);
      return (await res.json()) as TaggableModel;
    };
    const sessionsOf = async (srv: InboxServer) => {
      const res = await fetch(`http://127.0.0.1:${srv.port}/api/inbox/sessions`);
      expect(res.status).toBe(200);
      return (await res.json()) as { projects: InboxComposeProject[] };
    };

    // Before any agent connects/writes, the unsettled-agent launch is not prematurely live.
    expect((await taggableOf(server)).sessions.some((s) => s.session === T3_THREAD)).toBe(false);
    expect((await sessionsOf(server)).projects.flatMap((p) => p.sessions).some((s) => s.session === T3_THREAD)).toBe(false);

    // Codex replies via MCP under its own Codex session ID; Claude in T3 never calls Inbox MCP.
    const client = new Client({ name: "codex-in-t3", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
    clients.push(client);
    await client.callTool({
      name: "send_message",
      arguments: {
        reply_to: root.id,
        body: "Codex looked at it; user switched T3 thread to Claude.",
        project_path: project,
        agent_host: INBOX_CODEX_HOST,
        agent_session: CODEX_SESSION,
        agent_name: "Codex",
      },
    });

    const liveTaggable = await until("T3 thread listed as live in taggable", async () => {
      const data = await taggableOf(server);
      return data.sessions.some((s) => s.session === T3_THREAD && s.kind === "live") ? data : null;
    });
    expect(recipientState(T3_THREAD, liveTaggable, new Set())).toBe("live");
    expect((await sessionsOf(server)).projects.flatMap((p) => p.sessions).some((s) => s.host === INBOX_T3_HOST && s.session === T3_THREAD)).toBe(true);

    // Advance past INBOX_WAKE_ONLY_LIVE_MS: wakeOnlyHeld keeps the open T3 thread live.
    clock += INBOX_WAKE_ONLY_LIVE_MS + 60_000;
    const heldTaggable = await taggableOf(server);
    expect(recipientState(T3_THREAD, heldTaggable, new Set())).toBe("live");

    // Restart Inbox on the same dataDir (still past wake-only TTL): startup seeding restores it as live.
    await client.close();
    clients.pop();
    server.stop();
    servers.pop();

    server = await start();
    const restartedTaggable = await until("T3 thread re-seeded after restart", async () => {
      const data = await taggableOf(server);
      return data.sessions.some((s) => s.session === T3_THREAD && s.kind === "live") ? data : null;
    });
    expect(recipientState(T3_THREAD, restartedTaggable, new Set())).toBe("live");
    expect((await sessionsOf(server)).projects.flatMap((p) => p.sessions).some((s) => s.host === INBOX_T3_HOST && s.session === T3_THREAD)).toBe(true);

    // Once T3 reports the thread gone, recipientState transitions to ended.
    t3.threads.splice(0);
    const replyRes = await fetch(`http://127.0.0.1:${server.port}/api/inbox/messages/${root.id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: "r-gone", words: "Ping" }),
    });
    expect(replyRes.status).toBe(200);
    await server.t3Wake.sweep();

    const endedTaggable = await until("deleted T3 thread drops from live taggable", async () => {
      const data = await taggableOf(server);
      return data.sessions.some((s) => s.session === T3_THREAD && s.kind === "live") ? null : data;
    });
    expect(recipientState(T3_THREAD, endedTaggable, new Set())).toBe("ended");
  });

  test("a Claude in T3 that turned its Inbox off stays off once T3 ends its idle process: its row says so, and no reply starts a turn", async () => {
    const { project, dataDir } = makeTempProject("plannotator-t3-reach-off-");
    const t3 = startFakeT3({ threads: [T3_THREAD] });
    fakeT3s.push(t3);
    new T3Credentials(dataDir, t3.endpoint).save({
      endpoint: t3.endpoint.href,
      epoch: "e1",
      tokens: { access_token: "t3-test-access", token_type: "Bearer", scope: t3ScopeOf("full-access") },
    });
    let clock = Date.now();
    const server = await startInboxServer({ dataDir, sessionsNow: () => clock, t3Wake: { now: () => clock, log: () => {} } });
    servers.push(server);
    const { store } = server;
    const { id } = store.ensureProject({ name: "repo", root: project });
    const poll = async (off: boolean) => {
      const res = await fetch(`http://127.0.0.1:${server.port}${INBOX_BRIDGE_POLL_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
        body: JSON.stringify({ session: T3_THREAD, host: INBOX_T3_HOST, project_path: project, waitMs: 0, busy: false, tags: true, [INBOX_OFF_POLL_FIELD]: off }),
      });
      expect(res.status).toBe(200);
    };
    await poll(true);
    const asked = store.sendMessage({ project_id: id, author: { kind: "agent", host: INBOX_T3_HOST, session: T3_THREAD, name: "Claude Code" }, body: "Ship it?", wakes: true }).message;
    await server.t3Wake.wakes(INBOX_T3_HOST, T3_THREAD);
    clock += INBOX_SESSION_LIVE_MS * 3;
    const row = await until("its row, reached through T3", async () => {
      const res = await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads/${asked.thread_id}/sessions`);
      return ((await res.json()) as { sessions: { session: string; inbox_off?: boolean }[] }).sessions.find((one) => one.session === T3_THREAD);
    });
    expect(row.inbox_off).toBe(true);
    const reply = store.sendReply(asked.id, { words: "Yes.", idempotency_key: "k-off" }).reply!;
    await server.t3Wake.sweep();
    expect(t3.turns).toEqual([]);

    await poll(false);
    clock += INBOX_SESSION_LIVE_MS * 3;
    await server.t3Wake.sweep();
    expect(t3.turns).toHaveLength(1);
    expect(store.message(reply.id)?.delivery?.state).toBe("delivered");
  });
});
