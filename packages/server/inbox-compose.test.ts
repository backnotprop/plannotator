/**
 * Compose ("send a new message to a connected agent"), through the server's
 * real doors: the live sessions in every project, a new thread the person
 * starts, its delivery to that session alone with the new-thread wake line,
 * the agent's answer in the same thread, Send to another session, drafts
 * (kept out of the event log and search) and uploads that become ordinary
 * attachments. Every test uses its own temp data dir; the connections are
 * plain HTTP calls with the registry's token, never a real agent.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import * as realFs from "node:fs";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxComposeProject, InboxDraft, InboxListRow, InboxMessage, InboxThread, InboxUpload } from "@plannotator/core/inbox-types";
import {
  INBOX_BRIDGE_EVENT_PATH,
  INBOX_BRIDGE_POLL_PATH,
  INBOX_MESSAGE_INSTRUCTION,
  INBOX_NEW_THREAD_INSTRUCTION,
  INBOX_SESSION_LIVE_MS,
  inboxWakeText,
  parseInboxBridgeCommands,
} from "@plannotator/shared/inbox/connection";
import { inboxId } from "@plannotator/core/inbox-types";
import { INBOX_WAKE_INSTRUCTION, inboxContinuesLine } from "@plannotator/shared/inbox/connection";
import { InboxAgentConnection, InboxWake } from "@plannotator/shared/inbox/agent-link";
import { INBOX_ASKER_RESTART_GRACE_MS } from "./inbox-sessions";
import { startInboxServer, type InboxServer } from "./inbox";
import { createInboxCompose } from "./inbox-compose";
import type { InboxGitRunner } from "./inbox-project-root";

/** git with no user or system config, for the worktree tests' own repositories. */
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};
function git(cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", "-c", "init.defaultBranch=main", ...args], { cwd, env: GIT_ENV, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString()}`);
}

/** The Inbox's git (rev-parse) for these tests: no user or system config, and no env mutation. */
const quietGit = (): InboxGitRunner => async (args, cwd) => {
  const env: Record<string, string | undefined> = { ...GIT_ENV };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) delete env[key];
  const proc = Bun.spawn(["git", ...args], { cwd, env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { exitCode, stdout };
};

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup(projectRootGit?: InboxGitRunner, sessionsNow?: () => number, coordinator = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-compose-")));
  roots.push(root);
  const ledger = join(root, "ledger");
  const billing = join(root, "billing");
  mkdirSync(ledger, { recursive: true });
  mkdirSync(billing, { recursive: true });
  const dataDir = join(root, "data");
  const server = await startInboxServer({ dataDir, coordinator, ...(projectRootGit ? { projectRootGit } : {}), ...(sessionsNow ? { sessionsNow } : {}) });
  servers.push(server);
  const client = new Client({ name: "inbox-compose-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  return { server, client, ledger, billing, dataDir };
}

const base = (server: InboxServer) => `http://127.0.0.1:${server.port}`;

function bridge(server: InboxServer, path: string, body: unknown): Promise<Response> {
  return fetch(`${base(server)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
    body: JSON.stringify(body),
  });
}

/** One poll from a connection: the session is live for 30 s after it. */
async function poll(server: InboxServer, session: string, host: string, project?: string) {
  const response = await bridge(server, INBOX_BRIDGE_POLL_PATH, { session, host, waitMs: 0, ...(project ? { project_path: project, started_at: Date.now(), busy: false } : {}) });
  expect(response.status).toBe(200);
  return parseInboxBridgeCommands(await response.text());
}

function post(server: InboxServer, path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return fetch(`${base(server)}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ serverSession: server.serverSession, ...body }),
  });
}

async function sessions(server: InboxServer, query = ""): Promise<{ projects: InboxComposeProject[]; session?: { session: string; live: boolean } }> {
  return (await (await fetch(`${base(server)}/api/inbox/sessions${query}`)).json()) as never;
}

/** The sessions New message lists as live, in every project. */
async function liveNow(server: InboxServer): Promise<string[]> {
  return (await sessions(server)).projects.flatMap((group) => group.sessions.map((entry) => entry.session));
}

async function thread(server: InboxServer, threadId: string): Promise<InboxThread & { row?: InboxListRow }> {
  const body = (await (await fetch(`${base(server)}/api/inbox/threads/${threadId}`)).json()) as { thread: InboxThread; row: InboxListRow };
  return { ...body.thread, row: body.row };
}

async function upload(server: InboxServer, name: string, bytes: Uint8Array | string): Promise<Response> {
  return fetch(`${base(server)}/api/inbox/uploads?name=${encodeURIComponent(name)}&serverSession=${server.serverSession}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: bytes,
  });
}

const PNG = Uint8Array.from(Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000308060000009d74c6e10000000d49444154789c636060000000040001f61738550000000049454e44ae426082", "hex"));

describe("the live sessions in every project", () => {
  test("are grouped by the project each works in; a session without a folder is placed where it wrote; one with neither is not listed", async () => {
    const { server, client, ledger, billing } = await setup();
    await poll(server, "ses-claude", "claude-code", ledger);
    await poll(server, "ses-pi", "pi", billing);
    // An MCP-only writer whose connection polls without a folder: placed in the project it wrote in.
    await client.callTool({ name: "send_message", arguments: { body: "Relay done.", project_path: ledger, agent_session: "ses-oc", agent_host: "opencode" } });
    await poll(server, "ses-oc", "opencode");
    await poll(server, "ses-nowhere", "opencode");

    const model = await sessions(server, "?session=ses-claude");
    expect(model.session).toEqual({ session: "ses-claude", live: true });
    const byRoot = new Map(model.projects.map((group) => [group.project.root, group]));
    expect([...byRoot.keys()].sort()).toEqual([billing, ledger].sort());
    // billing is new to the Inbox: no id yet, named by its folder.
    expect(byRoot.get(billing)!.project).toEqual({ id: null, name: "billing", root: billing });
    expect(byRoot.get(ledger)!.project.id).toMatch(/^prj_/);
    expect(byRoot.get(ledger)!.sessions.map((s) => s.session).sort()).toEqual(["ses-claude", "ses-oc"]);
    const oc = byRoot.get(ledger)!.sessions.find((s) => s.session === "ses-oc")!;
    expect(oc.last_thread).toMatchObject({ subject: "Relay done." });
    expect(byRoot.get(billing)!.sessions[0]).toMatchObject({ session: "ses-pi", host: "pi", busy: false, last_thread: null });
  });
});

describe("a thread the person starts", () => {
  test("welcome: a waiting session gets setup on the first goal, replaying the send makes no second coordinator", async () => {
    const { server, billing } = await setup(undefined, undefined, true);
    const to = { host: "pi", session: "ses-co" };
    await poll(server, to.session, to.host, billing);
    const goal = { to, body: "Organize the release.", idempotency_key: "first", coordinator: { welcome: { instructions: "Call this release Harbor.", workers: [] } } };
    const send = (body: Record<string, unknown>) => post(server, "/api/inbox/messages", body, { Origin: base(server) });
    expect((await post(server, "/api/inbox/messages", goal)).status).toBe(403);
    expect((await send({ ...goal, coordinator: { welcome: { workers: "all" } } })).ok).toBe(false);
    const next = bridge(server, INBOX_BRIDGE_POLL_PATH, { ...to, waitMs: 1500 });
    const response = await send(goal);
    const result = await response.json() as { thread_id: string; coordinator: { id: string } };
    expect(result).toMatchObject({ coordinator: { welcome: "done", settings: { workers: [] }, instructions: { text: "Call this release Harbor." } } });
    const commands = parseInboxBridgeCommands(await (await next).text());
    expect(inboxWakeText(commands.find((one) => one.id === result.thread_id)!)).toContain("Call this release Harbor.");
    expect(await (await send(goal)).json()).toMatchObject({ replayed: true, thread_id: result.thread_id, coordinator: { id: result.coordinator.id } });
  });

  test("a coordinator started with no goal: its agent is told to wait, the window is given no words of the person's, a retry starts no second one", async () => {
    const { server, billing } = await setup(undefined, undefined, true);
    const to = { host: "pi", session: "ses-nogoal" };
    await poll(server, to.session, to.host, billing);
    const send = (extra: Record<string, unknown>) => post(server, "/api/inbox/messages", { to, body: "", idempotency_key: "empty", ...extra }, { Origin: base(server) });
    expect((await send({})).ok).toBe(false);
    const result = await (await send({ coordinator: {} })).json() as { thread_id: string };
    expect(result).toMatchObject({ coordinator: { welcome: "pending" } });
    expect(await (await send({ coordinator: {} })).json()).toMatchObject({ replayed: true, thread_id: result.thread_id });
    const { thread } = await (await fetch(`${base(server)}/api/inbox/threads/${result.thread_id}`)).json() as { thread: { messages: { own_words?: string; body: string; subject: string }[]; thread_name: string } };
    expect(thread.messages[0]).toMatchObject({ own_words: "", subject: "Coordinator" });
    expect(thread.messages[0]!.body).not.toBe("");
    expect(thread.thread_name).toBe("Coordinator");
  });

  test("welcome: promotion stays open through its own notice and folds on the person's first reply, before a poll", async () => {
    const { server, billing } = await setup(undefined, undefined, true);
    const to = { host: "pi", session: "ses-promoted" };
    await poll(server, to.session, to.host, billing);
    const response = await post(server, "/api/inbox/messages", { to, body: "Check the release.", idempotency_key: "original" });
    const { thread_id } = await response.json() as { thread_id: string };
    await poll(server, to.session, to.host, billing);
    const made = await post(server, "/api/inbox/coordinators", { thread_id }, { Origin: base(server) });
    expect(await made.json()).toMatchObject({ coordinator: { welcome: "pending" } });
    const read = async () => (await fetch(`${base(server)}/api/inbox/coordinators`, { headers: { "Sec-Fetch-Site": "same-origin" } })).json();
    expect(await read()).toMatchObject({ coordinators: [{ welcome: "pending" }] });
    expect((await post(server, `/api/inbox/messages/${thread_id}/reply`, { words: "Start with the docs.", idempotency_key: "promoted" })).ok).toBe(true);
    expect(await read()).toMatchObject({ coordinators: [{ welcome: "done" }] });
  });

  test("goes to the chosen session only, as a new-thread wake; its delivery and the agent's answer follow in the same thread", async () => {
    const { server, client, billing } = await setup();
    await poll(server, "ses-pi", "pi", billing);
    await poll(server, "ses-other", "claude-code", billing);

    const response = await post(server, "/api/inbox/messages", { to: { host: "pi", session: "ses-pi" }, body: "Idea: retry the webhook on a 409.\n\nIt is safe with the same key.", idempotency_key: "c1" });
    expect(response.status).toBe(200);
    const sent = (await response.json()) as { thread_id: string; message: InboxMessage; project: { id: string; root: string } };
    expect(sent.project.root).toBe(billing);
    expect(sent.message).toMatchObject({ started_by_person: true, to: { host: "pi", session: "ses-pi" }, subject: "Idea: retry the webhook on a 409" });

    let opened = await thread(server, sent.thread_id);
    expect(opened.row).toMatchObject({ section: "sent", addressee: { host: "pi", session: "ses-pi" } });

    expect(await poll(server, "ses-other", "claude-code", billing)).toEqual([]);
    const commands = await poll(server, "ses-pi", "pi", billing);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ type: "message", id: sent.message.id, reply_to: null, new_thread: true });
    const lines = inboxWakeText(commands[0]!).split("\n");
    expect(lines[0]).toBe(`Plannotator Inbox: Idea: retry the webhook on a 409 (${sent.message.id})`);
    expect(lines[1]).toBe(INBOX_NEW_THREAD_INSTRUCTION);
    // An older connection that ignores new_thread still words it as a New message, which stays true.
    const { new_thread: _ignored, ...older } = commands[0]!;
    expect(inboxWakeText(older).split("\n")[1]).toBe(INBOX_MESSAGE_INSTRUCTION);

    expect((await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "ses-other", host: "claude-code", type: "delivered", id: sent.message.id })).status).toBe(422);
    expect((await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "ses-pi", host: "pi", type: "delivered", id: sent.message.id })).status).toBe(200);
    opened = await thread(server, sent.thread_id);
    expect(opened.messages[0]!.delivery).toMatchObject({ session: "ses-pi" });
    expect(opened.row!.section).toBe("quiet");

    await client.callTool({
      name: "send_message",
      arguments: { body: "I'll add it after the current fix.", reply_to: sent.message.id, project_path: billing, agent_session: "ses-pi", agent_host: "pi" },
    });
    opened = await thread(server, sent.thread_id);
    expect(opened.messages.map((m) => m.author.kind)).toEqual(["person", "agent"]);
    expect(opened.row!.section).toBe("new");
  });

  test("nothing is sent without a live session; a replay answers what it wrote; a stale tab and another site are refused", async () => {
    const { server, billing } = await setup();
    const cursor = () => server.store.cursor();
    const before = cursor();
    const refused = await post(server, "/api/inbox/messages", { to: { session: "ses-gone" }, body: "Hello", idempotency_key: "c0" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { code: string }).code).toBe("session_not_live");
    expect(cursor()).toBe(before);

    await poll(server, "ses-pi", "pi", billing);
    const first = (await (await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "Hello", idempotency_key: "c1" })).json()) as { message: InboxMessage };
    const after = cursor();
    const again = await post(server, "/api/inbox/messages", { to: { session: "ses-gone" }, body: "Hello", idempotency_key: "c1" });
    expect(((await again.json()) as { replayed: boolean; message: InboxMessage })).toMatchObject({ replayed: true, message: { id: first.message.id } });
    expect(cursor()).toBe(after);

    const stale = await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "x", idempotency_key: "c2", serverSession: "someone-else" });
    expect(stale.status).toBe(409);
    const foreign = await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "x", idempotency_key: "c3" }, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" });
    expect(foreign.status).toBe(403);
    expect(cursor()).toBe(after);
  });

  // #4208: a poll that failed after it started kept its hold, so its session read as live until the Inbox restarted and
  // took the person's new threads for a session that never read them.
  test("a poll that fails after it started leaves no hold: its session stops being live and a new thread to it is refused", async () => {
    let now = 1_000_000;
    const { server, billing } = await setup(undefined, () => now);
    const pollBody = (session: string, busy: boolean) => ({ session, host: "claude-code", waitMs: 0, project_path: billing, started_at: Date.now(), busy });
    // One fails while the poll is answered (the hand-over record), one while the poll is being noted (the busy session's
    // waiting items): each answers an error, as before.
    const { handover } = server.store;
    const asked = handover.asked;
    handover.asked = () => {
      throw new Error("the hand-over record broke");
    };
    try {
      expect((await bridge(server, INBOX_BRIDGE_POLL_PATH, pollBody("ses-a", false))).status).toBe(500);
    } finally {
      handover.asked = asked;
    }
    const pendingReplies = server.store.pendingReplies;
    server.store.pendingReplies = (session, ...rest) => {
      if (session === "ses-b") throw new Error("the store broke");
      return pendingReplies.call(server.store, session, ...rest);
    };
    try {
      expect((await bridge(server, INBOX_BRIDGE_POLL_PATH, pollBody("ses-b", true))).status).toBe(500);
    } finally {
      server.store.pendingReplies = pendingReplies;
    }

    now += INBOX_SESSION_LIVE_MS + 1;
    expect(await liveNow(server)).toEqual([]);
    for (const session of ["ses-a", "ses-b"]) {
      const refused = await post(server, "/api/inbox/messages", { to: { session }, body: "Still there?", idempotency_key: `k-${session}` });
      expect(refused.status).toBe(409);
      expect(((await refused.json()) as { code: string }).code).toBe("session_not_live");
    }
  });

  test("a poll answered at once releases only its own hold: a held poll keeps the session live until it answers", async () => {
    let now = 1_000_000;
    const { server, billing } = await setup(undefined, () => now);
    // A connection's first poll is answered at once (it is asked for its subagents): the hold is its next one.
    const started_at = Date.now();
    expect((await bridge(server, INBOX_BRIDGE_POLL_PATH, { session: "ses-a", host: "claude-code", waitMs: 20_000, project_path: billing, started_at, busy: false })).status).toBe(200);
    now += INBOX_SESSION_LIVE_MS + 1;
    expect(await liveNow(server)).toEqual([]);
    const held = bridge(server, INBOX_BRIDGE_POLL_PATH, { session: "ses-a", host: "claude-code", waitMs: 20_000, project_path: billing, started_at, busy: false });
    // The held poll is noted before the second one starts.
    for (let tries = 0; tries < 200 && (await liveNow(server)).length === 0; tries += 1) await Bun.sleep(10);
    await poll(server, "ses-a", "claude-code", billing);
    now += INBOX_SESSION_LIVE_MS + 1;
    expect(await liveNow(server)).toEqual(["ses-a"]);

    // The person writes to it: the held poll answers with the message, and its hold goes with it.
    const sent = await post(server, "/api/inbox/messages", { to: { session: "ses-a" }, body: "Rename Quiet?", idempotency_key: "c1" });
    expect(sent.status).toBe(200);
    const answer = await held;
    expect(answer.status).toBe(200);
    expect(parseInboxBridgeCommands(await answer.text())).toHaveLength(1);
    now += INBOX_SESSION_LIVE_MS + 1;
    expect(await liveNow(server)).toEqual([]);
  });

  test("Send to another session moves a message no session took yet; once delivered it stays", async () => {
    let now = 1_000_000;
    const { server, billing } = await setup(undefined, () => now);
    await poll(server, "ses-a", "claude-code", billing);
    const sent = (await (await post(server, "/api/inbox/messages", { to: { session: "ses-a" }, body: "Rename Quiet?", idempotency_key: "c1" })).json()) as { message: InboxMessage };
    now += INBOX_ASKER_RESTART_GRACE_MS + 1;
    await poll(server, "ses-b", "pi", billing);
    const moved = await post(server, `/api/inbox/messages/${sent.message.id}/to`, { to: { host: "pi", session: "ses-b" } });
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as { row: InboxListRow }).row.addressee).toEqual({ host: "pi", session: "ses-b" });
    expect(await poll(server, "ses-a", "claude-code", billing)).toEqual([]);
    expect((await poll(server, "ses-b", "pi", billing)).map((c) => c.id)).toEqual([sent.message.id]);

    const gone = await post(server, `/api/inbox/messages/${sent.message.id}/to`, { to: { session: "ses-gone" } });
    expect(((await gone.json()) as { code: string }).code).toBe("session_not_live");
    await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "ses-b", host: "pi", type: "delivered", id: sent.message.id });
    const late = await post(server, `/api/inbox/messages/${sent.message.id}/to`, { to: { session: "ses-a" } });
    expect(late.status).toBe(409);
    expect(((await late.json()) as { code: string }).code).toBe("already_delivered");
  });

  test("more words before the agent answered reach only its session: another agent's read_thread settles nothing", async () => {
    const { server, client, billing } = await setup();
    await poll(server, "ses-a", "claude-code", billing);
    const sent = (await (await post(server, "/api/inbox/messages", { to: { session: "ses-a" }, body: "Add a retry budget.", idempotency_key: "c1" })).json()) as { message: InboxMessage };
    const more = await post(server, `/api/inbox/messages/${sent.message.id}/reply`, { words: "And log each retry.", idempotency_key: "r1" });
    expect(more.status).toBe(200);
    const follow = ((await more.json()) as { reply: InboxMessage }).reply;
    expect(follow.to).toMatchObject({ session: "ses-a" });

    // An unrelated agent reads the thread.
    await client.callTool({ name: "read_thread", arguments: { thread_id: sent.message.thread_id, agent_session: "ses-x" } });

    expect((await poll(server, "ses-a", "claude-code", billing)).map((c) => c.id)).toEqual([sent.message.id, follow.id]);
  });

  test("more words moved to a session that has seen nothing of the thread wake it with the line to read the thread first", async () => {
    let now = 1_000_000;
    const { server, billing } = await setup(undefined, () => now);
    await poll(server, "ses-a", "claude-code", billing);
    const sent = (await (await post(server, "/api/inbox/messages", { to: { session: "ses-a" }, body: "Add a retry budget.", idempotency_key: "c1" })).json()) as { message: InboxMessage };
    await bridge(server, INBOX_BRIDGE_EVENT_PATH, { session: "ses-a", host: "claude-code", type: "delivered", id: sent.message.id });
    const follow = ((await (await post(server, `/api/inbox/messages/${sent.message.id}/reply`, { words: "And log each retry.", idempotency_key: "r1" })).json()) as { reply: InboxMessage }).reply;
    // ses-a took the thread: its follow-up wakes it as a plain reply.
    const [own] = await poll(server, "ses-a", "claude-code", billing);
    expect(own).toMatchObject({ type: "reply", id: follow.id });
    expect(own!.continues_thread).toBeUndefined();

    now += INBOX_ASKER_RESTART_GRACE_MS + 1;
    await poll(server, "ses-b", "pi", billing);
    expect((await post(server, `/api/inbox/messages/${follow.id}/to`, { to: { host: "pi", session: "ses-b" } })).status).toBe(200);
    const [moved] = await poll(server, "ses-b", "pi", billing);
    expect(moved).toMatchObject({ id: follow.id, continues_thread: true });
    const lines = inboxWakeText(moved!).split("\n");
    expect(lines[1]).toBe(INBOX_WAKE_INSTRUCTION);
    expect(lines[2]).toBe(inboxContinuesLine(follow.id));

    // An archived thread is not re-addressed.
    expect((await post(server, `/api/inbox/messages/${sent.message.id}/resolve`, { resolved: true })).status).toBe(200);
    const archived = await post(server, `/api/inbox/messages/${follow.id}/to`, { to: { host: "claude-code", session: "ses-a" } });
    expect(((await archived.json()) as { code: string }).code).toBe("thread_resolved");
  });

  test("the root and a follow-up for the same session in one poll: no 'another session' line, also after both are moved there", async () => {
    let now = 1_000_000;
    const { server, billing } = await setup(undefined, () => now);
    await poll(server, "ses-a", "claude-code", billing);
    const sent = (await (await post(server, "/api/inbox/messages", { to: { session: "ses-a" }, body: "Add a retry budget.", idempotency_key: "c1" })).json()) as { message: InboxMessage };
    const follow = ((await (await post(server, `/api/inbox/messages/${sent.message.id}/reply`, { words: "And log each retry.", idempotency_key: "r1" })).json()) as { reply: InboxMessage }).reply;
    const both = await poll(server, "ses-a", "claude-code", billing);
    expect(both.map((c) => c.id)).toEqual([sent.message.id, follow.id]);
    expect(both[1]!.continues_thread).toBeUndefined();

    // Both moved to B before anyone took them: B gets the root first, so the follow-up needs no line either.
    now += INBOX_ASKER_RESTART_GRACE_MS + 1;
    await poll(server, "ses-b", "pi", billing);
    for (const id of [sent.message.id, follow.id]) {
      expect((await post(server, `/api/inbox/messages/${id}/to`, { to: { host: "pi", session: "ses-b" } })).status).toBe(200);
    }
    const moved = await poll(server, "ses-b", "pi", billing);
    expect(moved.map((c) => c.id)).toEqual([sent.message.id, follow.id]);
    expect(moved[0]).toMatchObject({ new_thread: true });
    expect(moved[1]!.continues_thread).toBeUndefined();
  });

  test("two Sends racing with one key write one message, one answers replayed, and no copied file is left behind", async () => {
    const { server, billing, dataDir } = await setup();
    await poll(server, "ses-pi", "pi", billing);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) ids.push(((await (await upload(server, "notes.md", "# Notes")).json()) as { upload: InboxUpload }).upload.upload_id);
    const answers = (await Promise.all(
      ids.map(async (id) => (await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "See notes.", idempotency_key: "same", uploads: [id] })).json()),
    )) as { replayed: boolean; message: InboxMessage }[];
    expect(answers.map((a) => a.replayed).sort()).toEqual([false, true]);
    expect(new Set(answers.map((a) => a.message.id)).size).toBe(1);
    const kept = answers[0]!.message.attachments!.map((a) => a.id);
    const onDisk = readdirSync(join(dataDir, "inbox", "uploads")).filter((name) => name.startsWith("att_"));
    expect(onDisk).toEqual(kept);
  });
});

describe("worktrees and a slow git (#1919)", () => {
  test("a session working in a linked worktree is listed under, and its thread lands in, the main repository's project", async () => {
    const { server, ledger } = await setup(quietGit());
    const repo = join(ledger, "api");
    mkdirSync(repo, { recursive: true });
    git(ledger, "init", "-q", repo);
    writeFileSync(join(repo, "README.md"), "api\n");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "init");
    const worktree = join(ledger, "api-wt");
    git(repo, "worktree", "add", "-q", worktree, "-b", "feature");

    await poll(server, "ses-wt", "claude-code", worktree);
    const listed = await sessions(server);
    expect(listed.projects.map((p) => [p.project.root, p.sessions.map((s) => s.session)])).toEqual([[repo, ["ses-wt"]]]);
    const response = await post(server, "/api/inbox/messages", { to: { session: "ses-wt" }, body: "Try the retry budget here.", idempotency_key: "c1" });
    expect(response.status).toBe(200);
    const sent = (await response.json()) as { project: { root: string } };
    expect(sent.project.root).toBe(repo);
    expect(server.store.listProjects().map((p) => p.root)).toEqual([repo]);
  });

  test("git too slow to tell the project: the Send is refused with project_unresolved and a message to try again; nothing is written", async () => {
    const real = quietGit();
    let slow = false;
    const runner: InboxGitRunner = async (args, cwd) => {
      if (!slow) return real(args, cwd);
      await Bun.sleep(20);
      return null;
    };
    const { server, billing, dataDir } = await setup(runner);
    slow = true;
    await poll(server, "ses-pi", "pi", billing);
    const file = ((await (await upload(server, "notes.md", "# Notes")).json()) as { upload: InboxUpload }).upload;
    const before = server.store.cursor();
    const refused = await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "Hello", idempotency_key: "c1", uploads: [file.upload_id] });
    expect(refused.status).toBe(503);
    const body = (await refused.json()) as { code: string; error: string };
    expect(body.code).toBe("project_unresolved");
    expect(body.error).toContain("try the same call again");
    expect(server.store.cursor()).toBe(before);
    expect(server.store.listProjects()).toEqual([]);
    // The upload is still pending, so the same Send can go once git answers.
    expect(existsSync(join(dataDir, "inbox", "uploads", "pending", `${file.upload_id}.json`))).toBe(true);
    slow = false;
    const again = await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "Hello", idempotency_key: "c1", uploads: [file.upload_id] });
    expect(again.status).toBe(200);
  });
});

describe("uploads", () => {
  test("reuse: a file the Inbox holds becomes a pending upload with no new bytes, and goes out as an ordinary attachment", async () => {
    const { server, dataDir, billing } = await setup();
    const blobs = () => readdirSync(join(dataDir, "inbox", "blobs")).filter((name) => /^[0-9a-f]{64}$/.test(name));
    await poll(server, "ses-pi", "pi", billing);
    const first = ((await (await upload(server, "ref02.png", PNG)).json()) as { upload: InboxUpload }).upload;
    const started = (await (await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "See this.", idempotency_key: "r0", uploads: [first.upload_id] })).json()) as { thread_id: string; message: InboxMessage };
    const source = started.message.attachments![0]!;
    const before = blobs();

    const answer = await post(server, "/api/inbox/uploads/reuse", { attachment_id: source.id, version: "sent" });
    expect(answer.status).toBe(200);
    const reused = ((await answer.json()) as { upload: InboxUpload }).upload;
    expect([reused.name, reused.kind, reused.sha256, reused.width, reused.height]).toEqual([source.name, source.kind, source.sent_sha256, source.width, source.height]);
    expect(reused.upload_id).not.toBe(first.upload_id);
    expect(blobs()).toEqual(before);

    const sent = (await (await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "Again.", idempotency_key: "r1", uploads: [reused.upload_id] })).json()) as { message: InboxMessage };
    const made = sent.message.attachments![0]!;
    expect(made.id).not.toBe(source.id);
    expect(made.path).not.toBe(source.path);
    expect(readFileSync(made.path).equals(Buffer.from(PNG))).toBe(true);
    expect(blobs()).toEqual(before);
    // The agent's line is the one any upload gets, with no word of where it came from.
    const commands = await poll(server, "ses-pi", "pi", billing);
    expect(commands.find((command) => command.id === sent.message.id)!.body).toBe(`Again.\n\nAttached: ref02.png (${made.path})`);
  });

  test("two windows send one draft's files under two keys while they copy: one thread has them, the other is told", async () => {
    const { server, billing } = await setup();
    await poll(server, "ses-pi", "pi", billing);
    const file = ((await (await upload(server, "ref02.png", PNG)).json()) as { upload: InboxUpload }).upload;
    const send = (key: string) => post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "See this.", idempotency_key: key, uploads: [file.upload_id] });
    const answers = await Promise.all([send("window-a"), send("window-b")]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 404]);
    expect(readdirSync(join(server.store.dir, "uploads")).filter((name) => name !== "pending")).toHaveLength(1);
  });

  test("the same Send twice at once with one upload, while it copies: one thread and one set of files, both answered", async () => {
    const { server, billing } = await setup();
    await poll(server, "ses-pi", "pi", billing);
    const file = ((await (await upload(server, "ref02.png", PNG)).json()) as { upload: InboxUpload }).upload;
    const send = () => post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "See this.", idempotency_key: "twice", uploads: [file.upload_id] });
    const answers = await Promise.all([send(), send()]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    expect(readdirSync(join(server.store.dir, "uploads")).filter((name) => name !== "pending")).toHaveLength(1);
  });

  test("a full disk is answered 507 in words, when adding a file and when saving a draft", async () => {
    const { server, billing } = await setup();
    await poll(server, "ses-pi", "pi", billing);
    const first = ((await (await upload(server, "ref02.png", PNG)).json()) as { upload: InboxUpload }).upload;
    const started = (await (await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "See this.", idempotency_key: "f0", uploads: [first.upload_id] })).json()) as { message: InboxMessage };
    const trueWrite = realFs.writeFileSync;
    const fs = { ...realFs };
    mock.module("node:fs", () => ({
      ...fs,
      writeFileSync: (path: string, ...rest: unknown[]) => {
        if (/\/(pending|drafts)\//.test(String(path))) throw Object.assign(new Error("no room"), { code: "ENOSPC" });
        return (trueWrite as (...args: unknown[]) => unknown)(path, ...rest);
      },
    }));
    try {
      const added = await post(server, "/api/inbox/uploads/reuse", { attachment_id: started.message.attachments![0]!.id, version: "sent" });
      expect([added.status, ((await added.json()) as { error: string }).error]).toEqual([507, "The disk is full, so the file could not be added. Free some space and try again."]);
      const draft = await post(server, `/api/inbox/drafts/${inboxId("drf")}`, { body: "A thought.", to: null, project: { id: null, root: billing, name: "billing" }, files: [], base: null });
      expect([draft.status, ((await draft.json()) as { error: string }).error]).toEqual([507, "The disk is full, so that could not be saved. Free some space and try again."]);
    } finally {
      mock.module("node:fs", () => fs);
    }
  });

  test("reuse refuses a stale tab, another site, an unknown or malformed id, and a GET", async () => {
    const { server } = await setup();
    const ask = (body: Record<string, unknown>, headers: Record<string, string> = {}) => post(server, "/api/inbox/uploads/reuse", body, headers);
    const unknown = await ask({ attachment_id: inboxId("att"), version: "sent" });
    expect([unknown.status, ((await unknown.json()) as { code: string }).code]).toEqual([404, "upload_not_found"]);
    expect((await ask({ attachment_id: { nope: 1 }, version: "sent" })).status).toBe(404);
    expect((await ask({ attachment_id: inboxId("att"), serverSession: "another-run" })).status).toBe(409);
    expect((await ask({ attachment_id: inboxId("att") }, { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await fetch(`${base(server)}/api/inbox/uploads/reuse`)).status).toBe(405);
  });

  test("become ordinary attachments: a real read-only file with its name, viewable, listed unchanged, named in the wake", async () => {
    const { server, billing, dataDir } = await setup();
    const text = await upload(server, "notes.md", "# Notes\n\nThe export.");
    expect(text.status).toBe(200);
    const notes = ((await text.json()) as { upload: InboxUpload }).upload;
    expect(notes).toMatchObject({ name: "notes.md", kind: "markdown", size: 20 });
    const image = ((await (await upload(server, "shot.png", PNG)).json()) as { upload: InboxUpload }).upload;
    expect(image).toMatchObject({ kind: "image", media_type: "image/png", width: 2, height: 3 });

    await poll(server, "ses-pi", "pi", billing);
    const sent = (await (await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "See the files.", idempotency_key: "c1", uploads: [notes.upload_id, image.upload_id] })).json()) as {
      message: InboxMessage;
    };
    const attachments = sent.message.attachments!;
    expect(attachments.map((a) => [a.name, a.kind])).toEqual([["notes.md", "markdown"], ["shot.png", "image"]]);
    for (const attachment of attachments) {
      expect(attachment.path.startsWith(realpathSync(join(dataDir, "inbox", "uploads")))).toBe(true);
      expect(statSync(attachment.path).mode & 0o222).toBe(0);
    }
    expect(readFileSync(attachments[0]!.path, "utf8")).toBe("# Notes\n\nThe export.");
    // A copy, not a link: an agent that writes to its file does not change the version sent.
    chmodSync(attachments[0]!.path, 0o600);
    writeFileSync(attachments[0]!.path, "changed by the agent");
    expect(readFileSync(join(dataDir, "inbox", "blobs", attachments[0]!.sent_sha256), "utf8")).toBe("# Notes\n\nThe export.");
    writeFileSync(attachments[0]!.path, "# Notes\n\nThe export.");
    // The pending records are gone; the blobs stay with the message.
    expect(existsSync(join(dataDir, "inbox", "uploads", "pending", `${notes.upload_id}.json`))).toBe(false);

    const view = (await (await fetch(`${base(server)}/api/inbox/attachments/${attachments[0]!.id}/view`)).json()) as { text: string };
    expect(view.text).toBe("# Notes\n\nThe export.");
    const listed = (await (await fetch(`${base(server)}/api/inbox/threads/${sent.message.thread_id}/attachments`)).json()) as { attachments: { changed_since_sent: boolean }[] };
    expect(listed.attachments.map((a) => a.changed_since_sent)).toEqual([false, false]);

    const [command] = await poll(server, "ses-pi", "pi", billing);
    expect(command!.body).toBe(`See the files.\n\nAttached: notes.md (${attachments[0]!.path})\nAttached: shot.png (${attachments[1]!.path})`);
  });

  test("words or files, as a reply: a long paste attached alone starts a thread; neither is refused and writes nothing", async () => {
    const { server, billing } = await setup();
    await poll(server, "ses-pi", "pi", billing);
    const before = server.store.cursor();
    const empty = await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "  ", idempotency_key: "c0" });
    expect(empty.status).toBe(422);
    expect(((await empty.json()) as { code: string }).code).toBe("validation_error");
    expect(server.store.cursor()).toBe(before);

    const log = "2026-11-01T21:10:04Z retry 3 charged twice\n".repeat(900);
    const pasted = ((await (await upload(server, "pasted-text-2026-11-01-2256.txt", log)).json()) as { upload: InboxUpload }).upload;
    const sent = await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "", idempotency_key: "c1", uploads: [pasted.upload_id] });
    expect(sent.status).toBe(200);
    const { message } = (await sent.json()) as { message: InboxMessage };
    expect(message.body).toBe("");
    expect(message.attachments!.map((a) => a.name)).toEqual(["pasted-text-2026-11-01-2256.txt"]);
    expect(readFileSync(message.attachments![0]!.path, "utf8")).toBe(log);
    // A thread with no words is named by its file.
    expect(message.subject).toBe("pasted-text-2026-11-01-2256.txt");
    // The agent's turn is the usual Attached line, and no words before it.
    const [command] = await poll(server, "ses-pi", "pi", billing);
    expect(command!.body).toBe(`Attached: pasted-text-2026-11-01-2256.txt (${message.attachments![0]!.path})`);
  });

  test("the dotenv family, path separators and control characters are refused, and nothing is kept", async () => {
    const { server, dataDir } = await setup();
    for (const name of [".env", "prod.env", ".env.local", "a/b.txt", "..", "x\ny.txt", "x\u0085y.txt", "x\u2028y.txt", "evil\u202egnp.txt"]) {
      const response = await upload(server, name, "SECRET=1");
      expect(response.status).toBe(422);
      expect(((await response.json()) as { code: string }).code).toBe("upload_refused");
    }
    expect(((await (await upload(server, ".env", "SECRET=1")).json()) as { error: string }).error).toBe("Not attached: .env files often hold secrets.");
    expect(existsSync(join(dataDir, "inbox", "uploads", "pending"))).toBe(false);
    const stale = await fetch(`${base(server)}/api/inbox/uploads?name=a.txt&serverSession=other`, { method: "POST", body: "x" });
    expect(stale.status).toBe(409);
  });
});

describe("drafts", () => {
  test("welcome: Begin can keep only setup, and turning off the coordinator chip discards it", async () => {
    const { server } = await setup(undefined, undefined, true);
    const url = `/api/inbox/drafts/${inboxId("drf")}`;
    const welcome = { folded: true, instructions: "Keep this private.", workers: [], cloud: { providers: ["boat"], rule: "Long tests." } };
    const first = await post(server, url, { body: "", coordinator: true, coordinator_welcome: welcome, base: null });
    expect(first.status).toBe(200);
    const list = await (await fetch(`${base(server)}/api/inbox/drafts`)).json() as { drafts: InboxDraft[] };
    expect(list.drafts[0]?.coordinator_welcome).toEqual(welcome);
    expect(JSON.stringify(server.store.changesSince(0))).not.toContain("Keep this private.");
    const ordinary = await post(server, url, { body: "Start a normal thread.", coordinator_welcome: welcome, base: list.drafts[0]!.updated_at });
    expect(((await ordinary.json()) as { draft: InboxDraft }).draft.coordinator_welcome).toBeUndefined();
  });

  test("save with compare-and-set, list with their chip, delete; sending from one deletes it", async () => {
    const { server, billing } = await setup();
    const id = inboxId("drf");
    const notes = ((await (await upload(server, "notes.md", "draft notes")).json()) as { upload: InboxUpload }).upload;
    const created = await post(server, `/api/inbox/drafts/${id}`, { body: "Rename Quiet to Done?", to: null, project: { id: null, root: billing, name: "billing" }, files: [notes.upload_id], base: null });
    expect(created.status).toBe(200);
    const draft = ((await created.json()) as { draft: InboxDraft & { status: string } }).draft;
    expect(draft).toMatchObject({ id, body: "Rename Quiet to Done?", status: "none", files: [{ upload_id: notes.upload_id, name: "notes.md" }] });

    // A second create, or a save from a stale read, is refused with the newer draft.
    const conflict = await post(server, `/api/inbox/drafts/${id}`, { body: "other tab", base: null });
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { code: string; draft: InboxDraft }).draft.body).toBe("Rename Quiet to Done?");

    await poll(server, "ses-pi", "pi", billing);
    const addressed = await post(server, `/api/inbox/drafts/${id}`, {
      body: "Rename Quiet to Done?",
      to: { host: "pi", session: "ses-pi", project_root: billing, project_name: "billing", started_at: null },
      files: [notes.upload_id],
      base: draft.updated_at,
    });
    const saved = ((await addressed.json()) as { draft: InboxDraft & { status: string } }).draft;
    expect(saved.status).toBe("live");
    const ended = inboxId("drf");
    await post(server, `/api/inbox/drafts/${ended}`, { body: "For a session that is gone", to: { host: "claude-code", session: "ses-gone" }, base: null });
    const list = ((await (await fetch(`${base(server)}/api/inbox/drafts`)).json()) as { drafts: (InboxDraft & { status: string })[] }).drafts;
    expect(new Map(list.map((d) => [d.id, d.status]))).toEqual(new Map([[id, "live"], [ended, "ended"]]));

    // Drafts never enter the event log (agents, phones, search read it).
    expect(JSON.stringify(server.store.changesSince(0))).not.toContain("Rename Quiet");

    const sent = await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: saved.body, idempotency_key: "c1", uploads: [notes.upload_id], draft_id: id });
    expect(sent.status).toBe(200);
    const after = ((await (await fetch(`${base(server)}/api/inbox/drafts`)).json()) as { drafts: InboxDraft[] }).drafts;
    expect(after.map((d) => d.id)).toEqual([ended]);
    expect(((await (await post(server, `/api/inbox/drafts/${ended}/delete`, {})).json()) as { deleted: boolean }).deleted).toBe(true);
    expect(((await (await fetch(`${base(server)}/api/inbox/drafts`)).json()) as { drafts: InboxDraft[] }).drafts).toEqual([]);
  });

  test("one whose Send went is no draft: not listed, and saved with other words it is a draft again", async () => {
    const { server, billing } = await setup();
    await poll(server, "ses-pi", "pi", billing);
    const url = `/api/inbox/drafts/${inboxId("drf")}`;
    const listed = async () => ((await (await fetch(`${base(server)}/api/inbox/drafts`)).json()) as { drafts: InboxDraft[] }).drafts.map((d) => [d.body, d.send?.key]);
    expect((await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "Split the export.", idempotency_key: "s1" })).status).toBe(200);
    // The answer got lost: the window keeps the words, with the key they went under.
    expect((await post(server, url, { body: "Split the export.", send: { key: "s1", to: "ses-pi" }, base: null })).status).toBe(200);
    expect(await listed()).toEqual([]);
    expect((await post(server, url, { body: "Split the export by month.", send: { key: "s2", to: "ses-pi" }, base: null })).status).toBe(200);
    expect(await listed()).toEqual([["Split the export by month.", "s2"]]);
  });

  test("one whose Send waits for its linked computer is not listed; ended unsent, it is a draft again, and a new Send", async () => {
    const { server } = await setup();
    let state: "queued" | "delivered" | "refused" = "queued";
    const compose = createInboxCompose({
      store: server.store,
      serverSession: "srv",
      live: { isSessionLive: () => false } as never,
      resolveProject: async () => null as never,
      readBody: async (req) => (await req.json()) as Record<string, unknown>,
      json: (body, status) => Response.json(body, { status: status ?? 200 }),
      heldSend: (key) => (key === "far-1" ? { state } : null),
    });
    const ask = async (path: string, init?: RequestInit) => {
      const url = new URL(`http://127.0.0.1${path}`);
      return (await compose.route(new Request(url, init), url))!;
    };
    await ask(`/api/inbox/drafts/${inboxId("drf")}`, { method: "POST", body: JSON.stringify({ serverSession: "srv", body: "Count the retries.", send: { key: "far-1", to: "ses-far" }, base: null }) });
    const listed = async () => ((await (await ask("/api/inbox/drafts")).json()) as { drafts: InboxDraft[] }).drafts.map((d) => [d.body, d.send]);
    expect(await listed()).toEqual([]);
    state = "delivered";
    expect(await listed()).toEqual([]);
    state = "refused";
    expect(await listed()).toEqual([["Count the retries.", undefined]]);
  });

  test("a draft saved, deleted or sent tells every window's stream (event: drafts, compose); a refused save, a delete of nothing and the phone's stream hear nothing", async () => {
    const { server, billing } = await setup();
    /** The `event: drafts` frames a stream has carried so far. */
    const listen = async (query: string) => {
      const response = await fetch(`${base(server)}/api/inbox/events${query}`);
      const reader = response.body!.getReader();
      let text = "";
      let open = true;
      void (async () => {
        while (open) {
          const { value, done } = await reader.read();
          if (done) break;
          text += new TextDecoder().decode(value);
        }
      })().catch(() => {});
      return {
        frames: () => text.split("\n\n").filter((frame) => frame.includes("event: drafts")).map((frame) => JSON.parse(frame.split("data: ")[1]!) as unknown),
        close: () => {
          open = false;
          void reader.cancel().catch(() => {});
        },
      };
    };
    const windowA = await listen("?window=window-aaaa");
    const phone = await listen("");
    const settle = () => new Promise((done) => setTimeout(done, 100));
    await settle();
    const compose = { compose: true };

    const id = inboxId("drf");
    const created = (await (await post(server, `/api/inbox/drafts/${id}`, { body: "First words", to: null, base: null })).json()) as { draft: InboxDraft };
    await settle();
    expect(windowA.frames()).toEqual([compose]);
    // A stale save is refused and changes nothing; neither does deleting a draft that is not there.
    expect((await post(server, `/api/inbox/drafts/${id}`, { body: "other tab", base: null })).status).toBe(409);
    expect(((await (await post(server, `/api/inbox/drafts/${inboxId("drf")}/delete`, {})).json()) as { deleted: boolean }).deleted).toBe(false);
    await settle();
    expect(windowA.frames()).toEqual([compose]);

    expect(((await (await post(server, `/api/inbox/drafts/${id}/delete`, {})).json()) as { deleted: boolean }).deleted).toBe(true);
    await settle();
    expect(windowA.frames()).toEqual([compose, compose]);

    // Sent from a draft: the draft is gone, and the windows hear it (the new thread's record says nothing of the draft).
    await poll(server, "ses-pi", "pi", billing);
    const again = inboxId("drf");
    await post(server, `/api/inbox/drafts/${again}`, { body: "Send me", to: { host: "pi", session: "ses-pi" }, base: null });
    expect((await post(server, "/api/inbox/messages", { to: { session: "ses-pi" }, body: "Send me", idempotency_key: "c-drafts", draft_id: again })).status).toBe(200);
    await settle();
    expect(windowA.frames()).toEqual([compose, compose, compose, compose]);
    expect(created.draft.id).toBe(id);
    // The phone's door (no window id) never carries drafts.
    expect(phone.frames()).toEqual([]);
    windowA.close();
    phone.close();
  });

  test("a draft naming an upload that is gone is refused", async () => {
    const { server } = await setup();
    const response = await post(server, `/api/inbox/drafts/${inboxId("drf")}`, { body: "x", files: [inboxId("upl")], base: null });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: string }).code).toBe("upload_not_found");
  });
});

describe("the Pi and OpenCode wake (agent-link)", () => {
  test("its poll says where the session works and whether a turn runs, so it is listed before it ever wrote; a thread started for it arrives with the new-thread line", async () => {
    const { server, billing, dataDir } = await setup();
    const connection = new InboxAgentConnection({ dataDir, host: "pi", agentName: "Pi", tools: [] });
    let busy = false;
    const delivered: { text: string; id: string }[] = [];
    const wake = new InboxWake(
      connection,
      "ses-pi",
      { isBusy: () => busy, deliver: async (text, command) => void delivered.push({ text, id: command.id }), notify: () => {}, projectPath: () => billing },
      50,
    );
    wake.start();
    try {
      const listed = async () => (await sessions(server)).projects.find((group) => group.project.root === billing)?.sessions.find((s) => s.session === "ses-pi");
      let entry = await listed();
      for (let i = 0; i < 100 && entry?.busy !== false; i++) {
        await Bun.sleep(50);
        entry = await listed();
      }
      expect(entry).toMatchObject({ host: "pi", busy: false, last_thread: null });
      expect(Date.parse(entry!.started_at)).toBeGreaterThan(0);

      // A turn starts: the next state check posts a `state` event.
      busy = true;
      for (let i = 0; i < 100 && entry?.busy !== true; i++) {
        await Bun.sleep(50);
        entry = await listed();
      }
      expect(entry!.busy).toBe(true);
      busy = false;

      const sent = (await (await post(server, "/api/inbox/messages", { to: { host: "pi", session: "ses-pi" }, body: "Add a retry budget.", idempotency_key: "c1" })).json()) as { message: InboxMessage };
      for (let i = 0; i < 200 && delivered.length === 0; i++) await Bun.sleep(50);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]!.id).toBe(sent.message.id);
      expect(delivered[0]!.text.split("\n")[1]).toBe(INBOX_NEW_THREAD_INSTRUCTION);
      let delivery: unknown = null;
      for (let i = 0; i < 100 && !delivery; i++) {
        delivery = (await thread(server, sent.message.thread_id)).messages[0]!.delivery ?? null;
        if (!delivery) await Bun.sleep(50);
      }
      expect(delivery).toMatchObject({ host: "pi", session: "ses-pi" });
    } finally {
      wake.dispose();
    }
  });
});
