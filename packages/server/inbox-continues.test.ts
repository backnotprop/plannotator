/**
 * A reply after the conversation moved to a new session id, through the
 * server's real doors: the reply route, the connection's poll (`continues`)
 * and its `delivered` event, and the list row. The failures these guard: the
 * person's reply waiting for good on a session id that will never poll again
 * until the agent writes in the thread; the reply handed again after it was
 * delivered; a `delivered` from the continuing session refused; the row
 * saying "Session ended" while its conversation goes on; the wake's words
 * changing because another session id took it. Every test uses its own temp
 * data dir.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxListRow, InboxThread } from "@plannotator/core/inbox-types";
import { inboxId } from "@plannotator/core/inbox-types";
import {
  INBOX_BRIDGE_EVENT_PATH,
  INBOX_BRIDGE_POLL_PATH,
  INBOX_CONTINUES_POLL_FIELD,
  INBOX_HANDED_OVER_POLL_FIELD,
  INBOX_SESSION_LIVE_MS,
  INBOX_WAKES_META_KEY,
  inboxWakeText,
  parseInboxBridgeCommands,
} from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";
import { INBOX_ASKER_RESTART_GRACE_MS } from "./inbox-sessions";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** An Inbox on a clock the test moves, and a thread a waking session started. */
async function world() {
  let now = 1_000_000;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-continues-")));
  roots.push(root);
  const project = join(root, "ledger");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), sessionsNow: () => now });
  servers.push(server);
  const client = new Client({ name: "inbox-continues-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const base = `http://127.0.0.1:${server.port}`;
  const asked = (
    await client.callTool({
      name: "send_message",
      arguments: { body: "Which runner should the nightly use?", project_path: project, agent_session: "ses-old", agent_host: "claude-code", agent_name: "Claude Code" },
      _meta: { [INBOX_WAKES_META_KEY]: true },
    })
  ).structuredContent as { message_id: string; thread_id: string };
  const bridge = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify(body) });
  const poll = async (session: string, continues?: string[], handedOver?: string[]) => {
    const response = await bridge(INBOX_BRIDGE_POLL_PATH, {
      session,
      host: "claude-code",
      project_path: project,
      waitMs: 0,
      ...(continues ? { [INBOX_CONTINUES_POLL_FIELD]: continues } : {}),
      ...(handedOver ? { [INBOX_HANDED_OVER_POLL_FIELD]: handedOver } : {}),
    });
    expect(response.status).toBe(200);
    return parseInboxBridgeCommands(await response.text());
  };
  let key = 0;
  const personReplies = async (words: string) => {
    const response = await fetch(`${base}/api/inbox/messages/${asked.message_id}/reply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, idempotency_key: `k${(key += 1)}`, words }),
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { reply: { id: string } }).reply;
  };
  const thread = async () => ((await (await fetch(`${base}/api/inbox/threads/${asked.thread_id}`)).json()) as { thread: InboxThread }).thread;
  const postStart = async (session: string, host?: string) =>
    fetch(`${base}/api/inbox/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, to: { session, ...(host ? { host } : {}) }, body: "Start the release checks.", idempotency_key: `new-${(key += 1)}` }),
    });
  const personStarts = async (session: string) => {
    const response = await postStart(session);
    expect(response.status, await response.clone().text()).toBe(200);
    return (await response.json()) as { thread_id: string; message: { id: string } };
  };
  const saveDraft = async (session: string) => {
    const response = await fetch(`${base}/api/inbox/drafts/${inboxId("drf")}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession, to: { host: "claude-code", session }, body: "Draft", base: null }),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as { draft: { status: string } };
  };
  const row = async () => {
    const list = (await (await fetch(`${base}/api/inbox/threads?archived=exclude`)).json()) as { sections: { id: string; threads: InboxListRow[] }[] };
    return list.sections.flatMap((section) => section.threads).find((r) => r.thread_id === asked.thread_id)!;
  };
  return { store: server.store, asked, base, bridge, poll, personReplies, postStart, personStarts, saveDraft, thread, row, pass: (ms: number) => void (now += ms) };
}

const GONE_MS = INBOX_ASKER_RESTART_GRACE_MS + INBOX_SESSION_LIVE_MS + 1;

describe("a reply after the conversation moved to a new session id", () => {
  test("a new thread addressed to the continued session reaches its live continuation", async () => {
    const { bridge, poll, postStart, personStarts, saveDraft, pass } = await world();
    await poll("ses-old");
    pass(GONE_MS);
    await poll("ses-new", ["ses-old"]);
    // A draft's status is about the session it names: the window offers only
    // live sessions as To, so a draft to the old id still reads as ended.
    expect((await saveDraft("ses-old")).draft.status).toBe("ended");
    expect((await postStart("ses-old", "pi")).status).toBe(409);
    const sent = await personStarts("ses-old");
    const commands = await poll("ses-new", ["ses-old"]);
    expect(commands).toMatchObject([{ type: "message", id: sent.message.id, thread_id: sent.thread_id, new_thread: true }]);
    expect((await bridge(INBOX_BRIDGE_EVENT_PATH, { session: "ses-new", host: "claude-code", type: "delivered", id: sent.message.id })).status).toBe(200);
    expect(await poll("ses-new", ["ses-old"])).toEqual([]);
    pass(GONE_MS);
    expect((await postStart("ses-old")).status).toBe(409);
    expect((await saveDraft("ses-old")).draft.status).toBe("ended");
  });

  test("a conversation the host handed over gets the person's new thread and reply once, while its old id still polls (#4208)", async () => {
    const { bridge, poll, personReplies, personStarts, thread } = await world();
    await poll("ses-old");
    await poll("ses-new", ["ses-old"], ["ses-old"]);
    const sent = await personStarts("ses-old");
    const reply = await personReplies("Use the ARM runner.");
    expect(await poll("ses-old")).toEqual([]);
    const commands = await poll("ses-new", ["ses-old"], ["ses-old"]);
    expect(commands.map((command) => [command.type, command.id])).toEqual([
      ["message", sent.message.id],
      ["reply", reply.id],
    ]);
    // The same words the old session would get: no redirect line.
    expect(commands.every((command) => command.redirected_from === undefined)).toBe(true);
    for (const id of [sent.message.id, reply.id]) {
      expect((await bridge(INBOX_BRIDGE_EVENT_PATH, { session: "ses-new", host: "claude-code", type: "delivered", id })).status).toBe(200);
    }
    expect((await thread()).messages.at(-1)?.delivery).toMatchObject({ state: "delivered", session: "ses-old" });
    expect(await poll("ses-new", ["ses-old"], ["ses-old"])).toEqual([]);
    expect(await poll("ses-old")).toEqual([]);
  });

  test("a word under the new id on a Board card given to the old one is its agent's own; another agent's is not", async () => {
    const { store, poll, personStarts, pass } = await world();
    await poll("ses-old");
    const { thread_id } = await personStarts("ses-old");
    const { id } = store.createCard({ project_id: store.message(thread_id)!.project_id, by: { kind: "person" }, title: "Release checks", column: "todo" }).card;
    store.sendCard(id, { thread_id });
    pass(GONE_MS);
    await poll("ses-new", ["ses-old"]);
    await poll("ses-other");
    const says = (session: string) => {
      store.updateCard(id, { by: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, say: "On it" });
      return store.card(id)!.sent!.spoken;
    };
    expect([says("ses-other"), says("ses-new")]).toEqual([false, true]);
  });

  test("a live old session keeps its new thread even if another session claims it", async () => {
    const { poll, personStarts } = await world();
    await poll("ses-old");
    await poll("ses-new", ["ses-old"]);
    const sent = await personStarts("ses-old");
    expect(await poll("ses-new", ["ses-old"])).toEqual([]);
    expect((await poll("ses-old")).map((command) => command.id)).toEqual([sent.message.id]);
  });

  test("the continuing session is handed it without writing in the thread first, with the words the old session would get, and once", async () => {
    const { asked, bridge, poll, personReplies, thread, row, pass } = await world();
    expect(await poll("ses-old")).toEqual([]);
    pass(GONE_MS);
    expect((await row()).session_ended).toBe(true);
    const reply = await personReplies("Use the ARM runner.");

    // A session that does not say it continues the old one gets nothing.
    expect(await poll("ses-other")).toEqual([]);
    const commands = await poll("ses-new", ["ses-old"]);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ type: "reply", id: reply.id, thread_id: asked.thread_id, reply_to: asked.message_id });
    // Not a reply moved to another session: the conversation is the same one.
    expect(commands[0]!.redirected_from).toBeUndefined();
    expect(commands[0]!.tagged).toBeUndefined();
    expect(inboxWakeText(commands[0]!)).toContain("Use the ARM runner.");
    // The thread's conversation goes on: the row no longer says it ended.
    expect((await row()).session_ended).toBeUndefined();

    const delivered = await bridge(INBOX_BRIDGE_EVENT_PATH, { session: "ses-new", host: "claude-code", type: "delivered", id: reply.id });
    expect(delivered.status).toBe(200);
    expect((await thread()).messages.at(-1)?.delivery).toMatchObject({ state: "delivered", host: "claude-code" });
    expect(await poll("ses-new", ["ses-old"])).toEqual([]);
    // A session that names nothing still may not acknowledge another session's reply.
    const next = await personReplies("And keep x86 for the release build.");
    const wrong = await bridge(INBOX_BRIDGE_EVENT_PATH, { session: "ses-other", host: "claude-code", type: "delivered", id: next.id });
    expect(wrong.status).toBe(422);
    expect((await poll("ses-new", ["ses-old"])).map((command) => command.id)).toEqual([next.id]);
  });

  test("the old session still polling keeps its replies: the branch gets nothing until it is gone", async () => {
    const { bridge, poll, personReplies, pass } = await world();
    await poll("ses-old");
    const reply = await personReplies("Use the ARM runner.");
    expect(await poll("ses-new", ["ses-old"])).toEqual([]);
    // The branch may not take it either.
    const early = await bridge(INBOX_BRIDGE_EVENT_PATH, { session: "ses-new", host: "claude-code", type: "delivered", id: reply.id });
    expect(early.status).toBe(422);
    expect((await poll("ses-old")).map((command) => command.id)).toEqual([reply.id]);

    pass(INBOX_SESSION_LIVE_MS + 1);
    expect((await poll("ses-new", ["ses-old"])).map((command) => command.id)).toEqual([reply.id]);
  });

  test("the old session's checklist reads as ended, and Tidy asks nobody about it, while its replies go to the continuing session (#4271)", async () => {
    const { store, asked, base, poll, personReplies, pass } = await world();
    const plan = (session: string) =>
      store.setThreadSteps({ thread_id: asked.thread_id, agent: { kind: "agent", host: "claude-code", session, name: "Claude Code" }, steps: [{ step: "Move the nightly", status: "doing" }] });
    const presence = async () => {
      const read = (await (await fetch(`${base}/api/inbox/threads/${asked.thread_id}/steps`)).json()) as { steps: { agent: { session: string }; presence: string }[] };
      return Object.fromEntries(read.steps.map((list) => [list.agent.session, list.presence]));
    };
    await poll("ses-old");
    plan("ses-old");
    // Both still poll (a fork): each list is its own session's.
    await poll("ses-new", ["ses-old"]);
    plan("ses-new");
    expect(await presence()).toEqual({ "ses-old": "working", "ses-new": "working" });

    pass(GONE_MS);
    await poll("ses-new", ["ses-old"]);
    expect(await presence()).toEqual({ "ses-old": "ended", "ses-new": "working" });
    // The continuing session cannot change that list, so an ask about it would only be noise there.
    const tidy = (await (await fetch(`${base}/api/inbox/tidy`)).json()) as { agents: unknown[] };
    expect(tidy.agents).toEqual([]);

    const reply = await personReplies("Use the ARM runner.");
    expect((await poll("ses-new", ["ses-old"])).map((command) => command.id)).toEqual([reply.id]);
  });
});
