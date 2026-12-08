/**
 * The person's assistant passes their words on (the owner, 2026-12-08: "Quality UX means productivity, getting messages
 * to the agents reliably"). A paired cloud agent whose pairing has the role `assistant` (core `inboxCloudPresetRole`:
 * a ChatGPT dot) sends a message into a thread another session owns: the Inbox hands it to that thread's owner as it
 * hands the person's reply, by the coordinator's `tell` path (store `tellAsCoordinator`, an Inbox note addressed to
 * the owner), marked `coordinator_note.kind: "assistant"` with the pairing's name, so the window names it and the
 * owner's wake says whose words they are (coordinator-words.ts `assistantRelayNotice`).
 *
 * - Only into a thread another session owns (`reply_to` a message or thread there, or `thread` a thread's id). A new
 *   thread, a thread it owns, a thread nobody owns, or a thread named by a name stays its own message to the person.
 * - It is never the person's answer: an Inbox note (`isInboxNote`), so it answers no question, action item or
 *   permission, marks nothing done and closes or supersedes nothing; the fields that would act on cards are refused.
 * - Every other sender is unchanged: agents still never wake each other.
 * - A thread on a linked computer: the far send carries the role (inbox-far-tags.ts `assistant`), and that computer
 *   decides by its own owner, here. An older computer drops it: an ordinary message there, as before.
 */

import { INBOX_HOST_NAMES, type InboxMessage } from "@plannotator/core/inbox-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxStore } from "@plannotator/shared/inbox/store";

export interface InboxAssistantMcpContext {
  /** The caller is the person's assistant (a pairing with the role `assistant`): its pairing's name. Absent: any other agent. */
  assistant?: { name: string };
}

interface RelayInput {
  body: string;
  reply_to?: string;
  thread?: string;
  agent_session?: string;
  agent_host?: string;
  attachments?: readonly unknown[];
  answered_in_reply?: readonly unknown[];
  done?: unknown;
  supersedes?: unknown;
  steps?: unknown;
  branch?: unknown;
  pulls?: unknown;
}

/** Fields that act on cards, files or the thread's state: a passed-on message carries the person's words only. */
const NOT_PASSED_ON = ["attachments", "answered_in_reply", "done", "supersedes", "steps", "branch", "pulls"] as const;

/** The thread a send names that exists here: `reply_to` (a message, a thread, a stop notice's id), else `thread` as a thread's id. */
function namedThread(store: InboxStore, input: RelayInput, messageOf: (id: string) => string): string | null {
  const replyTo = input.reply_to?.trim();
  if (replyTo) return store.message(messageOf(replyTo))?.thread_id ?? null;
  const thread = input.thread?.trim();
  const root = thread ? store.message(thread) : undefined;
  return root && root.thread_id === root.id ? root.id : null;
}

/** Where a send from the person's assistant is passed on: the thread and its owner, when another session owns it. Null: an ordinary send. */
export function assistantRelayTarget(
  store: InboxStore,
  context: InboxAssistantMcpContext,
  input: RelayInput,
  messageOf: (id: string) => string,
): { threadId: string; owner: { host: string | null; session: string } } | null {
  const caller = input.agent_session?.trim();
  if (!context.assistant || !caller) return null;
  const threadId = namedThread(store, input, messageOf);
  if (!threadId) return null;
  const owner = store.threadOwner(threadId);
  if (!owner || owner.session === caller) return null;
  return { threadId, owner };
}

/** Pass the words on: the owner's note, then the answer the assistant reads. */
export function relayForPerson(
  store: InboxStore,
  context: Required<InboxAssistantMcpContext>,
  input: RelayInput,
  target: { threadId: string; owner: { host: string | null; session: string } },
): { text: string; structured: Record<string, unknown>; message: InboxMessage } {
  for (const field of NOT_PASSED_ON) {
    const value = input[field];
    if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) continue;
    throw new InboxError("validation_error", `${field}: a message passed on to another agent's thread carries the person's words only. Send it again without ${field}.`, { field });
  }
  const { owner, threadId } = target;
  const message = store.tellAsCoordinator(threadId, {
    body: input.body,
    to: owner.host ? { host: owner.host, session: owner.session } : null,
    coordinator_note: { coordinator: input.agent_session!.trim(), name: context.assistant.name, host: input.agent_host?.trim() || null, kind: "assistant" },
  });
  if (!message) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
  const agent = (owner.host && INBOX_HOST_NAMES[owner.host]) || "its agent";
  // DRAFT words (the owner approves them): what the assistant reads back.
  const text = `Passed on to ${agent}, which works in this thread (${threadId}). It answers the person there.`;
  return { text, structured: { message_id: message.id, thread_id: threadId, passed_on_to: { host: owner.host, session: owner.session, name: agent } }, message };
}
