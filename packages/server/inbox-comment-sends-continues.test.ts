/**
 * Comment sends (experimental "persistent-comments") for a session whose
 * conversation went on under a new session id (`continues`,
 * inbox-continuations.ts), through the server's real doors: the comment-sends
 * route, the connection's poll and its `delivered` event. The failures these
 * guard: the continuing session handed the person's words without the comments
 * riding them, then those comments marked delivered all the same; a send
 * waiting alone never handed to the session that continues its recipient, or
 * its `delivered` refused. Every test uses its own temp data dir.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  INBOX_BRIDGE_EVENT_PATH,
  INBOX_BRIDGE_POLL_PATH,
  INBOX_COMMENTS_POLL_FIELD,
  INBOX_CONTINUES_POLL_FIELD,
  INBOX_SESSION_LIVE_MS,
  INBOX_WAKES_META_KEY,
  parseInboxBridgeCommands,
  type InboxReplyCommand,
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

/** An Inbox on a clock the test moves, a thread `ses-old` started, one comment on its message, and `ses-old` gone quiet. */
async function world() {
  let now = 1_000_000;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-sends-continues-")));
  roots.push(root);
  const project = join(root, "ledger");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), sessionsNow: () => now, persistentComments: true });
  servers.push(server);
  const client = new Client({ name: "inbox-sends-continues-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const base = `http://127.0.0.1:${server.port}`;
  const asked = (
    await client.callTool({
      name: "send_message",
      arguments: { body: "The plan: ship on Friday, all stores at once.", project_path: project, agent_session: "ses-old", agent_host: "claude-code", agent_name: "Claude Code" },
      _meta: { [INBOX_WAKES_META_KEY]: true },
    })
  ).structuredContent as { message_id: string; thread_id: string };
  const bridge = (path: string, body: unknown) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` }, body: JSON.stringify(body) });
  const poll = async (session: string, continues?: string[]) => {
    const response = await bridge(INBOX_BRIDGE_POLL_PATH, { session, host: "claude-code", project_path: project, waitMs: 0, tags: true, [INBOX_COMMENTS_POLL_FIELD]: true, ...(continues ? { [INBOX_CONTINUES_POLL_FIELD]: continues } : {}) });
    expect(response.status).toBe(200);
    return parseInboxBridgeCommands(await response.text());
  };
  const delivered = (session: string, command: InboxReplyCommand) =>
    bridge(INBOX_BRIDGE_EVENT_PATH, { session, host: "claude-code", type: "delivered", id: command.id, ...(command.comments ? { sends: command.comments.sends } : {}) });
  const comment = async (id: string, mentions?: string[]) => {
    const annotation = { id, blockId: "block-1", startOffset: 0, endOffset: 18, type: "COMMENT", text: "One store first.", originalText: "all stores at once", createdA: 1, ...(mentions ? { mentions } : {}) };
    expect((await fetch(`${base}/api/inbox/messages/${asked.message_id}/annotations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ annotation }) })).status).toBe(200);
  };
  await comment("c-1");
  const press = async (body: Record<string, unknown>) => {
    const response = await fetch(`${base}/api/inbox/threads/${asked.thread_id}/comment-sends`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idempotency_key: "k-1", ...body }) });
    expect(response.status).toBe(200);
    return ((await response.json()) as { sends: { id: string }[] }).sends;
  };
  // ses-old polled once, then went quiet past its grace: ses-new continues it.
  expect(await poll("ses-old")).toEqual([]);
  now += INBOX_ASKER_RESTART_GRACE_MS + INBOX_SESSION_LIVE_MS + 1;
  return { server, poll, delivered, press, comment, client, project };
}

test("a Finish round with words: the session that continues the recipient gets the comments with the words, and delivered settles them", async () => {
  const { server, poll, delivered, press } = await world();
  const [send] = await press({ mode: "round", words: "Two changes before Friday." });
  const commands = await poll("ses-new", ["ses-old"]);
  expect(commands).toHaveLength(1);
  // The comments ride the person's words, as they would for ses-old itself.
  expect(commands[0]!.comments?.sends).toEqual([send!.id]);
  expect(commands[0]!.body).toContain("One store first.");
  expect((await delivered("ses-new", commands[0]!)).status).toBe(200);
  expect(server.store.commentSend(send!.id)!.delivery).toMatchObject({ state: "delivered", session: "ses-old" });
  expect(await poll("ses-new", ["ses-old"])).toEqual([]);
});

test("a send waiting alone goes to the session that continues its recipient, and its delivered settles it", async () => {
  const { server, poll, delivered, press } = await world();
  const [send] = await press({ mode: "now", comment_ids: ["c-1"] });
  const commands = await poll("ses-new", ["ses-old"]);
  expect(commands.map((command) => command.id)).toEqual([send!.id]);
  expect((await delivered("ses-new", commands[0]!)).status).toBe(200);
  expect(server.store.commentSend(send!.id)!.delivery).toMatchObject({ state: "delivered", session: "ses-old" });
  expect(await poll("ses-new", ["ses-old"])).toEqual([]);
});

test("a send to the session continued that tags the one continuing it goes once, as its recipient's, and delivered settles both", async () => {
  const { server, poll, delivered, press, comment } = await world();
  // ses-new polls (live, taking tags), then the person tags it on a comment of ses-old's message.
  expect(await poll("ses-new", ["ses-old"])).toEqual([]);
  await comment("c-2", ["ses-new"]);
  const [send] = await press({ mode: "now", comment_ids: ["c-2"] });
  expect(server.store.commentSend(send!.id)!.tags?.map((tag) => tag.session)).toEqual(["ses-new"]);
  const commands = await poll("ses-new", ["ses-old"]);
  expect(commands.map((command) => [command.id, command.tagged ?? null])).toEqual([[send!.id, null]]);
  expect((await delivered("ses-new", commands[0]!)).status).toBe(200);
  const settled = server.store.commentSend(send!.id)!;
  expect([settled.delivery?.session, settled.tags?.[0]?.delivery?.session]).toEqual(["ses-old", "ses-new"]);
  expect(await poll("ses-new", ["ses-old"])).toEqual([]);
});

test("together: two sends to the session continued, the newer tagging the one continuing it, go once, in their recipient's command", async () => {
  const { server, poll, delivered, press, comment, client, project } = await world();
  expect(await poll("ses-new", ["ses-old"])).toEqual([]);
  // ses-new has a reply of its own waiting, in a thread of its own.
  const own = (await client.callTool({ name: "send_message", arguments: { body: "Mine.", project_path: project, agent_session: "ses-new", agent_host: "claude-code", agent_name: "Claude Code" }, _meta: { [INBOX_WAKES_META_KEY]: true } })).structuredContent as { message_id: string };
  const [s1] = await press({ mode: "now", comment_ids: ["c-1"] });
  await comment("c-2", ["ses-new"]);
  const [s2] = await press({ mode: "now", comment_ids: ["c-2"], idempotency_key: "k-2" });
  server.store.sendReply(own.message_id, { words: "Yes.", idempotency_key: "kx" });
  const commands = await poll("ses-new", ["ses-old"]);
  expect(commands.filter((command) => command.comments).map((command) => [command.id, command.comments!.sends, command.tagged ?? null])).toEqual([[s1!.id, [s1!.id, s2!.id], null]]);
  for (const command of commands) expect((await delivered("ses-new", command)).status).toBe(200);
  expect(await poll("ses-new", ["ses-old"])).toEqual([]);
});
