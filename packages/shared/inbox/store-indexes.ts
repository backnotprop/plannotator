/**
 * The small indexes over every message that the store reads instead of scanning every message (idempotency keys, what
 * waits to settle, sessions by host and machine, blobs and attachments), kept as each message line is applied: what
 * the previous record put in is taken out and what the new one puts in is added, so an index always says what a scan
 * of the latest records would. Kept by `InboxStore.apply`; `store-log/kept.test.ts` holds each to that scan.
 */
import { mayHoldInboxHtmlBlock } from "@plannotator/core/inbox-html-blocks";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { isPersonAuthor, type InboxMessage } from "@plannotator/core/inbox-types";
import { grillMeShown } from "./grill-me-tip";
import { lookMayStand } from "./looks";
import { revealDay } from "./reveals";
import { InboxUsageDays } from "./usage-days";
import { routinesIntroSend } from "./routines-intro";

let lastLow = 0;
function hash64(text: string): number {
  let h1 = 0x9e3779b9;
  let h2 = 0x85ebca6b;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  lastLow = h2 >>> 0;
  return h1 >>> 0;
}

/**
 * Idempotency keys to the records that carry them (directory entries), in the order they were first written. Keys
 * are kept as a 64-bit hash, so a hit is confirmed against the record it names.
 */
export class InboxKeyIndex {
  private count = 0;
  private high = new Uint32Array(256);
  private low = new Uint32Array(256);
  private value = new Int32Array(256);
  /** The next occurrence of the same key; -1 for the last. */
  private next = new Int32Array(256);
  private slots = new Int32Array(512).fill(-1);

  add(key: string, entry: number): void {
    const high = hash64(key);
    const low = lastLow;
    const head = this.head(high, low);
    if (head >= 0) {
      let at = head;
      for (;;) {
        if (this.value[at] === entry) return;
        if (this.next[at]! < 0) break;
        at = this.next[at]!;
      }
      // `push` can replace `this.next`, so read the array after the call.
      const added = this.push(high, low, entry);
      this.next[at] = added;
      return;
    }
    if ((this.count + 1) * 2 > this.slots.length) this.rehash(this.slots.length * 2);
    this.place(this.push(high, low, entry));
  }

  remove(key: string, entry: number): void {
    const high = hash64(key);
    for (let at = this.head(high, lastLow); at >= 0; at = this.next[at]!) if (this.value[at] === entry) this.value[at] = -1;
  }

  /** The entries a key may name, oldest first. */
  get(key: string): number[] {
    const high = hash64(key);
    const out: number[] = [];
    for (let at = this.head(high, lastLow); at >= 0; at = this.next[at]!) if (this.value[at]! >= 0) out.push(this.value[at]!);
    return out;
  }

  bytes(): number {
    return this.high.byteLength + this.low.byteLength + this.value.byteLength + this.next.byteLength + this.slots.byteLength;
  }

  private head(high: number, low: number): number {
    const mask = this.slots.length - 1;
    for (let slot = high & mask; ; slot = (slot + 1) & mask) {
      const at = this.slots[slot]!;
      if (at < 0 || (this.high[at] === high && this.low[at] === low)) return at;
    }
  }

  private push(high: number, low: number, entry: number): number {
    if (this.count === this.high.length) {
      const size = this.count * 2;
      const grow = <T extends Uint32Array | Int32Array>(a: T): T => {
        const b = new (a.constructor as new (n: number) => T)(size);
        b.set(a);
        return b;
      };
      this.high = grow(this.high);
      this.low = grow(this.low);
      this.value = grow(this.value);
      this.next = grow(this.next);
    }
    const at = this.count++;
    this.high[at] = high;
    this.low[at] = low;
    this.value[at] = entry;
    this.next[at] = -1;
    return at;
  }

  /** Only a key's first occurrence has a slot. */
  private place(at: number): void {
    const mask = this.slots.length - 1;
    let slot = this.high[at]! & mask;
    while (this.slots[slot]! >= 0) slot = (slot + 1) & mask;
    this.slots[slot] = at;
  }

  private rehash(size: number): void {
    const heads = new Set<number>();
    for (const at of this.slots) if (at >= 0) heads.add(at);
    this.slots = new Int32Array(size).fill(-1);
    for (const at of heads) this.place(at);
  }
}

/** A multiset of string keys: a key is in it while any record still puts it there. */
export class Counted {
  private readonly counts = new Map<string, number>();

  change(key: string, by: 1 | -1): void {
    const n = (this.counts.get(key) ?? 0) + by;
    if (n > 0) this.counts.set(key, n);
    else this.counts.delete(key);
  }

  has(key: string): boolean {
    return this.counts.has(key);
  }

  count(key: string): number {
    return this.counts.get(key) ?? 0;
  }

  keys(): IterableIterator<string> {
    return this.counts.keys();
  }

  /** The sessions of `host`, for a set of `host\0session` keys. */
  sessionsOf(host: string): Set<string> {
    const out = new Set<string>();
    const prefix = `${host}\0`;
    for (const key of this.counts.keys()) if (key.startsWith(prefix)) out.add(key.slice(prefix.length));
    return out;
  }
}

const hostSession = (host: string | null | undefined, session: string) => `${host ?? ""}\0${session}`;

export const blobsOf = (message: InboxMessage) => [
  ...(message.attachments ?? []).map((a) => a.sent_sha256),
  ...(message.inline_images ?? []).map((a) => a.sent_sha256),
  ...(message.guide ? [message.guide.sha256] : []),
];

const attachmentIdsOf = (message: InboxMessage) => [...(message.attachments ?? []), ...(message.inline_images ?? [])].map((a) => a.id);

function setWhile(set: Set<string>, id: string, keep: boolean): void {
  if (keep) set.add(id);
  else if (set.size > 0) set.delete(id);
}

const hasFiles = (m: InboxMessage) => (m.attachments?.length ?? 0) > 0 || (m.inline_images?.length ?? 0) > 0;

/** Whether two lines of a message put the same keys in the counted sets: most later lines change none of them. */
function sameCounted(prev: InboxMessage, next: InboxMessage, prevGhostSay: boolean, ghostSay: boolean): boolean {
  const a = prev.author;
  const b = next.author;
  if (prevGhostSay !== ghostSay || prev.wakes !== next.wakes || a.kind !== b.kind) return false;
  if (a.kind === "agent" && b.kind === "agent" && (a.host !== b.host || a.session !== b.session)) return false;
  if (prev.to?.host !== next.to?.host || prev.to?.session !== next.to?.session) return false;
  const tags = prev.tags ?? [];
  const nextTags = next.tags ?? [];
  if (tags.length !== nextTags.length || tags.some((t, i) => t.host !== nextTags[i]!.host || t.session !== nextTags[i]!.session || t.wakes !== nextTags[i]!.wakes)) return false;
  if (prev.guide?.sha256 !== next.guide?.sha256 || hasFiles(prev) !== hasFiles(next)) return false;
  if (!hasFiles(next)) return true;
  const files = blobsOf(prev);
  const nextFiles = blobsOf(next);
  return files.length === nextFiles.length && files.every((sha, i) => sha === nextFiles[i]);
}

/**
 * Where a message puts its sessions for `sessionMachine`: `h` an agent's own session written here (no machine), `r` a
 * person's root naming a session with no machine, `m` a session and the linked machine the message names it on (its
 * tags before its `to`, the first that names one).
 */
function placesOf(message: InboxMessage): string[] | null {
  const author = message.author;
  if (author.kind === "agent") {
    if (!author.session) return null;
    return [author.machine ? `m\0${author.session}\0${author.machine}` : `h\0${author.session}`];
  }
  if (!message.to && !message.tags?.length) return null;
  const out: string[] = [];
  if (message.id === message.thread_id) {
    const here = new Set<string>();
    if (message.to && !message.to.machine) here.add(message.to.session);
    for (const tag of message.tags ?? []) if (!tag.machine) here.add(tag.session);
    for (const session of here) out.push(`r\0${session}`);
  }
  const named = new Map<string, string>();
  for (const tag of message.tags ?? []) if (tag.machine && !named.has(tag.session)) named.set(tag.session, tag.machine);
  if (message.to?.machine && !named.has(message.to.session)) named.set(message.to.session, message.to.machine);
  for (const [session, machine] of named) out.push(`m\0${session}\0${machine}`);
  return out.length > 0 ? out : null;
}

function samePlaces(a: string[] | null, b: string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((place, i) => place === b[i]);
}

const isImage = (file: { kind: string }) => file.kind === "image";
const holdsReview = (m: InboxMessage) => m.author.kind === "agent" && !!m.guide?.review;
const holdsImage = (m: InboxMessage) => !!m.attachments?.some(isImage) || !!m.inline_images?.some(isImage);
const rootAgentHost = (m: InboxMessage) => (m.id === m.thread_id && m.author.kind === "agent" && m.author.host) || null;
const step = (had: boolean, has: boolean) => (has ? 1 : 0) - (had ? 1 : 0);

/**
 * Per thread, what the reads of every thread ask before they read one: counts of the messages that may give them
 * something (a thread at 0 gives nothing), and two of its messages' times. A time is null when not known (a later line
 * changed a message's time or author, or the thread has no picture): the store then reads the thread.
 */
export class InboxThreadMarks {
  /** Files, a guided review, or an agent's text with an html fence (`threadArtifactRefs`). */
  artifacts = 0;
  /** An agent's message with a picture, film or page to show (Review's looks, `Pictured.shows`). */
  lookShows = 0;
  /** Of those, one that may be an item without the thread's merge (`Pictured.stands`). */
  lookCounts = 0;
  /** An agent's review card (`guide.review`, Reviews). */
  reviews = 0;
  /** A picture among the files (the copies' backfill). */
  images = 0;
  /** A permission prompt's message (an agent message from a `perm:` session). */
  permissionAsks = 0;
  /** An agent's message with a file it asked the person to approve (`approvalWaitIds`). */
  approvalAsks = 0;
  /** The last message's `created_at`, as `Date.parse` reads it, while the thread has a picture. */
  lastAt: number | null = null;
  /** The first agent message's `created_at`, as `Date.parse` reads it; undefined while it has none. */
  firstAgentAt: number | null | undefined = undefined;
}

export interface Pictured {
  thread: string;
  refs: string[];
  shows: boolean;
  stands: boolean;
}

const permissionAsk = (message: InboxMessage) => message.author.kind === "agent" && isInboxPermissionSession(message.author.session);

const approvalAsk = (message: InboxMessage) => message.author.kind === "agent" && !!message.attachments?.some((file) => file.needs_approval === true);

const SHOWN_KINDS: ReadonlySet<string> = new Set(["image", "video", "html"]);

export function picturedOf(message: InboxMessage): Pictured | null {
  if (message.author.kind !== "agent" || !hasFiles(message)) return null;
  const inline = message.inline_images ?? [];
  const shows = [...inline, ...(message.attachments ?? [])].some((file) => SHOWN_KINDS.has(file.kind));
  if (inline.length === 0 && !shows) return null;
  return { thread: message.thread_id, refs: inline.flatMap((image) => (typeof image.ref === "string" ? [image.ref] : [])), shows, stands: shows && lookMayStand(message) };
}

function dropThread(index: Map<string, Set<string>>, key: string, threadId: string): void {
  const threads = index.get(key);
  if (threads?.delete(threadId) && threads.size === 0) index.delete(key);
}

export class InboxMessageIndexes {
  readonly keys = new InboxKeyIndex();
  /** 👍s inside their Undo window (`acksPending`, `settleAcks`). */
  readonly acks = new Set<string>();
  /** Looks good inside its Undo window (`looksPending`, `settleLooks`). */
  readonly looks = new Set<string>();
  /** Hand-offs inside their Undo window (`handoffsPending`, `settleHandoffs`). */
  readonly handoffs = new Set<string>();
  /** Messages whose alert waits (`heldAlerts`). */
  readonly heldAlerts = new Set<string>();
  /** Tidy notes (`tidyNotes`). */
  readonly tidy = new Set<string>();
  /** A routine's change lines, by routine (`scheduledChangeLines`). */
  readonly scheduledChanges = new Map<string, Set<string>>();
  /** `host\0session` of every agent author (`agentSessionsOfHost`). */
  readonly agentSessions = new Counted();
  /** `host\0session` of agents with a message that wakes (`sessionsThatWoke`). */
  readonly wokeSessions = new Counted();
  /** `host\0session` a message promises a wake to (`wakingSessionsOfHost`). */
  readonly wakingSessions = new Counted();
  /** Blobs the messages use (`usedBlobs`). */
  readonly blobs = new Counted();
  /** Attachment and inline image ids to the messages that carry them (`attachment`), nearly always one. */
  readonly attachments = new Map<string, string[]>();
  /** The host each session was last named with, by its own message or a person's `to` or tag (only added to; `hostOfSession`). */
  readonly sessionHosts = new Map<string, string>();
  /** Sessions an agent wrote as here, with no machine (`sessionMachine`). */
  readonly sessionsHere = new Counted();
  /** Sessions a person's root names with no machine (`sessionMachine`'s `rootsHere`). */
  readonly sessionsRootHere = new Counted();
  /** Per session, the messages naming it on a linked machine, and that machine (`sessionMachine`). */
  readonly sessionMachines = new Map<string, Map<string, string>>();
  /** Per `host\0session` of an agent, every thread it wrote in, taken back or not (only added to). */
  readonly agentThreads = new Map<string, Set<string>>();
  /** Per session (any host), every thread it wrote in, taken back or not (only added to). */
  readonly agentThreadsBySession = new Map<string, Set<string>>();
  /** Per live review key (`review_live.key`), the messages that ever carried it (only added to; `reviewLiveThread`). */
  readonly reviewLive = new Map<string, Set<string>>();
  /** Each message with files or a guided review: its project, thread, blobs and attachment ids (Storage, a deletion's clean-up). */
  readonly files = new Map<string, { project: string; thread: string; blobs: string[]; attachments: string[] }>();
  /** Per thread (`InboxThreadMarks`). */
  readonly threadMarks = new Map<string, InboxThreadMarks>();
  /** Agent hosts of the thread roots (`rootAgentHosts`). */
  readonly rootAgentHosts = new Counted();
  /** Per agent host, its newest message's `created_at` (Feedback's agent names); only grows, so false once a later line changed one. */
  readonly agentHostsLastAt = new Map<string, string>();
  agentHostsLastAtExact = true;
  /** What the usage report's day facts read of every message (`usage-days.ts`). */
  readonly usageDays = new InboxUsageDays();
  /** Agent messages whose text may hold an html block (the Wall's artifacts). */
  readonly htmlMessages = new Set<string>();
  /** Messages holding reopened notes (`reopen_held_at`; `setAsideDue`). */
  readonly reopenHeld = new Set<string>();
  /** The person's messages, not taken back, naming questions set aside or reopened (`setAsideDue`). */
  readonly setAsideNotes = new Map<string, { thread: string; set_aside: readonly string[]; reopened: readonly string[] }>();
  /** Messages carrying a yes told outside a card (`approvals[""].told`; `approvalThreads`). */
  readonly approvalsTold = new Set<string>();
  /** Agents' messages with a Looks good or a 👍 that is no reaction (`approvalThreads`). */
  readonly goodMarks = new Set<string>();
  /**
   * Agents' messages with a picture inline, or a picture, video or page attached (`approvalThreads`): their thread, the
   * inline pictures' refs, whether they show anything, and whether they may be a Review item by themselves.
   */
  readonly pictured = new Map<string, Pictured>();
  /** The messages the person's messages answer (`reply_to`; `approvalThreads`). */
  readonly personReplied = new Counted();
  /** Per session, the threads of the person's messages addressed to it (`to`; `sessionThreads`). */
  readonly personTo = new Map<string, Counted>();
  /** Each root's `person_seen_seq`, when it is a number. */
  readonly rootSeen = new Map<string, number>();
  /** Per thread, the latest `created_at` (ms) of its agent messages, taken back or not. */
  readonly agentLatestAt = new Map<string, number>();
  /** Per host, the threads holding a message of it that names no session (`threadsOfHost`). */
  readonly hostOnlyThreads = new Map<string, Set<string>>();
  /** Per project, the threads holding an agent message of it. */
  readonly agentProjectThreads = new Map<string, Set<string>>();
  /** The messages that show grill-me use (grill-me-tip.ts `grillMeShown`). */
  readonly grillMe = new Set<string>();
  /** The person's sends (routines-intro.ts `routinesIntroSend`) per local day (`revealDay`). */
  readonly sendDays = new Counted();

  /** A message line applied: `entry` is its directory entry; `ghostSay`: an agent's words in a ghost thread. */
  message(prev: InboxMessage | undefined, next: InboxMessage, entry: number, ghostSay: boolean, prevGhostSay: boolean): void {
    if (prev?.idempotency_key !== next.idempotency_key) {
      if (prev?.idempotency_key) this.keys.remove(prev.idempotency_key, entry);
      if (next.idempotency_key) this.keys.add(next.idempotency_key, entry);
    }
    const id = next.id;
    setWhile(this.acks, id, !!next.ack && next.ack.settled_seq == null);
    setWhile(this.looks, id, !!next.looked?.ship && !next.looked.note_id);
    setWhile(this.handoffs, id, !!next.handoff && !next.handoff.settled_at && !next.handoff.undone_at);
    setWhile(this.heldAlerts, id, next.alert_held_until !== undefined);
    setWhile(this.tidy, id, !!next.tidy);
    const before = prev?.scheduled_change?.scheduled_id;
    const after = next.scheduled_change?.scheduled_id;
    if (before !== after) {
      if (before) this.scheduledChanges.get(before)?.delete(id);
      if (after) (this.scheduledChanges.get(after) ?? this.scheduledChanges.set(after, new Set()).get(after)!).add(id);
    }
    if (!prev || !sameCounted(prev, next, prevGhostSay, ghostSay)) {
      this.counted(prev, -1, prevGhostSay);
      this.counted(next, 1, ghostSay);
    }
    const placesBefore = prev ? placesOf(prev) : null;
    const places = placesOf(next);
    if (!samePlaces(placesBefore, places)) {
      if (placesBefore) for (const place of placesBefore) this.place(place, id, -1);
      if (places) for (const place of places) this.place(place, id, 1);
    }
    if (next.author.kind === "agent" && next.author.session) {
      const key = hostSession(next.author.host, next.author.session);
      const threads = this.agentThreads.get(key);
      if (threads) threads.add(next.thread_id);
      else this.agentThreads.set(key, new Set([next.thread_id]));
      const bySession = this.agentThreadsBySession.get(next.author.session);
      if (bySession) bySession.add(next.thread_id);
      else this.agentThreadsBySession.set(next.author.session, new Set([next.thread_id]));
    } else if (next.author.kind === "agent" && next.author.host) {
      const threads = this.hostOnlyThreads.get(next.author.host);
      if (threads) threads.add(next.thread_id);
      else this.hostOnlyThreads.set(next.author.host, new Set([next.thread_id]));
    }
    if (next.review_live?.key) {
      const ids = this.reviewLive.get(next.review_live.key);
      if (ids) ids.add(id);
      else this.reviewLive.set(next.review_live.key, new Set([id]));
    }
    setWhile(this.reopenHeld, id, next.reopen_held_at != null);
    const person = isPersonAuthor(next.author);
    if (person && !next.taken_back_at && (next.set_aside?.length || next.reopened?.length)) {
      this.setAsideNotes.set(id, { thread: next.thread_id, set_aside: next.set_aside ?? [], reopened: next.reopened ?? [] });
    } else if (this.setAsideNotes.size > 0) this.setAsideNotes.delete(id);
    setWhile(this.approvalsTold, id, !!next.approvals?.[""]?.told);
    const picturedBefore = prev && this.pictured.size > 0 ? this.pictured.get(id) : undefined;
    const pictured = picturedOf(next);
    if (pictured) this.pictured.set(id, pictured);
    else if (this.pictured.size > 0) this.pictured.delete(id);
    this.marks(prev, next, picturedBefore, pictured);
    setWhile(this.goodMarks, id, next.author.kind === "agent" && (!!next.looked?.at || (!!next.ack && !next.ack.reaction)));
    const prevPerson = !!prev && isPersonAuthor(prev.author);
    const repliedBefore = prevPerson ? prev!.reply_to : null;
    const replied = person ? next.reply_to : null;
    if (repliedBefore !== replied) {
      if (repliedBefore) this.personReplied.change(repliedBefore, -1);
      if (replied) this.personReplied.change(replied, 1);
    }
    const toBefore = prevPerson ? prev!.to?.session : undefined;
    const to = person ? next.to?.session : undefined;
    if (toBefore !== to) {
      if (toBefore) this.personTo.get(toBefore)?.change(next.thread_id, -1);
      if (to) (this.personTo.get(to) ?? this.personTo.set(to, new Counted()).get(to)!).change(next.thread_id, 1);
    }
    this.threadFacts(prev, next);
    if (next.guide || hasFiles(next)) {
      this.files.set(id, { project: next.project_id, thread: next.thread_id, blobs: blobsOf(next), attachments: (next.attachments ?? []).map((a) => a.id) });
    } else if (this.files.size > 0) this.files.delete(id);
    if (!hasFiles(next) && !(prev && hasFiles(prev))) return;
    const had = new Set(prev ? attachmentIdsOf(prev) : []);
    const has = new Set(attachmentIdsOf(next));
    for (const attachment of had) {
      if (has.has(attachment)) continue;
      const left = this.attachments.get(attachment)?.filter((m) => m !== id) ?? [];
      if (left.length > 0) this.attachments.set(attachment, left);
      else this.attachments.delete(attachment);
    }
    for (const attachment of has) if (!had.has(attachment)) this.attachments.set(attachment, [...(this.attachments.get(attachment) ?? []), id]);
  }

  /** Every thread an agent of `host` wrote in. */
  threadsOfHost(host: string): string[] {
    const out = new Set(this.hostOnlyThreads.get(host));
    for (const [key, threads] of this.agentThreads) if (key.startsWith(`${host}\0`)) for (const id of threads) out.add(id);
    return [...out];
  }

  /** A message of a deleted thread, taken out of everything it was counted in. `agentHostsLastAt` is the store's to work out again. */
  forget(message: InboxMessage, entry: number, ghostSay: boolean): void {
    const id = message.id;
    if (message.idempotency_key) this.keys.remove(message.idempotency_key, entry);
    for (const kept of [this.acks, this.looks, this.handoffs, this.heldAlerts, this.tidy, this.htmlMessages, this.reopenHeld, this.setAsideNotes, this.approvalsTold, this.goodMarks, this.pictured, this.files, this.rootSeen, this.grillMe]) kept.delete(id);
    if (message.scheduled_change) this.scheduledChanges.get(message.scheduled_change.scheduled_id)?.delete(id);
    this.counted(message, -1, ghostSay);
    for (const place of placesOf(message) ?? []) this.place(place, id, -1);
    const host = rootAgentHost(message);
    if (host) this.rootAgentHosts.change(host, -1);
    if (isPersonAuthor(message.author)) {
      if (message.reply_to) this.personReplied.change(message.reply_to, -1);
      if (message.to?.session) this.personTo.get(message.to.session)?.change(message.thread_id, -1);
    }
    if (routinesIntroSend(message)) this.sendDay(message, -1);
    this.usageDays.moved(message, undefined);
    for (const attachment of new Set(attachmentIdsOf(message))) {
      const left = this.attachments.get(attachment)?.filter((m) => m !== id) ?? [];
      if (left.length > 0) this.attachments.set(attachment, left);
      else this.attachments.delete(attachment);
    }
    if (message.author.kind === "agent") {
      const { host, session } = message.author;
      if (session) {
        dropThread(this.agentThreads, hostSession(host, session), message.thread_id);
        dropThread(this.agentThreadsBySession, session, message.thread_id);
      } else if (host) dropThread(this.hostOnlyThreads, host, message.thread_id);
      dropThread(this.agentProjectThreads, message.project_id, message.thread_id);
    }
    for (const ids of this.reviewLive.values()) ids.delete(id);
    this.threadMarks.delete(message.thread_id);
    this.agentLatestAt.delete(message.thread_id);
  }

  private marks(prev: InboxMessage | undefined, next: InboxMessage, picturedBefore: Pictured | undefined, pictured: Pictured | null): void {
    const author = next.author;
    const agent = author.kind === "agent";
    const hostBefore = prev ? rootAgentHost(prev) : null;
    const host = rootAgentHost(next);
    if (hostBefore !== host) {
      if (hostBefore) this.rootAgentHosts.change(hostBefore, -1);
      if (host) this.rootAgentHosts.change(host, 1);
    }
    if (!prev) {
      if (agent && author.host && typeof next.created_at === "string") {
        const at = this.agentHostsLastAt.get(author.host);
        if (at === undefined || next.created_at > at) this.agentHostsLastAt.set(author.host, next.created_at);
      }
    } else if ((prev.author.kind === "agent") !== agent || (agent && ((prev.author as { host?: string | null }).host !== author.host || prev.created_at !== next.created_at))) this.agentHostsLastAtExact = false;

    // A message's earlier html and pictures are kept by id: its earlier record (likely out of the processor's caches) is not read again.
    const id = next.id;
    const html = agent && typeof next.body === "string" && mayHoldInboxHtmlBlock(next.body);
    const hadHtml = !!prev && this.htmlMessages.size > 0 && this.htmlMessages.has(id);
    if (html !== hadHtml) setWhile(this.htmlMessages, id, html);
    const artifacts = step(!!prev && (hasFiles(prev) || !!prev.guide || hadHtml), hasFiles(next) || !!next.guide || html);
    const reviews = step(!!prev && holdsReview(prev), holdsReview(next));
    const image = holdsImage(next);
    const images = step(!!prev && holdsImage(prev), image);
    const shows = step(!!picturedBefore?.shows, !!pictured?.shows);
    const counts = step(!!picturedBefore?.stands, !!pictured?.stands);
    const permission = step(!!prev && permissionAsk(prev), permissionAsk(next));
    const approval = step(!!prev && approvalAsk(prev), approvalAsk(next));
    const moved = !!prev && prev.created_at !== next.created_at;
    const turned = !!prev && (prev.author.kind === "agent") !== agent;
    // Most later lines change none of it: the thread's marks are not looked up.
    if (prev && !moved && !turned && artifacts === 0 && reviews === 0 && images === 0 && shows === 0 && counts === 0 && permission === 0 && approval === 0) return;
    let marks = this.threadMarks.get(next.thread_id);
    if (!marks) this.threadMarks.set(next.thread_id, (marks = new InboxThreadMarks()));
    marks.artifacts += artifacts;
    marks.reviews += reviews;
    marks.images += images;
    marks.lookShows += shows;
    marks.lookCounts += counts;
    marks.permissionAsks += permission;
    marks.approvalAsks += approval;
    if (!prev) {
      // Only a thread with a picture is asked its last time (the picture copies' backfill); any other reads it.
      marks.lastAt = marks.images > 0 ? Date.parse(next.created_at) : null;
      if (agent && marks.firstAgentAt === undefined) marks.firstAgentAt = Date.parse(next.created_at);
      return;
    }
    if (moved || (images > 0 && marks.images === 1)) marks.lastAt = null;
    if (turned || (moved && agent)) marks.firstAgentAt = null;
  }

  private threadFacts(prev: InboxMessage | undefined, next: InboxMessage): void {
    const id = next.id;
    if (id === next.thread_id) {
      if (typeof next.person_seen_seq === "number") this.rootSeen.set(id, next.person_seen_seq);
      else if (this.rootSeen.size > 0) this.rootSeen.delete(id);
    }
    const agent = next.author.kind === "agent";
    if (agent && (!prev || prev.created_at !== next.created_at || prev.author.kind !== "agent" || prev.project_id !== next.project_id)) {
      const at = Date.parse(next.created_at);
      if (!Number.isNaN(at) && !(at <= (this.agentLatestAt.get(next.thread_id) ?? Number.NEGATIVE_INFINITY))) this.agentLatestAt.set(next.thread_id, at);
      const threads = this.agentProjectThreads.get(next.project_id);
      if (threads) threads.add(next.thread_id);
      else this.agentProjectThreads.set(next.project_id, new Set([next.thread_id]));
    }
    if (!prev || prev.body !== next.body || prev.author.kind !== next.author.kind || prev.subject !== next.subject || prev.thread_name !== next.thread_name) setWhile(this.grillMe, id, grillMeShown(next));
    const was = !!prev && routinesIntroSend(prev);
    const is = routinesIntroSend(next);
    if (was !== is || (is && prev!.created_at !== next.created_at)) {
      if (was) this.sendDay(prev!, -1);
      if (is) this.sendDay(next, 1);
    }
  }

  private sendDay(message: InboxMessage, by: 1 | -1): void {
    const at = Date.parse(message.created_at);
    if (!Number.isNaN(at)) this.sendDays.change(revealDay(at), by);
  }

  private place(place: string, id: string, by: 1 | -1): void {
    const [kind, session, machine] = place.split("\0") as [string, string, string | undefined];
    if (kind === "h") return this.sessionsHere.change(session, by);
    if (kind === "r") return this.sessionsRootHere.change(session, by);
    const named = this.sessionMachines.get(session);
    if (by === 1) {
      if (named) named.set(id, machine!);
      else this.sessionMachines.set(session, new Map([[id, machine!]]));
    } else if (named) {
      named.delete(id);
      if (named.size === 0) this.sessionMachines.delete(session);
    }
  }

  private counted(message: InboxMessage | undefined, by: 1 | -1, ghostSay: boolean): void {
    if (!message) return;
    const author = message.author;
    if (author.kind === "agent" && author.session) {
      const key = hostSession(author.host, author.session);
      this.agentSessions.change(key, by);
      if (message.wakes === true) this.wokeSessions.change(key, by);
      if (message.wakes === true && !ghostSay) this.wakingSessions.change(key, by);
      if (by === 1 && author.host) this.sessionHosts.set(author.session, author.host);
    }
    if (author.kind !== "agent" || ghostSay) {
      if (by === 1) for (const named of [message.to, ...(message.tags ?? [])]) if (named?.host) this.sessionHosts.set(named.session, named.host);
      if (message.to?.host) this.wakingSessions.change(hostSession(message.to.host, message.to.session), by);
      if (message.tags) for (const tag of message.tags) if (tag.wakes && tag.host) this.wakingSessions.change(hostSession(tag.host, tag.session), by);
    }
    if (message.guide || hasFiles(message)) for (const sha of blobsOf(message)) this.blobs.change(sha, by);
  }
}
