/**
 * An agent's `resolve_message` as Done, through a running Inbox (temp data dir, loopback). The failures this guards:
 * a thread leaving the list before the person read what is new in it, one closed over a question or over another
 * agent's work, and one that does not come back.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { inboxAgentDoneStands, type InboxAgentDoneEntry } from "../core/inbox-done";
import { inboxRowInDone, type InboxListRow, type InboxListSection } from "@plannotator/core/inbox-types";
import { INBOX_BRIDGE_POLL_PATH, INBOX_DONE_WAKE_LINE, inboxWakeText, parseInboxBridgeCommands } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { startInboxServer, type InboxServer } from "./inbox";
import { agentDone } from "./inbox-agent-done";
import { doneRowDecorator } from "./inbox-done-row";

const roots: string[] = [];
const servers: InboxServer[] = [];
const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const scratch = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-agent-done-")));
  roots.push(root);
  return root;
};

async function open(root: string) {
  const project = join(root, "docs");
  mkdirSync(project, { recursive: true });
  const server = await startInboxServer({ dataDir: join(root, "data"), binaryPath: null });
  servers.push(server);
  const client = new Client({ name: "inbox-agent-done-test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.port}/mcp`)));
  clients.push(client);
  const call = async (name: string, args: Record<string, unknown>) => {
    await Bun.sleep(3);
    return (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[]; structuredContent: { thread_id: string; message_id: string; done?: boolean } };
  };
  const post = async (path: string, body: Record<string, unknown> = {}) => {
    await Bun.sleep(3);
    const answer = await fetch(`http://127.0.0.1:${server.port}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serverSession: server.serverSession, ...body }) });
    expect([path, answer.status]).toEqual([path, 200]);
  };
  const row = async (id: string): Promise<InboxListRow> =>
    ((await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads?archived=include`)).json()) as { sections: InboxListSection[] }).sections.flatMap((s) => s.threads).find((r) => r.thread_id === id)!;
  return {
    server,
    row,
    post,
    call,
    inDone: async (id: string) => inboxRowInDone(await row(id)),
    say: async (body: string, session = "ses_a", extra: Record<string, unknown> = {}) =>
      (await call("send_message", { project_path: project, agent_session: session, agent_name: session === "ses_a" ? "Claude Code" : "Codex", body, ...extra })).structuredContent,
    done: async (id: string, session = "ses_a", extra: Record<string, unknown> = {}) => {
      const answer = await call("resolve_message", { message_id: id, agent_session: session, ...extra });
      return { moved: answer.structuredContent?.done, text: answer.content[0]!.text };
    },
    read: (id: string) => post(`/api/inbox/threads/${id}/read`),
    reply: (id: string, words: string) => post(`/api/inbox/messages/${id}/reply`, { idempotency_key: crypto.randomUUID(), words, questions: [] }),
  };
}

const ASK = ":::question\nWhich index?\n\n- [ ] Pagefind\n- [ ] Orama\n:::";

test("the thread stays, new, until the person has read it; the agent's later message is new again and read, Done again; a restart keeps it", async () => {
  const root = scratch();
  let w = await open(root);
  const { thread_id: id } = await w.say("The index is built.");
  expect(await w.done(id)).toMatchObject({ moved: true, text: expect.stringContaining("once they have read") });
  expect(await w.row(id)).toMatchObject({ unread: true, resolved_at: null });
  expect(await w.inDone(id)).toBe(false);
  await w.read(id);
  expect(await w.inDone(id)).toBe(true);

  await w.say("Also: it takes 4 s now.", "ses_a", { reply_to: id });
  expect([(await w.row(id)).unread, await w.inDone(id)]).toEqual([true, false]);
  await w.read(id);
  expect(await w.inDone(id)).toBe(true);

  await clients.pop()!.close();
  servers.pop()!.stop();
  w = await open(root);
  expect(await w.inDone(id)).toBe(true);
}, 30_000);

test("the person writing, a new question of the agent's and resolved: false each bring it back, and its next message does not end it", async () => {
  const w = await open(scratch());
  const ended = async () => {
    const { thread_id: id } = await w.say("The index is built.");
    await w.done(id);
    await w.read(id);
    expect(await w.inDone(id)).toBe(true);
    return id;
  };
  const replied = await ended();
  await w.reply(replied, "One more thing.");
  await w.call("read_thread", { thread_id: replied, agent_session: "ses_a" });
  await w.say("On it.", "ses_a", { reply_to: replied });
  await w.read(replied);
  expect(await w.inDone(replied)).toBe(false);
  expect((await w.done(replied)).moved).toBe(true);
  expect(await w.inDone(replied)).toBe(true);

  const asked = await ended();
  await w.say(ASK, "ses_a", { reply_to: asked });
  expect(await w.inDone(asked)).toBe(false);

  const reopened = await ended();
  await w.done(reopened, "ses_a", { resolved: false });
  expect(await w.inDone(reopened)).toBe(false);
}, 30_000);

test("an open question holds it, the agent's own or another's, and the answer names it; taken back, it moves", async () => {
  const w = await open(scratch());
  const first = await w.say(ASK);
  const id = first.thread_id;
  const refused = await w.done(id);
  expect(refused.moved).toBe(false);
  const key = /(msg_\w+\/\S+) is still open/.exec(refused.text)![1]!;
  expect(refused.text).toBe(`Not moved: ${key} is still open. If it is settled, take it back with supersedes.`);
  expect((await w.row(id)).questions.open).toBe(1);

  expect((await w.done(id, "ses_b")).text).toBe(`Not moved: ${key} (asked by Claude Code) is still open.`);

  await w.say("Pagefind it is: the other one cannot do our tables.", "ses_a", { reply_to: id, supersedes: [key] });
  expect((await w.done(id)).moved).toBe(true);
  await w.read(id);
  expect(await w.inDone(id)).toBe(true);
}, 30_000);

test("the person's Not done wins until an agent writes again", async () => {
  const w = await open(scratch());
  const { thread_id: id } = await w.say("The index is built.");
  await w.done(id);
  await w.read(id);
  await w.post(`/api/inbox/threads/${id}/done`, { done: false, press: "press-0001" });
  expect(await w.inDone(id)).toBe(false);
  expect(await w.done(id)).toEqual({ moved: false, text: expect.stringContaining("took this thread out of Done") });
  expect(await w.inDone(id)).toBe(false);
  await w.say("The last table is in too.", "ses_a", { reply_to: id });
  expect((await w.done(id)).moved).toBe(true);
  await w.read(id);
  expect(await w.inDone(id)).toBe(true);
}, 30_000);

test("moved_to still archives, and the wake of a reply says when to move the thread to Done", async () => {
  const w = await open(scratch());
  const old = (await w.say(ASK)).thread_id;
  const brief = (await w.say(ASK)).thread_id;
  await w.done(old, "ses_a", { moved_to: brief });
  expect((await w.row(old)).resolved_at).not.toBeNull();

  const { thread_id: id } = await w.say("The index is built.", "ses_c");
  await w.reply(id, "Thanks.");
  const poll = await fetch(`http://127.0.0.1:${w.server.port}${INBOX_BRIDGE_POLL_PATH}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${w.server.token}` }, body: JSON.stringify({ session: "ses_c", waitMs: 0 }) });
  const command = parseInboxBridgeCommands(await poll.text())[0]!;
  expect(inboxWakeText(command)).toContain(`\n\n${INBOX_DONE_WAKE_LINE}\n\n`);
  // An Inbox that archives on resolve_message sends no such field.
  const { done_known: _known, ...older } = command;
  expect(inboxWakeText(older)).not.toContain("Done");
}, 30_000);

test("another agent at work holds it: its open steps while it runs, and what it writes or goes on with after", () => {
  const root = scratch();
  let now = Date.now() - 60_000;
  const store = InboxStore.open(root, { now: () => new Date((now += 10)) });
  const project = store.ensureProject({ name: "docs", root }).id;
  const agent = (session: string) => ({ kind: "agent" as const, host: session === "ses_a" ? "claude-code" : "codex", session, name: session === "ses_a" ? "Claude Code" : "Codex" });
  const id = store.sendMessage({ project_id: project, author: agent("ses_a"), body: "The index is built." }).message.id;
  const write = () => store.sendMessage({ project_id: project, author: agent("ses_b"), body: "The page too.", reply_to: id });
  write();
  const steps = (status: "doing" | "done") => store.setThreadSteps({ thread_id: id, agent: agent("ses_b"), steps: [{ step: "The page", status }] } as never);
  const done = (live: boolean) => agentDone(store, id, { session: "ses_a", host: null }, () => live);
  steps("doing");
  expect(done(true)).toEqual({ moved: false, text: "Not moved: Codex is still at work here (1 of its checklist's steps left)." });
  // A linked computer's, landing after the other agent wrote what that computer had not heard.
  expect(agentDone(store, id, { session: "ses_a", host: null }, () => false, store.message(id)!.created_at).moved).toBe(false);
  // One that stopped long ago with a step left holds nothing.
  expect(done(false).moved).toBe(true);
  now = Date.now();
  write();
  expect(store.agentDone(id)).toBeNull();
}, 20_000);

test("a later word of the person's, an agent's question or another session's work voids the mark; its own later message does not", () => {
  const mark = { at: "2026-01-02T00:00:00.000Z", session: "ses_a", host: null };
  const later = "2026-01-03T00:00:00.000Z";
  const entry = (over: Partial<InboxAgentDoneEntry>): InboxAgentDoneEntry => ({ by: "agent", session: "ses_a", at: later, asks: false, ...over });
  expect(inboxAgentDoneStands(mark, null, [entry({})])).toBe(true);
  expect(inboxAgentDoneStands(mark, null, [entry({ by: "person", session: null }), entry({})])).toBe(false);
  expect(inboxAgentDoneStands({ ...mark, session: null }, null, [entry({ by: "person", session: null })])).toBe(false);
  expect(inboxAgentDoneStands(mark, null, [entry({ asks: true })])).toBe(false);
  expect(inboxAgentDoneStands(mark, null, [], [{ session: "ses_b", at: later, left: true }])).toBe(false);
  expect(inboxAgentDoneStands(mark, null, [], [{ session: "ses_b", at: "2026-01-01T00:00:00.000Z", left: true }])).toBe(true);
});

/** A thread of ses_a's, by the store alone; `tagged` waits on ses_b, which its connection wakes. */
function thread() {
  const root = scratch();
  // Every stamp later than the one before, and than an agent's Done.
  const store = InboxStore.open(root, { now: () => (Bun.sleepSync(2), new Date()) });
  const project = store.ensureProject({ name: "docs", root }).id;
  const agent = (session: string) => ({ kind: "agent" as const, host: session === "ses_b" ? "codex" : "claude-code", session, name: session === "ses_b" ? "Codex" : "Claude Code" });
  const say = (session: string, body: string, reply_to?: string) => store.sendMessage({ project_id: project, author: agent(session), body, wakes: true, ...(reply_to ? { reply_to } : {}) }).message.id;
  const id = say("ses_a", "The index is built.");
  const live = new Set(["ses_a", "ses_b"]);
  const reply = (words: string, tagged = false, on = id) =>
    store.sendReply(on, { idempotency_key: crypto.randomUUID(), words, questions: [], ...(tagged ? { tags: [{ host: "codex", session: "ses_b", name: "Codex", wakes: true }] } : {}) }).reply.id;
  const got = (message: string, session: string) => store.recordDelivery(message, { host: agent(session).host, session });
  const done = (session = "ses_a") => {
    Bun.sleepSync(2);
    return agentDone(store, id, { session, host: null }, (one) => live.has(one));
  };
  const inDone = () => {
    store.markRead(id, true);
    return inboxRowInDone(doneRowDecorator([], null, undefined, undefined, undefined, (thread) => store.agentDone(thread))(store.listRow(id)!));
  };
  return { store, id, live, agent, say, reply, got, done, inDone };
}

test("a reply still on its way holds it, also when the agent wrote after it without having got it", () => {
  const w = thread();
  const queued = w.reply("One more thing: the French page too.");
  w.say("ses_a", "All done here.", w.id);
  expect(w.done()).toEqual({ moved: false, text: expect.stringContaining("have not got it yet") });
  expect(w.inDone()).toBe(false);
  w.got(queued, "ses_a");
  expect(w.done().moved).toBe(true);
  expect(w.inDone()).toBe(true);
});

test("a tagged agent holds it until it has got the words and written since, also with nothing written by the other", () => {
  const w = thread();
  const asked = w.reply("Thanks. @Codex, does the French page need it?", true);
  w.got(asked, "ses_a");
  w.say("ses_b", "The French page is up.", w.id);
  expect(w.done()).toEqual({ moved: false, text: "Not moved: the person wrote here and Codex has not got it yet. Leave the thread as it is." });
  const again = w.reply("@Codex, and the German one?", true);
  w.got(asked, "ses_b");
  w.got(again, "ses_a");
  w.got(again, "ses_b");
  expect(w.done()).toEqual({ moved: false, text: "Not moved: the person asked Codex here, and it has not answered yet. Leave the thread as it is." });
  w.say("ses_a", "Done on my side.", w.id);
  expect(w.done().moved).toBe(false);
  expect(w.inDone()).toBe(false);
  w.say("ses_b", "No, it is built from the same file.", w.id);
  expect(w.done().moved).toBe(true);
  expect(w.inDone()).toBe(true);
});

test("the tagged agent's Done does not answer for the one the person wrote to", () => {
  const w = thread();
  const asked = w.reply("Can you both look?", true);
  w.got(asked, "ses_a");
  w.got(asked, "ses_b");
  expect(w.done("ses_b").moved).toBe(false);
  expect(w.inDone()).toBe(false);
});

/** The person's words to ses_b, as a reply to its message or by its tag; ses_a writes after them. */
function toOther(tagged: boolean, received = true) {
  const w = thread();
  const theirs = w.say("ses_b", "The French page is up.", w.id);
  const asked = tagged ? w.reply("@Codex, the German one too.", true) : w.reply("The German one too.", false, theirs);
  if (tagged) w.got(asked, "ses_a");
  if (received) w.got(asked, "ses_b");
  w.say("ses_a", "The index is done.", w.id);
  return { ...w, asked };
}

for (const tagged of [false, true]) {
  const how = tagged ? "tagged" : "replied to";
  test(`an agent the person ${how} holds it while it runs, whoever writes after, until it writes`, () => {
    const w = toOther(tagged);
    expect(w.done()).toEqual({ moved: false, text: "Not moved: the person asked Codex here, and it has not answered yet. Leave the thread as it is." });
    w.say("ses_b", "The German page is up.", w.id);
    expect(w.done().moved).toBe(true);
    expect(w.inDone()).toBe(true);
  });

  test(`one ${how} that ended holds it no more once an agent wrote since, but always with words it never got`, () => {
    const w = toOther(tagged);
    w.live.delete("ses_b");
    expect(w.done().moved).toBe(true);
    const last = thread();
    last.live.delete("ses_b");
    last.got(tagged ? last.reply("@Codex, the German one too.", true) : last.reply("The German one too.", false, last.say("ses_b", "The French page is up.", last.id)), "ses_b");
    expect(last.done().moved).toBe(false);
    const lost = toOther(tagged, false);
    lost.live.delete("ses_b");
    expect(lost.done()).toEqual({ moved: false, text: "Not moved: the person wrote here and Codex has not got it yet. Leave the thread as it is." });
  });

  test(`one ${how} and then removed from the thread by the person holds nothing`, () => {
    const w = toOther(tagged, false);
    w.store.removeFromThread(w.id, "ses_b");
    expect(w.done().moved).toBe(true);
  });

  test(`one ${how} that read the words has them, with its wake still to come`, () => {
    const w = toOther(tagged, false);
    w.store.recordAgentRead([w.asked], "ses_b");
    expect(w.done().text).toContain("has not answered yet");
    expect(w.done("ses_b").moved).toBe(true);
  });
}

test("an agent's own Done answers what the person wrote to it: another's later one is not held by it", () => {
  const w = thread();
  const thanks = w.reply("Thanks.");
  w.got(thanks, "ses_a");
  expect(w.done().moved).toBe(true);
  w.say("ses_b", "The French page is up too.", w.id);
  expect(w.done("ses_b").moved).toBe(true);
});

test("a checklist the same agent goes on with after its Done ends it", () => {
  const w = thread();
  const steps = (status: "doing" | "done") => w.store.setThreadSteps({ thread_id: w.id, agent: w.agent("ses_a"), steps: [{ step: "Phase 2", status }] } as never);
  expect(w.done().moved).toBe(true);
  expect(w.inDone()).toBe(true);
  steps("doing");
  expect(w.inDone()).toBe(false);
});

test("a step that waits for the person, a plan, and a reply no agent has got hold it", () => {
  const root = scratch();
  const store = InboxStore.open(root);
  const project = store.ensureProject({ name: "docs", root }).id;
  const author = { kind: "agent" as const, host: "claude-code", session: "ses_a", name: "Claude Code" };
  const done = (id: string) => agentDone(store, id, { session: "ses_a", host: "claude-code" }, () => true);

  const stepped = store.sendMessage({ project_id: project, author, body: "The index is built." }).message.id;
  store.setThreadSteps({ thread_id: stepped, agent: author, steps: [{ step: "Sign in", status: "waiting" }] } as never);
  expect(done(stepped)).toEqual({ moved: false, text: expect.stringContaining("checklist step") });

  const planned = store.sendMessage({ project_id: project, author, body: ":::plan\nSplit the index.\nGoal: One file per language.\n1. Write both files\n2. Load the reader's\n:::" }).message.id;
  expect(done(planned)).toEqual({ moved: false, text: expect.stringContaining("a plan here") });

  const replied = store.sendMessage({ project_id: project, author, body: "The index is built." }).message.id;
  store.sendReply(replied, { idempotency_key: "k1", words: "One more thing.", questions: [] });
  expect(done(replied)).toEqual({ moved: false, text: expect.stringContaining("got it yet") });
});
