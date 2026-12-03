/**
 * Comment sends of the Plannotator Inbox (experimental "persistent-comments"):
 * the person's comments, their replies under a comment and their sub-threads
 * (inbox-comment-threads.ts) reach an agent session as a record of their own,
 * never as a message of the thread, so the thread keeps only the
 * conversation. One record per agent session a press reaches, linked by
 * `batch`; the store keeps them in their own file (`comment-sends.jsonl`),
 * which an older Inbox skips.
 *
 * - `now` sends one draft at once and leaves the round open; `round` (the
 *   person's Finish) sends every draft left and ends the round, naming the
 *   threads still open by id. The round is the count of Finishes before it,
 *   plus one, continuing the rounds the person's replies carried before
 *   (`inboxCommentRoundNow`).
 * - A thread is live when the person turned Live on (the record's
 *   `live_at`, inboxLiveCommentThreads): their next replies in it go on their
 *   own. A send never makes a thread live.
 * - Each element a send carries has a status the send gives it: pending,
 *   delivered, read, working, replied (`inboxCommentSendStatus`).
 * - The text an agent reads is composed here from the records
 *   (`inboxCommentSendText`), so the window, a phone and a terminal client
 *   send the same words.
 * - The thread view (`inboxCommentThreadView`): the comment threads as a
 *   tree, versioned, built from the thread model with nothing of its own
 *   (drafts, statuses, folds and live threads included), for any client to
 *   draw.
 *
 * The rules are the review loop's, shared with every other client
 * (review-loop-threads.ts); the Inbox keeps its names and reads its records
 * through `INBOX_COMMENT_READING`.
 *
 * Browser-safe and zero-dep.
 */

import type { InboxAnnotationRecord, InboxCommentReplyRecord } from "./inbox-attachments";
import {
  INBOX_COMMENT_READING,
  inboxCommentRoundNow,
  inboxCommentRounds,
  inboxCommentThreads,
  inboxCommentWrites,
  isInboxCommentAskedAgain,
  type InboxCommentAnchor,
  type InboxCommentRoundSend,
  type InboxCommentEntryDetail,
  type InboxCommentThread,
  type InboxCommentThreadMessage,
} from "./inbox-comment-threads";
import { diagramAnchorLocationLine, parseDiagramAnchor } from "./diagram-anchor";
import type { InboxDeliverNowBy } from "./inbox-delivery";
import { inboxAgentName, type InboxDelivery, type InboxMessage, type InboxTag } from "./inbox-types";
import {
  REVIEW_SEND_TITLE,
  REVIEW_THREAD_VIEW_VERSION,
  isReviewLiveSettable,
  isReviewSendId,
  REVIEW_LIVE_MODE_OFF,
  reviewDraftIsLive,
  reviewLiveThreads,
  reviewSendId,
  reviewSendStatus,
  reviewSendText,
  reviewThreadView,
  type ReviewLiveModeNow,
  type ReviewReplyNode,
  type ReviewSendStatus,
  type ReviewThreadNode,
  type ReviewThreadView,
} from "./review-loop-threads";
import { inboxWordsRecipient, type WordsTargetMessage } from "./inbox-words-target";

/** `now`: one draft at once, the round stays open; `round`: the person's Finish, every draft left, and the round ends. */
export type InboxCommentSendMode = InboxCommentRoundSend["mode"];

/** One comment send: what one press sends one agent session. Its own record kind, `comment_send`. */
export interface InboxCommentSend {
  /** `snd_<ULID>` (inboxCommentSendId). */
  id: string;
  project_id: string;
  thread_id: string;
  /** Shared by the sends of one press, one per session it reaches. */
  batch: string;
  /** The agent session it goes to: the one whose message or file the comments are on. */
  to: { host: string | null; session: string };
  /** The sessions its comments tag with `@`, each handed it too, with a delivery of its own. */
  tags?: InboxTag[];
  /** The round it was sent in: `inboxCommentRoundNow` when it was written. */
  round: number;
  mode: InboxCommentSendMode;
  /**
   * The comments it carries, by id: the drafts it sent (each record's
   * `sent_reply_id` is then this send's id) and, on a Finish, the threads
   * still open that went to this session before, named only.
   */
  comments: string[];
  /** The person's message carrying the words sent with it (a mixed send); its text follows them. Null otherwise. */
  with_message: string | null;
  /** The sender's idempotency key, when one was given: a retry of the same press writes nothing new. */
  idempotency_key: string | null;
  created_at: string;
  /** The person asked for it to go into the running turn (as a reply's `deliver_now_at`). */
  deliver_now_at?: string | null;
  /** Who asked for `deliver_now_at`: the person, or the Inbox after the wait (as a reply's `deliver_now_by`). */
  deliver_now_by?: InboxDeliverNowBy | null;
  /** It reached its session, through the session's connection. */
  delivery?: InboxDelivery | null;
  /** Its session read it (read_thread), with or without a delivery. */
  read_at?: string | null;
}

/** A new comment send's id. */
export function inboxCommentSendId(now?: number): string {
  return reviewSendId(now);
}

export function isInboxCommentSendId(value: unknown): value is string {
  return isReviewSendId(value);
}

/** Whether a stored line's record reads as a comment send (a reader skips one that does not). */
export function isInboxCommentSendRecord(value: unknown): value is InboxCommentSend {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const to = record.to as Record<string, unknown> | null | undefined;
  const nullableText = (field: unknown) => field === null || typeof field === "string";
  const optional = (field: unknown, check: (value: unknown) => boolean) => field === undefined || field === null || check(field);
  return (
    isInboxCommentSendId(record.id) &&
    [record.project_id, record.thread_id, record.batch, record.created_at].every((field) => typeof field === "string") &&
    !!to &&
    typeof to === "object" &&
    typeof to.session === "string" &&
    nullableText(to.host) &&
    Number.isInteger(record.round) &&
    (record.round as number) >= 1 &&
    (record.mode === "now" || record.mode === "round") &&
    Array.isArray(record.comments) &&
    record.comments.every((id) => typeof id === "string") &&
    nullableText(record.with_message) &&
    nullableText(record.idempotency_key) &&
    optional(record.tags, Array.isArray) &&
    optional(record.deliver_now_at, (field) => typeof field === "string") &&
    optional(record.delivery, (field) => typeof field === "object" && typeof (field as Record<string, unknown>).at === "string") &&
    optional(record.read_at, (field) => typeof field === "string")
  );
}

/** Whether a comment record is a draft a send can carry: not sent, not removed, and not on a guided review (its comments go with the person's verdict). */
export function isInboxCommentSendable(record: Pick<InboxAnnotationRecord, "sent_reply_id" | "removed_at" | "guide">): boolean {
  return record.sent_reply_id === null && record.removed_at === null && !record.guide;
}

/**
 * The threads a Finish to `session` names as still open: those sent to that
 * session before (`sentTo` names the session a thread's carrier went to, a
 * comment send's `to` or the person's reply's recipient), still open, never a
 * guided review's comment. Their words are not sent again: the agent has them.
 */
export function inboxOpenCommentsToName(threads: readonly InboxCommentThread[], session: string, sentTo: (carrier: string) => string | null): InboxCommentThread[] {
  return threads.filter((thread) => isInboxCommentAskedAgain(thread) && sentTo(thread.reply_id) === session);
}

/** Whether the person can turn Live on or off on a comment record: a sent comment or sub-thread, not removed (never a draft, never a reply). */
export function isInboxCommentLiveSettable(record: Pick<InboxAnnotationRecord, "re" | "sent_reply_id" | "removed_at">): boolean {
  return isReviewLiveSettable(record);
}

/**
 * The live threads, by id: each sent comment or sub-thread the person turned
 * Live on (`live_at`, the store's `setAnnotationLive`), or live by the
 * thread's Live mode (`mode`, the store's `setThreadLiveMode`) unless turned
 * Unlive since: the review loop's rule (review-loop-threads.ts `reviewLiveThreads`).
 * A sub-thread has its own Live. The person's next replies in a live thread
 * go on their own (`inboxCommentDraftIsLive`).
 */
export function inboxLiveCommentThreads(
  records: readonly Pick<InboxAnnotationRecord, "id" | "re" | "sent_reply_id" | "removed_at" | "live_at" | "unlive_at">[],
  mode: ReviewLiveModeNow = REVIEW_LIVE_MODE_OFF,
): Set<string> {
  return reviewLiveThreads(records, mode);
}

/** Whether a draft goes on its own, as a `now` send, as soon as it is saved (review-loop-threads.ts `reviewDraftIsLive`): a reply under a live thread, or a new comment or sub-thread while the thread's Live mode is on. */
export function inboxCommentDraftIsLive(
  draft: Pick<InboxAnnotationRecord, "re" | "parent" | "sent_reply_id" | "removed_at">,
  live: ReadonlySet<string>,
  mode: ReviewLiveModeNow = REVIEW_LIVE_MODE_OFF,
): boolean {
  return reviewDraftIsLive(draft, live, mode);
}

/** The agent session a comment send goes to. */
export type InboxCommentSendAddress = InboxCommentSend["to"];

/**
 * Where the drafts of one press go, one group per agent session, as the
 * window's Send routes the comments it carries (packages/inbox/sendTargets.ts
 * `routeSendAnnotations`): a comment on an agent's message, and a reply or
 * sub-thread under one (they keep its place), goes to the session that wrote
 * that message; any other, on a file or a guided review, to the session the
 * person's words go to (`words`), whose group comes last. A draft with
 * nowhere to go is in a group whose `to` is null.
 */
export function inboxCommentSendRoutes<R extends Pick<InboxAnnotationRecord, "message" | "message_id">>(
  drafts: readonly R[],
  messageOf: (id: string) => WordsTargetMessage | undefined,
  words: InboxCommentSendAddress | null,
): { to: InboxCommentSendAddress | null; drafts: R[] }[] {
  const keyOf = (to: InboxCommentSendAddress | null) => (to ? `${to.host ?? ""}\0${to.session}` : "");
  const groups = new Map<string, { to: InboxCommentSendAddress | null; drafts: R[] }>();
  for (const draft of drafts) {
    const message = draft.message ? messageOf(draft.message_id) : undefined;
    const to = (message?.author.kind === "agent" ? inboxWordsRecipient(message) : null) ?? words;
    const key = keyOf(to);
    const group = groups.get(key) ?? groups.set(key, { to, drafts: [] }).get(key)!;
    group.drafts.push(draft);
  }
  const last = groups.get(keyOf(words));
  return last ? [...[...groups.values()].filter((group) => group !== last), last] : [...groups.values()];
}

/** What became of an element a send carried, as the person sees it: never words for the agent. */
export type InboxCommentSendStatus = ReviewSendStatus;

/**
 * The status a send gives an element it carried, for its session: `replied`
 * once an agent replied under its thread after the send reached that session
 * (`lastAgentReplyAt`, the newest agent's reply there; a reply before it
 * answered something else); else `working` while that session, which the
 * send reached, is busy (`busy`: the caller knows the session's state); else
 * `read` (read_thread showed it), `delivered`, or `pending`.
 */
export function inboxCommentSendStatus(send: Pick<InboxCommentSend, "to" | "delivery" | "read_at">, lastAgentReplyAt: string | null, busy: boolean): InboxCommentSendStatus {
  return reviewSendStatus(send, lastAgentReplyAt, busy);
}

/** What a thread's header counts of its comment threads (`inboxCommentRoundCount`). */
export interface InboxCommentRoundCount {
  /** The round under way (`inboxCommentRoundNow`). */
  round: number;
  /** A send went in the round under way: the person's Finish ends it, drafts or none. */
  started: boolean;
  /** The sent threads, comments and sub-threads, still open (never a guided review's). */
  open: number;
}

/**
 * The thread's comment rounds as any client counts them for its header
 * ("Round 2 · 3 open") and to offer the Finish: the round under way, whether
 * a send already went in it, and the sent threads still open. Informative
 * only: nothing of it reaches the agent.
 */
export function inboxCommentRoundCount(input: {
  messages: readonly InboxCommentThreadMessage[];
  /** The thread's comment records (the sent ones count; drafts are left out). */
  records: readonly InboxAnnotationRecord[];
  agentReplies?: readonly InboxCommentReplyRecord[];
  sends?: readonly InboxCommentSend[];
}): InboxCommentRoundCount {
  const sends = input.sends ?? [];
  const agentReplies = input.agentReplies ?? [];
  const rounds = inboxCommentRounds(input.messages, input.records, sends, agentReplies);
  const round = inboxCommentRoundNow(input.messages, input.records, sends, agentReplies);
  const open = inboxCommentThreads(input.messages, input.records, agentReplies, sends).filter(isInboxCommentAskedAgain).length;
  return { round, started: sends.some((send) => rounds.get(send.id) === round), open };
}

/** The title of the text a comment send gives the agent. */
export const INBOX_COMMENT_SEND_TITLE = REVIEW_SEND_TITLE;

/**
 * What one session reads of its sends, oldest first (one, or the ones not yet
 * delivered that one delivery takes together), composed from the records:
 * after the words of a mixed send (`words`), a section with what the round
 * is, one entry per comment, reply and sub-thread the sends carried (its id,
 * where it is, the words it is on, its text; a sub-thread with the words its
 * passage is in, from `agentReplies` and the sent records), and, after a
 * Finish, the threads still open named by id and counted, their words not
 * repeated. A `now` send says the round is still open.
 */
export function inboxCommentSendText(input: {
  sends: readonly InboxCommentSend[];
  /** The thread's comment records. */
  records: readonly InboxAnnotationRecord[];
  agentReplies?: readonly InboxCommentReplyRecord[];
  /** The project's root: a file's place is shown from it. */
  root: string;
  words?: string;
  /** What the caller knows of each entry beyond its record (`inboxCommentEntry`'s `detail`): its lines in the file, its notes. */
  detail?: (record: InboxAnnotationRecord) => InboxCommentEntryDetail;
}): string {
  return reviewSendText(INBOX_COMMENT_READING, { ...input, how: { read: "read_thread has their words and replies." } });
}

/** The thread view's shape: a client checks it before it reads the rest. */
export const INBOX_COMMENT_THREAD_VIEW_VERSION = REVIEW_THREAD_VIEW_VERSION;

/**
 * One reply under a thread in the view, with the sub-threads on its words
 * (review-loop-threads.ts `ReviewReplyNode`): `author_name` names an agent as
 * people read it, null for the person's; `replies` is for a source whose
 * replies nest (the document editor's `inReplyTo` chains), which the Inbox
 * never fills.
 */
export type InboxCommentReplyNode = ReviewReplyNode<InboxCommentAnchor>;

/** One thread in the view: a comment, or a sub-thread under the message whose passage it is on. */
export type InboxCommentThreadNode = ReviewThreadNode<InboxCommentAnchor>;

/** The comment threads of an Inbox thread, as any client draws them. */
export type InboxCommentThreadView = ReviewThreadView<InboxCommentAnchor>;

/**
 * The comment threads as a tree, from the thread model
 * (`inboxCommentThreads`, drafts included: rounds, state, place, replies,
 * unanchored) plus what the sends give: each element's status (`busy` names
 * the sessions in a turn now); whether a thread is live (its record's
 * `live_at`); and whether each thread is folded. It shows what it is given: the person's drafts among
 * `records` are listed (`draft`) and open a resolved comment again, as in
 * the window; without them it is what was sent. A sub-thread sits under the
 * message it is on, at any depth; one whose message is gone, or that a
 * broken writer left in a loop, sits at the top.
 */
export function inboxCommentThreadView(input: {
  messages: readonly InboxCommentThreadMessage[];
  records: readonly InboxAnnotationRecord[];
  agentReplies?: readonly InboxCommentReplyRecord[];
  sends?: readonly InboxCommentSend[];
  busy?: (session: string) => boolean;
  /** The thread's Live mode in force (review-loop-threads.ts `reviewLiveModeOf`); off when absent. */
  liveMode?: ReviewLiveModeNow;
}): InboxCommentThreadView {
  const agentReplies = input.agentReplies ?? [];
  return reviewThreadView(INBOX_COMMENT_READING, {
    records: input.records,
    agentReplies,
    sends: input.sends,
    messages: inboxCommentWrites(input.messages, agentReplies),
    busy: input.busy,
    agentName: inboxAgentName,
    liveMode: input.liveMode,
  });
}

// ──────────── Delivery (the wake): what a session's connection hands over ────────────

/**
 * One item a session's wake hands over, oldest first: the person's message
 * (`message`) with the comment sends that ride it (its words' sends, and,
 * when the connection takes them together, the thread's other sends waiting
 * for that session), or comment sends alone (`message` null). `id` is the
 * message's, or the oldest send's: the wake's command carries it, and
 * `reply_to` takes it.
 */
export interface InboxWakeItem {
  id: string;
  thread_id: string;
  message: InboxMessage | null;
  sends: InboxCommentSend[];
}

/** What a send records for one session: its own fields for its recipient, a tag's for a session it tags. */
export type InboxCommentSendMark = Pick<InboxCommentSend, "delivery" | "read_at" | "deliver_now_at" | "deliver_now_by">;

/** A send's mark for `session` (its own, or the tag's), or null when the send does not go to that session. */
export function inboxCommentSendMark(send: InboxCommentSend, session: string): InboxCommentSendMark | null {
  if (send.to.session === session) return send;
  return send.tags?.find((tag) => tag.session === session) ?? null;
}

/** The send with `patch` on its mark for `session` (its own fields, or that tag's). */
export function inboxCommentSendMarked(send: InboxCommentSend, session: string, patch: Partial<InboxCommentSendMark>): InboxCommentSend {
  if (send.to.session === session) return { ...send, ...patch };
  return { ...send, tags: (send.tags ?? []).map((tag) => (tag.session === session ? { ...tag, ...patch } : tag)) };
}

/**
 * What `session`'s wake hands over, oldest first by `seqOf`: each of the
 * person's messages waiting for it, with the sends its words carry
 * (`with_message`), and each send waiting alone. `together` (a connection
 * that posts `sends` back with `delivered`): a thread's sends go as one
 * item, riding its first item with sends of its own, never mixing what goes
 * to the session as the recipient with what only tags it.
 */
export function inboxWakeItems(
  session: string,
  messages: readonly InboxMessage[],
  sends: readonly InboxCommentSend[],
  options: { together: boolean; seqOf: (id: string) => number },
): InboxWakeItem[] {
  const { seqOf } = options;
  const items: InboxWakeItem[] = messages.map((message) => ({ id: message.id, thread_id: message.thread_id, message, sends: [] }));
  const byMessage = new Map(items.map((item) => [item.id, item]));
  const own = (send: InboxCommentSend) => send.to.session === session;
  const alone: InboxCommentSend[] = [];
  for (const send of [...sends].sort((a, b) => seqOf(a.id) - seqOf(b.id))) {
    const words = send.with_message ? byMessage.get(send.with_message) : undefined;
    if (words) words.sends.push(send);
    else alone.push(send);
  }
  for (const send of alone) {
    const joined = options.together ? items.find((item) => item.thread_id === send.thread_id && item.sends.length > 0 && own(item.sends[0]!) === own(send)) : undefined;
    if (joined) joined.sends.push(send);
    else items.push({ id: send.id, thread_id: send.thread_id, message: null, sends: [send] });
  }
  // A message's item keeps its message's place: a send that waited and rides it never brings its words ahead of words written before them.
  const first = (item: InboxWakeItem) => (item.message ? seqOf(item.message.id) : Math.min(...item.sends.map((send) => seqOf(send.id))));
  for (const item of items) item.sends.sort((a, b) => seqOf(a.id) - seqOf(b.id));
  return items.sort((a, b) => first(a) - first(b));
}

/** The `comments` field of a wake's command: the sends it delivers (frozen when the command is made), their round and mode, how many comments they carry. */
export interface InboxCommentsWake {
  sends: string[];
  round: number;
  mode: InboxCommentSendMode;
  count: number;
}

/**
 * The `comments` field for the sends one command delivers, oldest first (the
 * order given, the store's): their ids, the newest send's round and mode,
 * and the comments, replies and sub-threads they carry (`records`, the
 * thread's comment records; the threads a Finish only names are not
 * counted).
 */
export function inboxCommentsWake(sends: readonly InboxCommentSend[], records: readonly Pick<InboxAnnotationRecord, "sent_reply_id" | "removed_at">[]): InboxCommentsWake {
  const ids = new Set(sends.map((send) => send.id));
  const last = sends.at(-1)!;
  return {
    sends: sends.map((send) => send.id),
    round: last.round,
    mode: last.mode,
    count: records.filter((record) => record.removed_at === null && record.sent_reply_id !== null && ids.has(record.sent_reply_id)).length,
  };
}

/**
 * The lines of `text` a document comment's words are on (from 1), or null
 * when they are not there as written: the words whole, else their first and
 * last lines, in that order. The words are the rendered text the person
 * selected, so a formatted span may not be found; the entry then names no
 * lines.
 */
export function inboxQuoteLines(text: string, quote: string): [number, number] | null {
  const lineAt = (index: number) => text.slice(0, index).split("\n").length;
  const words = quote.replace(/\r\n?/g, "\n").trim();
  if (!words) return null;
  const whole = text.indexOf(words);
  if (whole >= 0) return [lineAt(whole), lineAt(whole + words.length)];
  const lines = words.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return null;
  const first = text.indexOf(lines[0]!);
  const last = first < 0 ? -1 : text.indexOf(lines.at(-1)!, first + lines[0]!.length);
  return first >= 0 && last >= 0 ? [lineAt(first), lineAt(last)] : null;
}

const ENTRY_NOTE_MAX = 300;

function noteLine(value: string): string {
  const line = value.replace(/\s+/g, " ").replace(/`+/g, "'").trim();
  return line.length > ENTRY_NOTE_MAX ? `${line.slice(0, ENTRY_NOTE_MAX - 1)}…` : line;
}

/** A pinpointed HTML element, as one line: its path (or tag) and accessible name, else its selector. */
function elementNote(context: unknown, anchor: unknown): string | null {
  const c = context && typeof context === "object" ? (context as Record<string, unknown>) : null;
  const where = typeof c?.path === "string" && c.path ? c.path : typeof c?.tag === "string" ? c.tag : null;
  const selector = anchor && typeof anchor === "object" && typeof (anchor as Record<string, unknown>).selector === "string" ? ((anchor as Record<string, unknown>).selector as string) : null;
  const name = typeof c?.name === "string" && c.name ? ` "${c.name}"` : "";
  if (where) return noteLine(`Element: ${where}${name}`);
  return selector ? noteLine(`Element: ${selector}`) : null;
}

/**
 * The lines a comment send's entry adds under its heading, from the record
 * alone: the part of a diagram it is on, the HTML element it pinpoints, the
 * images attached to it (their paths), and the agents it tags with `@`
 * (`tagNames` names their sessions; none without it). The window's export of
 * a comment says the same.
 */
export function inboxCommentEntryNotes(record: Pick<InboxAnnotationRecord, "annotation">, tagNames: (sessions: readonly string[]) => string[] = () => []): string[] {
  const annotation = record.annotation as Record<string, unknown>;
  const notes: string[] = [];
  const diagram = annotation.diagramAnchor === undefined ? null : parseDiagramAnchor(annotation.diagramAnchor);
  if (diagram) notes.push(noteLine(diagramAnchorLocationLine(diagram)));
  const element = elementNote(annotation.elementContext, annotation.htmlAnchor);
  if (element) notes.push(element);
  const images = Array.isArray(annotation.images)
    ? annotation.images.flatMap((image) => (image && typeof image === "object" && typeof (image as { path?: unknown }).path === "string" && (image as { path: string }).path ? [(image as { path: string }).path] : []))
    : [];
  if (images.length > 0) notes.push(`Images attached: ${images.join(", ")}`);
  const mentions = Array.isArray(annotation.mentions) ? annotation.mentions.filter((id): id is string => typeof id === "string" && id !== "") : [];
  const names = mentions.length > 0 ? tagNames(mentions) : [];
  if (names.length > 0) notes.push(`Tagged ${names.join(", ")}: ${names.length === 1 ? "it gets" : "they get"} this comment too.`);
  return notes;
}
