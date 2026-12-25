/**
 * A thread's asks: what the person asked for there, each with where it stands. They belong to the thread, so the next
 * session keeps the same ones; the checklist (inbox-steps.ts) is one session's plan. Pure.
 */
import type { InboxAuthor } from "./inbox-types";

export const INBOX_ASK_STATES = ["open", "in-progress", "complete"] as const;
export type InboxAskState = (typeof INBOX_ASK_STATES)[number];

/** The most characters in an ask's name, and in its line. */
export const INBOX_ASK_TEXT_MAX = 120;

export interface InboxAsk {
  id: string;
  project_id: string;
  thread_id: string;
  /** Its agent's short name for it, one per thread. */
  key: string;
  name: string;
  state: InboxAskState;
  /** Where it stands now, in the agent's words. */
  now?: string;
  /** The person's message it came from. Absent when the Inbox cannot tell. */
  message_id?: string;
  /** The message that completed it. */
  answer_id?: string;
  /** The agent that wrote it last. */
  agent: Extract<InboxAuthor, { kind: "agent" }>;
  created_at: string;
  updated_at: string;
  /** The person's own mark, until an agent that was told of it moves the ask on. `told`: the sessions that were (inboxAskReader). */
  mark?: { done: boolean; at: string; told: string[] };
}

/** The states as agents also write them. */
const STATE_WORDS: Readonly<Record<string, InboxAskState>> = {
  open: "open", todo: "open",
  "in-progress": "in-progress", "in progress": "in-progress", doing: "in-progress", working: "in-progress",
  complete: "complete", completed: "complete", done: "complete",
  // Taken back by the person: nothing is left to do, and a refusal would hold up the agent's message.
  dropped: "complete", cancelled: "complete", canceled: "complete", withdrawn: "complete",
};

/** Who is told of a mark: a session, or its subagent, which speaks for itself only. */
export const inboxAskReader = (session: string, subagent?: { id: string } | null): string => (subagent ? `${session}.${subagent.id}` : session);

export function inboxAskStateOf(value: unknown): InboxAskState | null {
  return typeof value === "string" ? (STATE_WORDS[value.trim().toLowerCase().replace(/_/g, "-")] ?? null) : null;
}

export function isInboxAskRecord(value: unknown): value is InboxAsk {
  const ask = value as Partial<InboxAsk> | null;
  return !!ask && typeof ask === "object" && [ask.id, ask.thread_id, ask.key, ask.name, ask.created_at, ask.updated_at].every((text) => typeof text === "string" && text) && inboxAskStateOf(ask.state) === ask.state;
}
