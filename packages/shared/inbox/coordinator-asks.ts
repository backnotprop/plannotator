import { isInboxAttachmentId } from "@plannotator/core/inbox-attachments";
import type { InboxAuthor } from "@plannotator/core/inbox-types";
import { replyWords } from "@plannotator/core/inbox-folding";
import { isInboxPersonSend } from "@plannotator/core/inbox-last-sent";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { withoutInboxActionsSection } from "@plannotator/core/inbox-actions";
import type { InboxCoordinatorAsk, InboxCoordinatorFold, InboxCoordinatorGoalKeep } from "./coordinator-types";
import { GOAL_KEPT_MAX } from "./coordinator-goal-flags";
import { cleanLine, cleanLines, COORDINATOR_CAPS } from "./coordinator-fields";
import { GOAL_NOW_MAX, GOAL_QUOTE_MAX, goalLinksOf, goalPicturesOf } from "./coordinator-goal-links";

export const ASK_USAGE = 'coordinator ask <key> --from <message> --name "<request>" --state <open|in-progress|complete> [--thread <thread>]... [--details <text | ->]\ncoordinator ask <key> --from <message> --name "<question>" --state complete --result "<the answer>" --answer <your reply>\ncoordinator ask <key> [--state <open|in-progress|complete>] [--thread <thread>]... [--no-thread] [--details <text | ->] [--now "<sentence>"] [--quote "<their words>"] [--link "<pull request | message/n | message | URL> [<name>]"]... [--unlink <the same>]...\ncoordinator ask <key> --state complete --result "<sentence>" [--show "<message/n> [<name>], ..."] [--answer <message>]\ncoordinator ask <key> --answer <message>\ncoordinator ask <key> --show "<message/n> [<name>], ..."\ncoordinator ask <key> --keep "<why>" [--waits-on <message>/<question>]\ncoordinator ask <key> --into <other key>\ncoordinator ask <key> --unfold\ncoordinator ask <key> --pause "<why>"\ncoordinator ask <key> --remove';
const THREAD_ID = /^[a-zA-Z0-9_]{1,80}$/;
export const isAskThreads = (value: unknown): value is string[] => Array.isArray(value) && value.length > 0 && value.every((t) => typeof t === "string" && THREAD_ID.test(t));
export const ASK_KEY_ERROR = "Use a short key with letters, digits, hyphens or underscores.";
export const ASK_STATES = ["in-progress", "open", "complete"] as const;
export const isAskState = (value: unknown): value is InboxCoordinatorAsk["state"] => ASK_STATES.some((state) => state === value);
export const isAskKey = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(value);

/**
 * One goal (an ask), the same shape in every answer that has one (`asks`, `asks <key>`, `ask`, `coordinators <name>`).
 * `asks <key>` adds to it: the details' text, and the person's message's time and words.
 */
export function goalOf(ask: InboxCoordinatorAsk, nameOf: (threadId: string) => string) {
  return {
    key: ask.key,
    name: ask.name,
    state: ask.state,
    result: ask.result ?? null,
    answer: ask.answer ? { id: ask.answer.message_id, thread: ask.answer.thread_id } : null,
    now: ask.now ?? null,
    quote: ask.quote ?? null,
    links: ask.links ?? [],
    pictures: ask.pictures ?? [],
    details: ask.details_at ? { at: ask.details_at } : null,
    threads: (ask.threads ?? []).map((id) => ({ id, name: nameOf(id) })),
    message: { id: ask.message_id },
  };
}
export type CoordinatorGoalOut = ReturnType<typeof goalOf>;

/** An ask's details, cleaned and whole: no length limit. Null when nothing is left, which clears them. */
export const askDetailsText = (value: unknown): string | null => cleanLines(value, Number.POSITIVE_INFINITY);

/** The most asks one window read names, and the most characters of each one's details it is given: far past what a tooltip shows. */
export const ASK_DETAILS_READ_KEYS = 50;
export const ASK_DETAILS_READ_CHARS = 20_000;

/** The keys a read names (`keys=a,b`), or null when they are not 1 to `ASK_DETAILS_READ_KEYS` keys. */
export function askDetailsKeysOf(value: string | null): string[] | null {
  const keys = [...new Set((value ?? "").split(","))];
  return keys.length <= ASK_DETAILS_READ_KEYS && keys.every(isAskKey) ? keys : null;
}

/** A goal's keeps from the file: each a fact, a why and a time; the rest passed over, the newest `GOAL_KEPT_MAX` kept. */
function goalKeptOf(value: unknown): InboxCoordinatorGoalKeep[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((k) => {
      if (!k || typeof k !== "object" || typeof k.fact !== "string" || typeof k.at !== "string") return [];
      const why = cleanLine(k.why, COORDINATOR_CAPS.status_line);
      return why ? [{ fact: k.fact.slice(0, 2000), why, at: k.at, ...(typeof k.waits_on === "string" ? { waits_on: k.waits_on.slice(0, 200) } : {}) }] : [];
    })
    .slice(-GOAL_KEPT_MAX);
}

/** A goal's folds from the file: each with the goal folded in (read as any goal), the rest passed over. */
function goalFoldsOf(value: unknown): InboxCoordinatorFold[] {
  if (!Array.isArray(value)) return [];
  const text = (t: unknown) => (typeof t === "string" ? t : null);
  return value
    .flatMap((f) => {
      if (!f || typeof f !== "object" || typeof f.at !== "string") return [];
      const [goal] = coordinatorAsksOf([f.goal]);
      const threads = isAskThreads(f.threads) ? [...f.threads] : [];
      const index = Number.isSafeInteger(f.index) && f.index >= 0 ? { index: f.index as number } : {};
      const block = typeof f.block === "string" ? { block: f.block } : {};
      const links = Array.isArray(f.links) && f.links.every((link: unknown) => typeof link === "string") ? { links: f.links as string[] } : {};
      const after = f.after === null || isAskKey(f.after) ? { after: f.after as string | null } : {};
      return goal ? [{ goal, details: text(f.details), threads, own_details: text(f.own_details), at: f.at, ...index, ...block, ...links, ...after }] : [];
    });
}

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
      const text = cleanLine(entry.result?.text, 320);
      const ids = entry.result?.media;
      const media = Array.isArray(ids) && ids.length <= 2 && ids.every(isInboxAttachmentId) ? ids : [];
      const now = cleanLine(entry.now?.text, GOAL_NOW_MAX);
      const quote = cleanLine(entry.quote, GOAL_QUOTE_MAX);
      const links = goalLinksOf(entry.links);
      const pictures = goalPicturesOf(entry.pictures);
      const given = { ...(now && typeof entry.now.at === "string" ? { now: { text: now, at: entry.now.at } } : {}), ...(quote ? { quote } : {}), ...(links.length ? { links } : {}), ...(pictures.length ? { pictures } : {}) };
      const kept = goalKeptOf(entry.kept);
      const named = entry.named && typeof entry.named === "object" && typeof entry.named.fact === "string" && Number.isSafeInteger(entry.named.times) && entry.named.times > 0 && typeof entry.named.at === "string" ? { fact: entry.named.fact.slice(0, 2000), times: entry.named.times, at: entry.named.at } : null;
      const folded = goalFoldsOf(entry.folded);
      const why = cleanLine(entry.paused?.why, COORDINATOR_CAPS.status_line);
      const paused = why && typeof entry.paused.at === "string" ? { why, at: entry.paused.at } : null;
      const { thread_id: in_thread, message_id: told } = entry.answer ?? {};
      const answer = state === "complete" && typeof in_thread === "string" && THREAD_ID.test(in_thread) && typeof told === "string" && THREAD_ID.test(told) ? { thread_id: in_thread, message_id: told } : null;
      const completed = state === "complete" && typeof entry.completed_at === "string" ? entry.completed_at : null;
      asks.set(key, { ...(text ? { result: { text, media } } : {}), ...given, key, state, message_id, name, ...(threads ? { threads } : {}), ...(kept.length ? { kept } : {}), ...(named ? { named } : {}), ...(folded.length ? { folded } : {}), ...(paused && state !== "complete" ? { paused } : {}), ...(answer ? { answer } : {}), ...(completed ? { completed_at: completed } : {}) });
    }
  }
  return [...asks.values()];
}

/**
 * How long the person's words wait before a check counts them as having no ask: the coordinator logs each request in
 * the turn their words wake it, so a check that lands inside that turn says nothing of them yet.
 */
export const COORDINATOR_ASK_GRACE_MS = 5 * 60_000;

/** A question that points at a reply of the person's: sent in it, or marked by its agent as answered in it; `by`, who asked it. */
export interface CoordinatorAnsweredBy {
  sent_reply_id?: string | null;
  answered_in_reply?: { reply_id: string } | null;
  by: InboxAuthor;
}

/**
 * The person's own words in the chat: a send of theirs (`isInboxPersonSend`: never the Inbox's notices, the watch's
 * checks and reminders, a routine's run, a 👍 or an action item's report), and not an answer: a permission card's, a
 * reply its agent marked as the answer to its question, or a card's answers sent with no words beside them (an action
 * item done in the same Send included). Words typed beside a card's answers count: they may ask for something more.
 * `answered`: the questions that point at the message, which the store reads from its own index, so a check never walks
 * the chat for them. The words are read as the Last sent view reads them: without the store's lead line, the action
 * items' report (`withoutInboxActionsSection`) and the answers.
 */
export function isCoordinatorPersonWords(message: Parameters<typeof isInboxPersonSend>[0] & { id: string }, answered: readonly CoordinatorAnsweredBy[]): boolean {
  // Its first words when another agent made it for the person: that agent's.
  if (!isInboxPersonSend(message) || message.coordinator_note?.kind === "made") return false;
  for (const question of answered) {
    if (question.answered_in_reply?.reply_id === message.id) return false;
    if (question.sent_reply_id !== message.id) continue;
    if (question.by.kind === "agent" && isInboxPermissionSession(question.by.session)) return false;
    if (!replyWords(withoutInboxActionsSection(message.body)).trim()) return false;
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
 * The chat's asks as a check reads them at `at`: `words`, the person's own messages in its window (oldest first;
 * store.coordinatorPersonWords), those with no ask, and the asks not complete, the oldest dated by `askedAt` (when an
 * ask's message was written, null when it is not there). A window runs from the last check to now, each end
 * `COORDINATOR_ASK_GRACE_MS` back, so consecutive checks name each message once. Reads nothing else of the chat.
 */
export function coordinatorAskCheck(input: { words: readonly string[]; asks: readonly InboxCoordinatorAsk[]; askedAt: (messageId: string) => number | null; at: number }): CoordinatorAskCheck {
  const logged = new Set(input.asks.map((ask) => ask.message_id));
  const open = input.asks.filter((ask) => ask.state !== "complete");
  const times = open.map((ask) => input.askedAt(ask.message_id)).filter((t): t is number => t !== null && Number.isFinite(t));
  return { unlogged: input.words.filter((id) => !logged.has(id)), open: open.length, oldest_ms: times.length ? Math.max(0, input.at - Math.min(...times)) : null };
}
