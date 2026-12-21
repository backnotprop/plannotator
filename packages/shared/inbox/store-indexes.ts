/**
 * The small indexes over every message that the store's whole-store scans can read instead (idempotency keys, what
 * waits to settle, sessions by host, blobs and attachments), kept as each message line is applied: what the
 * previous record put in is taken out and what the new one puts in is added, so an index always says what a scan
 * of the latest records would. Kept beside the store's maps by `InboxStore.apply`; nothing reads them yet.
 */
import type { InboxMessage } from "@plannotator/core/inbox-types";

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
      this.next[at] = this.push(high, low, entry);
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

  change(keys: readonly string[], by: 1 | -1): void {
    for (const key of keys) {
      const n = (this.counts.get(key) ?? 0) + by;
      if (n > 0) this.counts.set(key, n);
      else this.counts.delete(key);
    }
  }

  has(key: string): boolean {
    return this.counts.has(key);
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

const blobsOf = (message: InboxMessage) => [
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

  private counted(message: InboxMessage | undefined, by: 1 | -1, ghostSay: boolean): void {
    if (!message) return;
    const author = message.author;
    if (author.kind === "agent" && author.session) {
      this.agentSessions.change([hostSession(author.host, author.session)], by);
      if (message.wakes === true) this.wokeSessions.change([hostSession(author.host, author.session)], by);
    }
    const waking: string[] = [];
    if (author.kind === "agent" && !ghostSay) {
      if (message.wakes === true && author.session) waking.push(hostSession(author.host, author.session));
    } else {
      if (message.to?.host) waking.push(hostSession(message.to.host, message.to.session));
      for (const tag of message.tags ?? []) if (tag.wakes && tag.host) waking.push(hostSession(tag.host, tag.session));
    }
    this.wakingSessions.change(waking, by);
    this.blobs.change(blobsOf(message), by);
  }
}
