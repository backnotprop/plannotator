/**
 * The plannotator_inbox tool reads the field mistakes agents make most
 * (a message id in send_message's thread, thread for thread_id, title for
 * subject, one string for a list, …) as the field meant, on the shared
 * connection contract (Pi, OpenCode and the rest) and the Claude Code mod's
 * copy alike. It fails when such a call is refused again, or when a mistake
 * is read although the call also gives the field meant with another value.
 */
import { describe, expect, test } from "bun:test";
import { inboxToolCall as sharedToolCall, type InboxToolInfo } from "../packages/shared/inbox/connection";
import { inboxToolCall as modToolCall } from "../apps/hook/hooks/mod/inbox-contract";

const ROOT = "msg_01JZ8K3TQ4VW7Y9A2B5C6D8E0T";
const REPLY = "msg_01JZ8K3TQ4VW7Y9A2B5C6D8E0R";

const text = { type: "string" };
const list = { type: "array", items: { type: "string" } };
const filledFields = { project_path: text, agent_session: text, agent_host: text, agent_name: text };
const tools: InboxToolInfo[] = [
  {
    name: "send_message",
    description: "Post a message.",
    inputSchema: { type: "object", properties: { body: text, subject: text, thread: text, reply_to: text, supersedes: list, done: list, pulls: list, attachments: list, ...filledFields } },
  },
  {
    name: "read_thread",
    description: "Read a thread.",
    inputSchema: { type: "object", properties: { thread_id: text, message_id: text, expand: list, project_path: text, agent_session: text } },
  },
  {
    name: "thread_pulls",
    description: "A thread's PRs.",
    inputSchema: { type: "object", properties: { thread_id: text, add: list, remove: list, agent_session: text } },
  },
];
const filled = { project_path: "/work/refunds", agent_session: "ses_refunds", agent_host: "pi", agent_name: "Pi" };

/** A call's arguments without the ones the connection fills. */
function asked(call: ReturnType<typeof sharedToolCall>): Record<string, unknown> | { error: string } {
  if ("error" in call) return call;
  const { project_path: _p, agent_session: _s, agent_host: _h, agent_name: _n, ...rest } = call.arguments;
  return rest;
}

const read: [string, Record<string, unknown>, Record<string, unknown>][] = [
  ["send_message: a message id in thread is reply_to", { action: "send_message", body: "Retry from the dead-letter queue?", thread: REPLY }, { body: "Retry from the dead-letter queue?", reply_to: REPLY }],
  ["send_message: a message id in thread_id is reply_to", { action: "send_message", body: "Done.", thread_id: ` ${REPLY} ` }, { body: "Done.", reply_to: REPLY }],
  ["send_message: title is subject", { action: "send_message", body: "x", title: "Refund worker retries" }, { body: "x", subject: "Refund worker retries" }],
  ["send_message: message is body", { action: "send_message", message: "The refund worker is green." }, { body: "The refund worker is green." }],
  ["read_thread: thread is thread_id", { action: "read_thread", thread: ROOT }, { thread_id: ROOT }],
  ["read_thread: reply_to is thread_id", { action: "read_thread", reply_to: REPLY }, { thread_id: REPLY }],
  ["thread_pulls: thread is thread_id", { action: "thread_pulls", thread: ROOT, add: ["acme/refunds#42"] }, { thread_id: ROOT, add: ["acme/refunds#42"] }],
  ["supersedes: one string is a one-item list", { action: "send_message", body: "x", reply_to: REPLY, supersedes: `${REPLY}/q-1a2b3c4d` }, { body: "x", reply_to: REPLY, supersedes: [`${REPLY}/q-1a2b3c4d`] }],
  ["done: one string is a one-item list", { action: "send_message", body: "x", reply_to: REPLY, done: `${REPLY}/a-1a2b3c4d` }, { body: "x", reply_to: REPLY, done: [`${REPLY}/a-1a2b3c4d`] }],
  ["pulls: one string is a one-item list", { action: "send_message", body: "x", pulls: "acme/refunds#42" }, { body: "x", pulls: ["acme/refunds#42"] }],
  ["attachments: one string is a one-item list", { action: "send_message", body: "x", attachments: "docs/refund-worker.md" }, { body: "x", attachments: ["docs/refund-worker.md"] }],
  ["the field meant given too, with the same value, is read once", { action: "send_message", body: "x", thread_id: REPLY, reply_to: REPLY }, { body: "x", reply_to: REPLY }],
  ["send_message: a thread that is a name stays the thread's name", { action: "send_message", body: "x", thread: "refund worker" }, { body: "x", thread: "refund worker" }],
  ["send_message: an id in thread beside another reply_to is left for the Inbox to refuse", { action: "send_message", body: "x", thread: REPLY, reply_to: ROOT }, { body: "x", thread: REPLY, reply_to: ROOT }],
];

const refused: [string, Record<string, unknown>, string][] = [
  ["send_message: thread_id beside another reply_to", { action: "send_message", body: "x", thread_id: REPLY, reply_to: ROOT }, "thread_id"],
  ["send_message: thread_id that is not a message id", { action: "send_message", body: "x", thread_id: "refund worker" }, "thread_id"],
  ["send_message: title beside another subject", { action: "send_message", body: "x", title: "Retries", subject: "Refunds" }, "title"],
  ["send_message: message beside another body", { action: "send_message", body: "x", message: "y" }, "message"],
  ["read_thread: thread beside another thread_id", { action: "read_thread", thread: ROOT, thread_id: REPLY }, "thread"],
  ["read_thread: reply_to beside another thread_id", { action: "read_thread", reply_to: REPLY, thread_id: ROOT }, "reply_to"],
  ["thread_pulls: thread beside another thread_id", { action: "thread_pulls", thread: ROOT, thread_id: REPLY }, "thread"],
];

for (const [copy, toolCall] of [["shared connection", sharedToolCall], ["Claude Code mod", modToolCall]] as const) {
  describe(`${copy}: plannotator_inbox field mistakes`, () => {
    for (const [name, input, args] of read) {
      test(`${name}`, () => {
        expect(asked(toolCall(input, tools, filled))).toEqual(args);
      });
    }
    for (const [name, input, field] of refused) {
      test(`${name} keeps the refusal`, () => {
        const call = toolCall(input, tools, filled);
        expect("error" in call && call.error).toContain(`takes no "${field}"`);
      });
    }
  });
}
