/**
 * `words_length` on a wake (inbox-person-words.ts): where the person's own words end in the body, so the Claude Code
 * mod runs a slash command from those words alone (apps/hook/hooks/mod/inbox-commands.ts). Proved through a running
 * Inbox (temp data dir, loopback): the person's reply, the connection's poll. The Inbox only adds its own lines after
 * the person's words; whatever it adds, the words are still the body's start.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { INBOX_BUILTIN_SKILL_ROOT } from "@plannotator/core/inbox-review";
import { composeInboxSkillsBlock, inboxBuiltinSkillContent } from "@plannotator/core/inbox-skills-compose";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { INBOX_MESSAGE_SKILL_AUDIENCE } from "@plannotator/core/skill-reference-block";
import type { SkillCatalogEntry } from "@plannotator/core/skill-references-render";
import { SWARM_SKILL, swarmJoinLine } from "@plannotator/core/swarm-skill";
import { INBOX_BRIDGE_POLL_PATH, INBOX_WAKES_META_KEY, parseInboxBridgeCommands, type InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { startInboxServer, type InboxServer } from "./inbox";
import { personWordsLength } from "./inbox-person-words";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];
const experimental = process.env.PLANNOTATOR_EXPERIMENTAL;

afterEach(async () => {
  if (experimental === undefined) delete process.env.PLANNOTATOR_EXPERIMENTAL;
  else process.env.PLANNOTATOR_EXPERIMENTAL = experimental;
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const OWNER = "cc-owner";
const OTHER = "cc-other";
const WORDS = "/grill-me the plan for the pricing page";

async function world(options: { setAsideDelayMs?: number } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-person-words-")));
  roots.push(root);
  const project = join(root, "harbor");
  const other = join(root, "docs");
  mkdirSync(project, { recursive: true });
  mkdirSync(other, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), ...options });
  servers.push(server);
  const client = new Client({ name: "inbox-person-words-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const base = `http://127.0.0.1:${server.port}`;
  const poll = async (session: string, folder = project): Promise<InboxReplyCommand[]> => {
    const response = await fetch(`${base}${INBOX_BRIDGE_POLL_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.token}` },
      body: JSON.stringify({ session, host: "claude-code", project_path: folder, waitMs: 0, tags: true }),
    });
    expect(response.status).toBe(200);
    return parseInboxBridgeCommands(await response.text());
  };
  const post = async (path: string, body: Record<string, unknown>) => {
    const response = await fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
    expect(response.status).toBe(200);
    return (await response.json()) as Record<string, unknown>;
  };
  const result = await client.callTool({
    name: "send_message",
    arguments: { body: "Which page first?", project_path: project, agent_session: OWNER, agent_host: "claude-code", agent_name: "Claude Code" },
    _meta: { [INBOX_WAKES_META_KEY]: true },
  });
  const asked = result.structuredContent as { message_id: string; thread_id: string };
  await poll(OWNER);
  await poll(OTHER, other);
  const reply = (words: string, extra: Record<string, unknown> = {}) =>
    post(`/api/inbox/messages/${asked.message_id}/reply`, { idempotency_key: `k-${Math.random()}`, words, ...extra }).then((r) => r.reply as { id: string });
  return { server, project, other, asked, poll, post, reply };
}

/** The person's words as the connection reads them: the body's start, `words_length` long. */
const wordsOf = (command: InboxReplyCommand | undefined) => (command && typeof command.words_length === "number" ? command.body.slice(0, command.words_length) : null);

// Catches: a slash command in a plain reply to the thread's owner never running (no `words_length` on the owner's wake).
test("the owner's wake says where the person's words end", async () => {
  const w = await world();
  const sent = await w.reply(WORDS);
  const command = (await w.poll(OWNER)).find((c) => c.id === sent.id);
  expect(wordsOf(command)).toBe(WORDS);
});

// Catches: a slash command in a reply that tags another session never running there (the tag path's wake).
test("a tagged session's wake says where the person's words end", async () => {
  const w = await world();
  const sent = await w.reply(WORDS, { tags: [{ host: "claude-code", session: OTHER, label: "Claude Code (docs)" }] });
  const command = (await w.poll(OTHER, w.other)).find((c) => c.id === sent.id);
  expect(command?.tagged).toBeDefined();
  expect(wordsOf(command)).toBe(WORDS);
});

// Catches: the step notice the Inbox adds under the words turning them into the command's arguments, or dropping the
// field because the body grew.
test("a step notice added under the words leaves them where they were", async () => {
  const w = await world();
  const agent = { kind: "agent" as const, host: "claude-code", session: OWNER, name: "Claude Code" };
  w.server.store.setThreadSteps({ thread_id: w.asked.thread_id, agent, steps: [{ step: "Draft", status: "doing" }] });
  w.server.store.setThreadSteps({ thread_id: w.asked.thread_id, agent, steps: [{ step: "Draft", status: "done" }], correction: { by: "Coordinator", why: "It shipped." } });
  const sent = await w.reply(WORDS);
  const command = (await w.poll(OWNER)).find((c) => c.id === sent.id)!;
  expect(command.body).toContain("It shipped.");
  expect(wordsOf(command)).toBe(WORDS);
});

// Catches: a swarm's join line under the words reaching the command's arguments.
test("a swarm's join line added under the words leaves them where they were", async () => {
  process.env.PLANNOTATOR_EXPERIMENTAL = "swarm";
  const w = await world();
  const ref = { name: SWARM_SKILL.name, root: INBOX_BUILTIN_SKILL_ROOT, humanOnly: true } as SkillCatalogEntry;
  const block = composeInboxSkillsBlock([ref], new Map([[SWARM_SKILL.name, inboxBuiltinSkillContent(ref, false)!]]), INBOX_MESSAGE_SKILL_AUDIENCE);
  const words = `Add per-berth pricing. /swarm\n\n${block}`;
  const project = w.server.store.ensureProject({ name: "harbor", root: w.project });
  const root = w.server.store.startPersonThread({ project_id: project.id, body: words, idempotency_key: "k-swarm", to: { host: "claude-code", session: OWNER } }).message;
  const command = (await w.poll(OWNER)).find((c) => c.id === root.id)!;
  expect(command.body.endsWith(swarmJoinLine(root.id))).toBe(true);
  expect(wordsOf(command)).toBe(words);
});

// Catches: the person's 👍 (a wake the Inbox words itself) being read as their words, so a body that starts with `/`
// would run a command.
test("a 👍 says no words", async () => {
  const w = await world({ setAsideDelayMs: 50 });
  await w.post(`/api/inbox/messages/${w.asked.message_id}/ack`, {});
  await new Promise((r) => setTimeout(r, 200));
  const command = (await w.poll(OWNER)).find((c) => c.ack_of);
  expect(command).toBeDefined();
  expect(command!.words_length).toBeUndefined();
});

const person = { kind: "person" } as InboxMessage["author"];
const message = (extra: Partial<InboxMessage>): InboxMessage => ({ id: "msg_1", thread_id: "msg_0", author: person, body: WORDS, ...extra }) as InboxMessage;
const wake = (extra: Partial<InboxReplyCommand> = {}): InboxReplyCommand => ({ type: "reply", id: "msg_1", thread_id: "msg_0", reply_to: "msg_0", subject: null, body: `${WORDS}\n\nadded`, url: "", ...extra });

// Catches: one of the Inbox's own notes (written in the person's name or not) being read as the person's words.
test("the Inbox's own notes, an agent's words and a body that does not start with the words say no words", () => {
  expect(personWordsLength(message({}), wake())).toBe(WORDS.length);
  const none: [string, InboxMessage, InboxReplyCommand][] = [
    ["an agent's message", message({ author: { kind: "agent", host: "claude-code", session: "s" } as InboxMessage["author"] }), wake()],
    ["a coordinator's message", message({ coordinator_note: { kind: "tell" } } as Partial<InboxMessage>), wake()],
    ["Ship's note", message({ ship_note: {} } as Partial<InboxMessage>), wake()],
    ["a Tidy", message({}), wake({ tidy: true })],
    ["a 👍", message({}), wake({ ack_of: "msg_0" })],
    ["moved questions", message({}), wake({ moved: true })],
    ["a notice", message({}), wake({ notice: "Ghost thread" } as Partial<InboxReplyCommand>)],
    ["a hand-off notice", message({}), wake({ handed_away: { to: "Pi" } })],
    ["the Inbox's own note", message({}), wake({ note: true } as Partial<InboxReplyCommand>)],
    ["no words", message({ body: "  " }), wake({ body: "  \n\nadded" })],
    ["words not at the start", message({}), wake({ body: `before\n\n${WORDS}` })],
  ];
  for (const [what, reply, command] of none) expect([what, personWordsLength(reply, command)]).toEqual([what, undefined]);
});
