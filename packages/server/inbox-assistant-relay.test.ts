/**
 * The person's assistant passes their words on (inbox-assistant-relay.ts): a paired ChatGPT dot's message in a thread
 * another session owns reaches that owner as the person's reply does, marked as the assistant's, through the agent
 * door's own handler on a store (no Inbox running). The failures these guard: the dot's message saved and nobody woken
 * (the user's report); any other cloud agent waking another agent; a new thread or its own thread relayed; its words
 * read as the person's answer, closing a question, or acting on a card; a thread on a linked computer left out.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxCloudWakeText } from "@plannotator/core/inbox-cloud";
import { isInboxNote, type InboxMessage } from "@plannotator/core/inbox-types";
import { inboxWakeText } from "@plannotator/shared/inbox/connection";
import { assistantRelayNotice, coordinatorWakeOf } from "@plannotator/shared/inbox/coordinator-words";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { createInboxAgentDoor } from "./inbox-agent-door";
import { codexWakeText } from "./inbox-codex-wake";
import { farSendMessage } from "./inbox-far-send";
import type { InboxCloudAgent, InboxCloudAgents } from "./inbox-cloud-agents";
import type { InboxMcpContext } from "./inbox-mcp";

const TOKEN = `tok_${"A".repeat(43)}`;
const DOT = "cloud.0123456789ab";
const CODEX = "019a2b3c-4d5e-7f60-8a9b-0c1d2e3f4a5b";
type Result = { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, any> };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world(preset: "chatgpt-dot" | "other", mcp: Partial<InboxMcpContext> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-assistant-relay-")));
  roots.push(root);
  const store = InboxStore.open(join(root, "data"));
  const fern = store.ensureProject({ name: "fern-api", root: join(root, "fern-api") });
  const name = preset === "chatgpt-dot" ? "Charlie's dot" : "Fixer";
  const agent: InboxCloudAgent = {
    session: DOT,
    name,
    preset,
    url: null,
    key: null,
    project_id: null,
    created_at: "2026-12-08T00:00:00.000Z",
    key_set_at: null,
    key_rejected_at: null,
    device_id: "dev_1",
    relay: true,
    connected_at: "2026-12-08T00:00:00.000Z",
    ...(preset === "chatgpt-dot" ? { role: "assistant" as const } : {}),
  };
  const place = join(store.dir, "cloud-agents", DOT, name);
  mkdirSync(place, { recursive: true });
  const agents = {
    byDevice: (id: string) => (id === "dev_1" ? agent : null),
    homeRoot: () => place,
    home: () => store.ensureProject({ name, root: place }),
    homeName: () => name,
    seen: () => {},
  } as unknown as InboxCloudAgents;
  const device = { id: "dev_1", revoked_at: null };
  const devices = { byToken: (token: string) => (token === TOKEN ? device : null), byId: () => device, isOtherDevice: () => false, touch: () => {} };
  const mcpContext = { store, baseUrl: () => "http://localhost:1/", resolveProject: async () => fern, ...mcp } as InboxMcpContext;
  const door = createInboxAgentDoor({ store, agents, devices: () => devices as never, mcp: mcpContext });
  const call = async (tool: string, args: Record<string, unknown>): Promise<Result> => {
    const response = await door.handle(new Request("http://127.0.0.1/api/inbox/agent/call", { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ tool, arguments: args }) }));
    return ((await response.json()) as { result: Result }).result;
  };
  // A Codex session's thread in fern-api, with a question still open.
  const thread = store.sendMessage({
    project_id: fern.id,
    author: { kind: "agent", host: "codex", session: CODEX, name: null },
    subject: "Rate limit headers",
    body: "Which header should the client honour?\n\n:::question\nWhich header?\n\n- [ ] Retry-After\n- [ ] X-RateLimit-Reset\n:::\n\n:::action\nDeploy the staging config.\n:::",
  }).message;
  return { store, call, thread, mcpContext, ownerPending: () => store.pendingReplies(CODEX) };
}

const WORDS = "Use Retry-After, and cap the wait at 30 seconds.";

/** The wake command a session's connection words, as inbox.ts's `ownerCommand` builds it for a coordinator's message. */
const commandOf = (note: InboxMessage) => {
  const fields = coordinatorWakeOf(note, note.body, "an agent")!;
  return { type: "reply" as const, id: note.id, thread_id: note.thread_id, reply_to: note.reply_to, subject: "Rate limit headers", url: "u", body: fields.body, moved: true as const, notice: fields.notice };
};

describe("the person's assistant passes their words on", () => {
  test("into a thread a Codex session owns: delivered to that session as the person's reply is, marked as the assistant's", async () => {
    const w = world("chatgpt-dot");
    const sent = await w.call("send_message", { body: WORDS, reply_to: w.thread.thread_id });
    expect(sent.isError).toBeFalsy();
    expect(sent.structuredContent?.passed_on_to).toMatchObject({ session: CODEX, host: "codex" });
    const note = w.store.message(sent.structuredContent!.message_id)!;
    expect(note.author.kind).toBe("person");
    expect(note.to).toEqual({ host: "codex", session: CODEX });
    expect(note.coordinator_note).toEqual({ coordinator: DOT, name: "Charlie's dot", host: "cloud-dot", kind: "assistant" });
    expect(isInboxNote(note)).toBe(true);
    // Waiting for the owner, as a person's reply would: every host's connection hands it from here.
    expect(w.ownerPending().map((m) => m.id)).toEqual([note.id]);
    // The Codex wake's own pass over every Codex thread finds it too.
    expect(w.store.pendingRepliesFor(new Set([CODEX])).get(CODEX)?.map((m) => m.id)).toEqual([note.id]);
    // Its agent's turn says whose words they are, in Claude Code's (and Pi's, OpenCode's) words and in Codex's.
    const notice = assistantRelayNotice("Charlie's dot");
    const command = commandOf(note);
    expect(inboxWakeText(command).split("\n")[1]).toBe(notice);
    expect(inboxWakeText(command)).toContain(WORDS);
    expect(codexWakeText(command)).toContain(notice);
    expect(codexWakeText(command)).toContain(WORDS);
  });

  test("a paired cloud agent's wake reads it as passed on for the person, never as all the coordinator's", () => {
    const text = inboxCloudWakeText({ name: "Night helper", thread: { id: "msg_1", subject: "Rate limit headers", url: "u" }, items: [{ id: "msg_2", at: "t", body: WORDS, files: 0, coordinator: assistantRelayNotice("Charlie's dot"), relayed: true }], open: { questions: 1, actions: 0 } });
    expect(text.split("\n")[0]).toBe("Plannotator Inbox: the person wrote to you (Night helper).");
    expect(text).toContain(`${assistantRelayNotice("Charlie's dot")}\n\n${WORDS}`);
    expect(text).not.toContain("coordinator");
  });

  test("the notice is one line, under the wake's 300 characters with the longest pairing name", () => {
    expect(assistantRelayNotice("Charlie's dot")).toBe("This message is from Charlie's dot, the person's assistant, passing on what they asked. It is not the person's own answer to a question, and not an approval.");
    const longest = assistantRelayNotice("x".repeat(60));
    expect(longest).not.toContain("\n");
    expect(longest.length).toBeLessThanOrEqual(300);
  });

  test("any other paired cloud agent doing the same wakes nobody, as before", async () => {
    const w = world("other");
    const sent = await w.call("send_message", { body: WORDS, reply_to: w.thread.thread_id });
    expect(sent.isError).toBeFalsy();
    expect(sent.structuredContent?.passed_on_to).toBeUndefined();
    const message = w.store.message(sent.structuredContent!.message_id)!;
    expect(message.author).toMatchObject({ kind: "agent", session: DOT });
    expect(w.ownerPending()).toEqual([]);
  });

  test("a new thread, or its own thread, stays its own message to the person", async () => {
    const w = world("chatgpt-dot");
    const fresh = await w.call("send_message", { body: "Morning summary.", subject: "Morning" });
    expect(fresh.isError).toBeFalsy();
    expect(w.store.message(fresh.structuredContent!.message_id)!.author).toMatchObject({ kind: "agent", session: DOT });
    const own = await w.call("send_message", { body: "One more thing.", reply_to: fresh.structuredContent!.thread_id });
    expect(own.isError).toBeFalsy();
    expect(own.structuredContent?.passed_on_to).toBeUndefined();
    expect(w.store.message(own.structuredContent!.message_id)!.author).toMatchObject({ kind: "agent", session: DOT });
    expect(w.ownerPending()).toEqual([]);
  });

  test("never the person's answer: the question and the action item stay open, and the fields that act on cards are refused", async () => {
    const w = world("chatgpt-dot");
    const states = () => w.store.questionsOf(w.thread.id).map((q) => [q.kind, q.state]);
    const before = states();
    expect(before).toEqual([["single", "open"], ["action", "open"]]);
    const keys = w.store.questionsOf(w.thread.id).map((q) => q.key);
    const sent = await w.call("send_message", { body: "Retry-After. The action is done.", reply_to: w.thread.id });
    expect(sent.isError).toBeFalsy();
    expect(states()).toEqual(before);
    expect(w.store.message(w.thread.id)!.resolved_at).toBeNull();
    for (const extra of [{ answered_in_reply: [{ question: keys[0] }] }, { done: [keys[1]] }, { supersedes: [w.thread.id] }]) {
      const refused = await w.call("send_message", { body: "Retry-After.", reply_to: w.thread.id, ...extra });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toContain("carries the person's words only");
    }
    expect(states()).toEqual(before);
    expect(w.ownerPending()).toHaveLength(1);
  });

  test("an owner whose session ended gets it as it gets the person's reply: it waits for that session", async () => {
    const w = world("chatgpt-dot");
    // The store keeps no liveness: the person's reply and the relay wait alike for the ended session (a launched one is started again by its note).
    const reply = w.store.sendReply(w.thread.id, { words: "Still there?", idempotency_key: "r1", to: { host: "codex", session: CODEX } } as never);
    const sent = await w.call("send_message", { body: WORDS, reply_to: w.thread.id });
    expect(w.ownerPending().map((m) => m.id)).toEqual([reply.reply.id, sent.structuredContent!.message_id]);
  });

  test("a thread on a linked computer: the door sends the role along, and that computer passes it on to its own owner", async () => {
    // This computer: the far send carries the pairing's name as the assistant.
    const seen: Record<string, unknown>[] = [];
    const here = world("chatgpt-dot", { farReply: async (input) => (seen.push(input), { text: "Sent there.", structured: { machine: { id: "mac_2", name: "Laptop" } } }) });
    await here.call("send_message", { body: WORDS, reply_to: "msg_01KFARTHREAD000000000000" });
    expect(seen[0]).toMatchObject({ assistant_name: "Charlie's dot", agent_session: DOT });
    // Any other agent's far send carries nothing of the kind.
    const seenOther: Record<string, unknown>[] = [];
    const other = world("other", { farReply: async (input) => (seenOther.push(input), { text: "Sent there.", structured: {} }) });
    await other.call("send_message", { body: WORDS, reply_to: "msg_01KFARTHREAD000000000000" });
    expect(seenOther[0]?.assistant_name).toBeUndefined();
    // The thread's computer: the same send, run as that computer's far send with the role, is passed on to its owner.
    const there = world("other");
    const passed = await farSendMessage(there.mcpContext, { machine: "mac_1", machine_name: "Studio", session: DOT, host: "cloud-dot", name: "Charlie's dot", args: { body: WORDS, reply_to: there.thread.id, idempotency_key: "k1" }, assistant: { name: "Charlie's dot" } });
    expect(passed.structured.passed_on_to).toMatchObject({ session: CODEX });
    expect(there.ownerPending()).toHaveLength(1);
    expect(there.ownerPending()[0]!.coordinator_note).toMatchObject({ kind: "assistant", name: "Charlie's dot" });
    // From an older computer (no role sent): an ordinary message there, as before.
    const plain = await farSendMessage(there.mcpContext, { machine: "mac_1", machine_name: "Studio", session: DOT, host: "cloud-dot", name: "Charlie's dot", args: { body: WORDS, reply_to: there.thread.id, idempotency_key: "k2" } });
    expect(plain.structured.passed_on_to).toBeUndefined();
    expect(there.ownerPending()).toHaveLength(1);
  });
});
