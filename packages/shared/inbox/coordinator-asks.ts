import type { InboxAuthor, InboxMessageWire } from "@plannotator/core/inbox-types";
import { replyWords } from "@plannotator/core/inbox-folding";
import { isInboxPersonSend } from "@plannotator/core/inbox-last-sent";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { withoutInboxActionsSection } from "@plannotator/core/inbox-actions";
import type { InboxCoordinatorAsk } from "./coordinator-types";
import { cleanLine, COORDINATOR_CAPS } from "./coordinator-fields";

export const ASK_USAGE = 'coordinator ask <key> --from <message> --name "<request>" --state <open|in-progress|complete>\ncoordinator ask <key> --state <open|in-progress|complete>';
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
    if (isAskKey(key) && isAskState(state) && name && typeof message_id === "string" && /^[a-zA-Z0-9_]{1,80}$/.test(message_id)) {
      asks.set(key, { key, state, message_id, name });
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

/** A question that points at a reply of the person's: sent in it, or marked by its agent as answered in it; `by`, who asked it. */
export interface CoordinatorAnsweredBy {
  sent_reply_id?: string | null;
  answered_in_reply?: { reply_id: string } | null;
  by: InboxAuthor;
}

/**
 * `isCoordinatorPersonWords` for one message, given only the questions that point at it (`answered`): what the store
 * reads from its own index, so the check never walks the chat for them. The words are read as the Last sent view reads
 * them: without the store's lead line, the action items' report (`withoutInboxActionsSection`) and the answers.
 */
export function isCoordinatorPersonWordsOf(message: Parameters<typeof isInboxPersonSend>[0] & { id: string }, answered: readonly CoordinatorAnsweredBy[]): boolean {
  if (!isInboxPersonSend(message)) return false;
  for (const question of answered) {
    if (question.answered_in_reply?.reply_id === message.id) return false;
    if (question.sent_reply_id !== message.id) continue;
    if (question.by.kind === "agent" && isInboxPermissionSession(question.by.session)) return false;
    if (!replyWords(withoutInboxActionsSection(message.body)).trim()) return false;
  }
  return true;
}

/**
 * The person's own words in the chat: a send of theirs (`isInboxPersonSend`: never the Inbox's notices, the watch's
 * checks and reminders, a routine's run, a 👍 or an action item's report), and not an answer: a permission card's, a
 * reply its agent marked as the answer to its question, or a card's answers sent with no words beside them (an action
 * item done in the same Send included). Words typed beside a card's answers count: they may ask for something more.
 */
export function isCoordinatorPersonWords(messages: readonly AskMessage[], message: AskMessage): boolean {
  const answered = messages.flatMap((other) => (other.questions ?? []).map((question) => ({ sent_reply_id: question.sent_reply_id, answered_in_reply: question.answered_in_reply, by: other.author })));
  return isCoordinatorPersonWordsOf(message, answered);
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
 * The check from what it needs alone: `words`, the person's own messages in the window (oldest first), and `askedAt`,
 * when an ask's message was written (null when it is not there). Reads nothing else of the chat.
 */
export function coordinatorAskCheckOf(input: { words: readonly string[]; asks: readonly InboxCoordinatorAsk[]; askedAt: (messageId: string) => number | null; at: number }): CoordinatorAskCheck {
  const logged = new Set(input.asks.map((ask) => ask.message_id));
  const open = input.asks.filter((ask) => ask.state !== "complete");
  const times = open.map((ask) => input.askedAt(ask.message_id)).filter((t): t is number => t !== null && Number.isFinite(t));
  return { unlogged: input.words.filter((id) => !logged.has(id)), open: open.length, oldest_ms: times.length ? Math.max(0, input.at - Math.min(...times)) : null };
}

/**
 * The chat's asks as a check reads them at `at`: the person's messages in the window (from, to] with no ask, and the
 * asks not complete. A check covers the window from the last check to now, each end `COORDINATOR_ASK_GRACE_MS` back,
 * so consecutive checks name each message once.
 */
export function coordinatorAskCheck(input: { messages: readonly AskMessage[]; asks: readonly InboxCoordinatorAsk[]; from: number; to: number; at: number }): CoordinatorAskCheck {
  const words = input.messages
    .filter((m) => {
      const t = Date.parse(m.created_at);
      return t > input.from && t <= input.to && isCoordinatorPersonWords(input.messages, m);
    })
    .map((m) => m.id);
  const askedAt = (id: string) => Date.parse(input.messages.find((m) => m.id === id)?.created_at ?? "") || null;
  return coordinatorAskCheckOf({ words, asks: input.asks, askedAt, at: input.at });
}
