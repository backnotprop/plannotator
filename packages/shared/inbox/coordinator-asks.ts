import type { InboxMessageWire } from "@plannotator/core/inbox-types";
import { replyWords } from "@plannotator/core/inbox-folding";
import { isInboxPersonSend } from "@plannotator/core/inbox-last-sent";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import type { InboxCoordinatorAsk } from "./coordinator-types";
import { cleanLine, COORDINATOR_CAPS } from "./coordinator-fields";

export const ASK_USAGE = 'coordinator ask <key> --from <message> --name "<request>" --state <open|in-progress|complete> [--thread <thread>]...\ncoordinator ask <key> [--state <open|in-progress|complete>] [--thread <thread>]... [--no-thread]';
const THREAD_ID = /^[a-zA-Z0-9_]{1,80}$/;
export const isAskThreads = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.every((t) => typeof t === "string" && THREAD_ID.test(t));
export const ASK_KEY_ERROR = "Use a short key with letters, digits, hyphens or underscores.";
export const ASK_STATES = ["in-progress", "open", "complete"] as const;
export const isAskState = (value: unknown): value is InboxCoordinatorAsk["state"] => ASK_STATES.some((state) => state === value);
export const isAskKey = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(value);

/** Old records have no asks. Ignore malformed entries without losing the coordinator or its other requests. */
export function coordinatorAsksOf(value: unknown): InboxCoordinatorAsk[] {
  if (!Array.isArray(value)) return [];
  const asks = new Map<string, InboxCoordinatorAsk>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const { key, state, message_id } = entry;
    const name = cleanLine(entry.name, COORDINATOR_CAPS.status_line);
    if (isAskKey(key) && isAskState(state) && name && typeof message_id === "string" && THREAD_ID.test(message_id)) {
      const linked: unknown = entry.threads;
      const threads = isAskThreads(linked) ? [...new Set(linked)] : null;
      asks.set(key, { key, state, message_id, name, ...(threads ? { threads } : {}) });
    }
  }
  return [...asks.values()];
}

/**
 * How long the person's words wait before a check counts them as having no ask: the coordinator logs each request in
 * the turn their words wake it, so a check that lands inside that turn says nothing of them yet.
 */
export const COORDINATOR_ASK_GRACE_MS = 5 * 60_000;

type AskMessage = Pick<InboxMessageWire, "id" | "created_at" | "questions"> & Parameters<typeof isInboxPersonSend>[0];

/**
 * The person's own words in the chat: a send of theirs (`isInboxPersonSend`: never the Inbox's notices, the watch's
 * checks and reminders, a routine's run, a 👍 or an action item's report), and not an answer: a permission card's, a
 * reply its agent marked as the answer to its question, or a card's answers sent with no words beside them. Words
 * typed beside a card's answers count: they may ask for something more.
 */
export function isCoordinatorPersonWords(messages: readonly AskMessage[], message: AskMessage): boolean {
  if (!isInboxPersonSend(message)) return false;
  for (const other of messages) {
    for (const question of other.questions ?? []) {
      if (question.answered_in_reply?.reply_id === message.id) return false;
      if (question.sent_reply_id !== message.id) continue;
      if (other.author.kind === "agent" && isInboxPermissionSession(other.author.session)) return false;
      if (!replyWords(message.body).trim()) return false;
    }
  }
  return true;
}

/** What a check says of the chat's asks (coordinator-watch-words.ts `coordinatorAsksLine`). */
export interface CoordinatorAskCheck {
  /** The person's own messages written in (from, to] that no ask points at, oldest first. */
  unlogged: string[];
  /** Asks still open or in progress. */
  open: number;
  /** How long ago the oldest of them was asked (its message), or null when none has a message to date it. */
  oldest_ms: number | null;
}

/**
 * The chat's asks as a check reads them at `at`: the person's messages in the window (from, to] with no ask, and the
 * asks not complete. A check covers the window from the last check to now, each end `COORDINATOR_ASK_GRACE_MS` back,
 * so consecutive checks name each message once.
 */
export function coordinatorAskCheck(input: { messages: readonly AskMessage[]; asks: readonly InboxCoordinatorAsk[]; from: number; to: number; at: number }): CoordinatorAskCheck {
  const logged = new Set(input.asks.map((ask) => ask.message_id));
  const unlogged = input.messages
    .filter((m) => {
      const t = Date.parse(m.created_at);
      return t > input.from && t <= input.to && !logged.has(m.id) && isCoordinatorPersonWords(input.messages, m);
    })
    .map((m) => m.id);
  const open = input.asks.filter((ask) => ask.state !== "complete");
  const times = open.map((ask) => Date.parse(input.messages.find((m) => m.id === ask.message_id)?.created_at ?? "")).filter(Number.isFinite);
  return { unlogged, open: open.length, oldest_ms: times.length ? Math.max(0, input.at - Math.min(...times)) : null };
}
