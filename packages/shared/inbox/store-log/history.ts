/**
 * The facts the store reads from the ORDER of its lines, not from any one record: when a thread was archived,
 * whether its address moved, where a name started routing, a message's first-line hashtags, a card's last real
 * change and the card as the Board reads it, a PR add or remove, as the store's replay of every line
 * (`InboxStore.apply`) works them out.
 *
 * Each function takes the record's previous line (what the store held before this one) and the new one.
 */
import { isAgentAuthor } from "@plannotator/core/inbox-types";
import {
  inboxCardDonePrs,
  inboxHashtags,
  inboxThreadNameKey,
  isInboxCardSeenOnlyChange,
  isInboxCardPriorityOnlyChange,
  isInboxCardRouteOnlyChange,
  readInboxCard,
  type InboxCard,
  type InboxMessage,
  type InboxThreadPull,
} from "@plannotator/core/inbox-types";
import type { InboxThreadPullEvent } from "../store";

/**
 * A resolved message's archive line after `next` (written at `seq`): the line whose `resolved_at` differs from
 * the one before it. `before`: the previous line's `resolved_at`; `had`: the archive seq known before. Null: open.
 */
export function archiveSeqAfter(before: string | null | undefined, had: number | null, next: InboxMessage, seq: number): number | null {
  if (next.resolved_at == null) return null;
  return before !== next.resolved_at || had === null ? seq : had;
}

/** "Send to another session" moved a thread the person started: a later root line names another `to.session`. */
export function movesAddress(prev: InboxMessage | undefined, next: InboxMessage): boolean {
  return !!prev && !!next.started_by_person && !!prev.to && !!next.to && prev.to.session !== next.to.session;
}

/** An agent named a thread the person started, at this line: from here on the name routes (`sendMessage`). */
export function agentNamesHere(prev: InboxMessage | undefined, next: InboxMessage): boolean {
  return !!prev && !!next.started_by_person && !!next.thread_name && next.named_by?.kind === "agent" && prev.named_by?.kind !== "agent";
}

/**
 * The person renamed a thread at this line (`renameThread`, Rename… in its ⋯ menu): a later root line whose name the
 * person gave and that differs from the one before it. Compose's own name is on the root's first line, never here.
 */
export function personRenamesHere(prev: InboxMessage | undefined, next: InboxMessage): boolean {
  return !!prev && next.thread_id === next.id && !!next.thread_name && next.named_by?.kind === "person" && prev.thread_name !== next.thread_name;
}

/**
 * The root's name came from an agent's `rename_thread` (`renameThreadByAgent`): its `named_by` names the root itself,
 * where a reply's naming (`sendMessage`) names that reply.
 */
export function agentToolNamed(message: InboxMessage): boolean {
  return message.named_by?.kind === "agent" && message.named_by.message_id === message.id;
}

/**
 * An agent renamed a thread at this line (`renameThreadByAgent`, `rename_thread` tool): a later root line whose name
 * an agent changed from what it had before. Never a reply's naming (`agentNamesHere`).
 */
export function agentRenamesHere(prev: InboxMessage | undefined, next: InboxMessage): boolean {
  return !!prev && next.thread_id === next.id && !!next.thread_name && agentToolNamed(next) && prev.thread_name !== next.thread_name;
}

/**
 * The name a root's FIRST line gives it, or null: an agent's thread routes by it; a thread the person started
 * only keeps another open thread from taking it (`routes: false`).
 */
export function firstLineName(first: InboxMessage): { name: string; routes: boolean } | null {
  if (first.thread_id !== first.id) return null;
  if (!isAgentAuthor(first.author)) return first.started_by_person && first.thread_name ? { name: first.thread_name, routes: false } : null;
  return first.thread_name != null ? { name: first.thread_name, routes: true } : null;
}

/** The routing key a name is kept under: one per project folder. */
export function threadNameIndexKey(projectId: string, name: string): string {
  return `${projectId}\0${inboxThreadNameKey(name)}`;
}

/** A `#` and then a letter or digit: every hashtag starts so, and most bodies (a `## heading` is none) have none. */
const TAG_START = /#[\p{L}\p{N}]/u;

/** The hashtag keys a message's FIRST line carries (the Board's `#` tags), each once. */
export function firstLineTagKeys(first: InboxMessage): string[] {
  // The parser blanks code and links before it looks, which costs on every message: skipped when no tag can start.
  if (typeof first.body !== "string" || !TAG_START.test(first.body)) return [];
  return [...new Set(inboxHashtags(first.body).map((tag) => tag.key))].filter((key) => !!key);
}

/**
 * A card line as the Board reads it, given the card it read before (`prev`): old shapes in today's columns, a card
 * in Done holding every PR it links, `done_prs`, `initiative` and `priority` kept from before when an older Inbox left them
 * out. `heard`: the line is a real change (a drop's seen mark is not), so the card's unread seq moves to it.
 */
export function cardAfter(prev: InboxCard | undefined, raw: InboxCard): { card: InboxCard; heard: boolean } {
  let card = readInboxCard(raw);
  if (card.column === "done") card = { ...card, done_prs: inboxCardDonePrs(card, card.done_prs ?? prev?.done_prs) };
  else if (card.done_prs === undefined && prev?.done_prs) card = { ...card, done_prs: prev.done_prs };
  if (raw.initiative === undefined && prev?.initiative) card = { ...card, initiative: prev.initiative };
  if (raw.priority === undefined && prev?.priority) card = { ...card, priority: prev.priority };
  // The history a moved card brought is read from its line on disk when the card is opened, never held.
  if (card.moved_from?.history) {
    const { history: _history, ...from } = card.moved_from;
    card = { ...card, moved_from: from };
  }
  return { card, heard: !prev || !(isInboxCardSeenOnlyChange(prev, card) || isInboxCardPriorityOnlyChange(prev, card) || isInboxCardRouteOnlyChange(prev, card)) };
}

/** The PR event a thread-pull line is (an add, a remove, a re-add), or null for a state line, which is no event. */
export function pullEventOf(prev: InboxThreadPull | undefined, record: InboxThreadPull, seq: number): InboxThreadPullEvent | null {
  const live = record.removed_at === undefined;
  const wasLive = prev ? prev.removed_at === undefined : false;
  if (prev && live === wasLive && (!live || prev.added_at === record.added_at)) return null;
  return live
    ? { seq, at: record.added_at, op: "add", pull: record.pull, by: record.added_by }
    : { seq, at: record.removed_at!, op: "remove", pull: record.pull, by: record.removed_by! };
}
