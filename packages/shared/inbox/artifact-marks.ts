/**
 * Plannotator Inbox: Key, Archived and Trash on artifacts (core inbox-artifact-marks.ts).
 *
 *   inbox/artifact-marks.json   { v: 1, marks: [{ key, thread_id, key_set?, archived?, trashed?, removed? }] }, 0600, written whole (temp, then rename)
 *
 * A side file outside the store's log, as artifact-pins.json is: read once and kept. A file a newer Plannotator wrote
 * is left alone (read as none, never written). Bytes are removed only by Empty trash or the 30-day timer, and only a
 * blob no live record uses: another message's file (a trashed one too, it may be restored), a file the person added
 * and has not sent (a draft, Send later and the outbox hold theirs there). Only files inside the Inbox's folder are removed; the
 * agent's own file on its disk is never touched.
 */

import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, resolve as resolvePath } from "node:path";
import { inboxTrashDue, type InboxArtifactMark, type InboxMarkBy } from "@plannotator/core/inbox-artifact-marks";
import type { InboxArtifactRef } from "@plannotator/core/inbox-artifact-pins";
import type { InboxAttachment } from "@plannotator/core/inbox-attachments";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { isInboxId } from "@plannotator/core/inbox-types";
import { inboxBlobPath } from "./attachments";
import { removeOrphanInboxBlobCopies } from "./blob-copies";
import { isInboxArtifactKey } from "./artifact-pins";
import { InboxError } from "./schema";
import { pendingInboxUploadBlobs } from "./uploads";

export const INBOX_ARTIFACT_MARKS_FILE = "artifact-marks.json";
const VERSION = 1;
const ATTACHMENT_ID = /^att_[0-9A-HJKMNP-TV-Z]{26}$/;

/** A blob Empty trash or the timer removed, with the attachments that named it. */
export interface InboxRemovedBlob {
  sha256: string;
  attachment_ids: string[];
}

const removedListeners = new Set<(removed: readonly InboxRemovedBlob[]) => void>();

/** Listen for blobs Empty trash or the timer removes: lets other parts of the Inbox drop what they keep about a removed file. */
export function onBlobsRemoved(listener: (removed: readonly InboxRemovedBlob[]) => void): () => void {
  removedListeners.add(listener);
  return () => removedListeners.delete(listener);
}

/**
 * The blobs about to be removed, said in the same turn and before they are unlinked. A removal that runs again
 * names only the blobs still on disk, so saying one twice is harmless. No listener: nothing happens.
 */
export function blobsRemoved(removed: readonly InboxRemovedBlob[]): void {
  for (const listener of removedListeners) {
    try {
      listener(removed);
    } catch {
      // A listener's failure never stops the removal.
    }
  }
}

/** What the book needs of the store. */
export interface InboxMarksStore {
  readonly dir: string;
  thread(threadId: string): unknown;
  threadArtifactRefs(threadId: string): InboxArtifactRef<InboxMessage>[];
  threadMessages(threadId: string): readonly InboxMessage[];
  everyMessage(): Iterable<InboxMessage>;
  onDeletion(listener: () => void): () => void;
}

export type InboxMarkCaller = { kind: "person" } | { kind: "agent"; session: string };

const fileOf = (dir: string) => join(dir, INBOX_ARTIFACT_MARKS_FILE);

function readBy(value: unknown): InboxMarkBy | undefined {
  const by = value as { by?: unknown; at?: unknown } | null;
  return by && typeof by === "object" && typeof by.by === "string" && typeof by.at === "string" ? { by: by.by, at: by.at } : undefined;
}

/** The file: its marks, or `newer` (left alone), or none for a file that is missing or does not read. */
export function readInboxArtifactMarks(dir: string): { marks: InboxArtifactMark[]; state: "ok" | "missing" | "bad" | "newer" } {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(fileOf(dir), "utf8"));
  } catch (e) {
    return { marks: [], state: (e as NodeJS.ErrnoException)?.code === "ENOENT" ? "missing" : "bad" };
  }
  const file = value as { v?: unknown; marks?: unknown } | null;
  if (!file || typeof file !== "object") return { marks: [], state: "bad" };
  if (typeof file.v === "number" && file.v > VERSION) return { marks: [], state: "newer" };
  if (file.v !== VERSION || !Array.isArray(file.marks)) return { marks: [], state: "bad" };
  const out: InboxArtifactMark[] = [];
  const seen = new Set<string>();
  for (const entry of file.marks as Record<string, unknown>[]) {
    if (!entry || typeof entry !== "object" || !isInboxArtifactKey(entry.key) || !isInboxId("msg", entry.thread_id) || seen.has(entry.key)) continue;
    seen.add(entry.key);
    const removed = entry.removed as { at?: unknown } | undefined;
    const mark: InboxArtifactMark = { key: entry.key, thread_id: entry.thread_id };
    if (removed && typeof removed === "object" && typeof removed.at === "string") mark.removed = { at: removed.at };
    else {
      const key = readBy(entry.key_set);
      const archived = readBy(entry.archived);
      const trashed = readBy(entry.trashed);
      if (key) mark.key_set = key;
      if (archived) mark.archived = archived;
      if (trashed) mark.trashed = trashed;
    }
    if (mark.removed || mark.key_set || mark.archived || mark.trashed) out.push(mark);
  }
  return { marks: out, state: "ok" };
}

/** Write the marks whole. One that does not read is moved aside first; a newer version's is never written over. */
export function writeInboxArtifactMarks(dir: string, marks: readonly InboxArtifactMark[]): void {
  const file = fileOf(dir);
  const { state } = readInboxArtifactMarks(dir);
  if (state === "newer") throw new InboxError("artifact_marks_newer", "artifact-marks.json was written by a newer Plannotator; update Plannotator to change it.");
  if (state === "bad") renameSync(file, `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  const temp = `${file}.${process.pid}.tmp`;
  const wire = marks.map(({ machine: _, ...mark }) => mark);
  writeFileSync(temp, `${JSON.stringify({ v: VERSION, marks: wire })}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}

/** Every attachment id of an artifact: each send of the file, and its shown twin. */
function familyIds(ref: InboxArtifactRef<InboxMessage>): string[] {
  return [...new Set([...(ref.revisionKeys ?? [ref.key]), ref.key, ...ref.also])];
}

/**
 * A path as a send records it (its real path), from what an agent names: absolute, or relative to `base`. A file gone
 * since it was sent still matches: its nearest folder that is there is resolved, the rest kept (`/tmp/x` is `/private/tmp/x`).
 */
export function inboxSentPathOf(entry: string, base: string | null): string {
  if (!isAbsolute(entry) && !base) return entry;
  const full = resolvePath(base ?? "/", entry);
  const rest: string[] = [];
  let dir = full;
  for (;;) {
    try {
      return join(realpathSync(dir), ...rest);
    } catch {
      const up = dirname(dir);
      if (up === dir) return full;
      rest.unshift(basename(dir));
      dir = up;
    }
  }
}

/** Whether `entry` (a sent path, or a path relative to the project when no folder was known) names this file. */
function namesPath(attachment: InboxAttachment, entry: string): boolean {
  if (!attachment.path) return false;
  if (isAbsolute(entry)) return entry === attachment.path || inboxSentPathOf(entry, null) === attachment.path;
  return attachment.path.endsWith(`/${normalize(entry).replace(/^\.\//, "")}`);
}

export class InboxArtifactMarkBook {
  private marks: Map<string, InboxArtifactMark> | null = null;
  private newer = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: InboxMarksStore,
    private readonly options: { now?: () => Date } = {},
  ) {
    store.onDeletion(() => this.prune());
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private map(): Map<string, InboxArtifactMark> {
    if (this.marks) return this.marks;
    const read = readInboxArtifactMarks(this.store.dir);
    this.newer = read.state === "newer";
    this.marks = new Map(read.marks.map((mark) => [mark.key, mark]));
    this.prune();
    return this.marks;
  }

  /** A deleted thread's (or project's) marks go with it, as its pins do. */
  private prune(): void {
    if (!this.marks || this.newer) return;
    let gone = false;
    for (const [key, mark] of this.marks) {
      if (this.store.thread(mark.thread_id)) continue;
      this.marks.delete(key);
      gone = true;
    }
    if (gone) this.save();
  }

  private save(): void {
    writeInboxArtifactMarks(this.store.dir, [...this.map().values()]);
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // A listener's failure never fails the write.
      }
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  all(): readonly InboxArtifactMark[] {
    return [...this.map().values()];
  }

  get(key: string): InboxArtifactMark | undefined {
    return this.map().get(key);
  }

  /** The artifact an id or a key names in a thread (any send of it, or its shown twin), by its family's first key. */
  private refOf(threadId: string, id: string): InboxArtifactRef<InboxMessage> | null {
    return this.store.threadArtifactRefs(threadId).find((ref) => familyIds(ref).includes(id)) ?? null;
  }

  private writable(): void {
    this.map();
    if (this.newer) throw new InboxError("artifact_marks_newer", "artifact-marks.json was written by a newer Plannotator; update Plannotator to change it.");
  }

  private put(ref: InboxArtifactRef<InboxMessage>, threadId: string, change: (mark: InboxArtifactMark) => void): boolean {
    const marks = this.map();
    const before = marks.get(ref.key);
    const mark: InboxArtifactMark = before ? { ...before } : { key: ref.key, thread_id: threadId };
    change(mark);
    if (JSON.stringify(mark) === JSON.stringify(before ?? { key: ref.key, thread_id: threadId })) return false;
    if (mark.key_set || mark.archived || mark.trashed || mark.removed) marks.set(ref.key, mark);
    else marks.delete(ref.key);
    return true;
  }

  /**
   * One change of one artifact. The person may do any; an agent only key and archive on files of its own session's
   * messages (`artifact_not_yours`), never trash or restore (`not_allowed`).
   */
  set(threadId: string, key: string, change: { key_set?: boolean; archived?: boolean; trashed?: boolean }, caller: InboxMarkCaller): InboxArtifactMark | null {
    this.writable();
    if (!this.store.thread(threadId)) throw new InboxError("thread_not_found", `No thread ${threadId}.`);
    const ref = this.refOf(threadId, key);
    if (!ref) throw new InboxError("artifact_not_found", `No artifact ${key} in thread ${threadId}.`);
    if (caller.kind === "agent") {
      if (change.trashed !== undefined) throw new InboxError("not_allowed", "Only the person moves an artifact to the trash or back.");
      if (ref.message.author.kind !== "agent" || ref.message.author.session !== caller.session) throw new InboxError("artifact_not_yours", `${key} was not sent by your session.`);
    }
    if (this.map().get(ref.key)?.removed) throw new InboxError("artifact_removed", `${key} was removed for good.`);
    if (change.trashed !== undefined && !ref.attachment) throw new InboxError("validation_error", "Only files go to the trash.");
    const by = caller.kind === "person" ? "person" : caller.session;
    const at = this.now().toISOString();
    const stamp = (on: boolean | undefined, now: InboxMarkBy | undefined) => (on === undefined ? now : on ? (now ?? { by, at }) : undefined);
    const changed = this.put(ref, threadId, (mark) => {
      for (const field of ["key_set", "archived", "trashed"] as const) {
        const value = stamp(change[field], mark[field]);
        if (value) mark[field] = value;
        else delete mark[field];
      }
    });
    if (changed) this.save();
    return this.map().get(ref.key) ?? null;
  }

  /**
   * An agent's send_message `key` (the whole list of its key files in the thread after this message) and `archive`,
   * and the files the message itself `sent`. Each entry is a path as it was sent (`inboxSentPathOf`) or an `att_` id.
   * A file sent again, or named in `key`, is archived no more; one named in both stays key. An entry that names no file
   * of this thread, or a file another sender sent, changes nothing and is answered back.
   */
  agentMarks(
    threadId: string,
    session: string,
    input: { key?: readonly string[]; archive?: readonly string[]; sent?: readonly string[] },
  ): { key: string[]; archived: string[]; not_found: string[]; not_yours: string[]; kept_key: string[] } {
    const refs = this.store.threadArtifactRefs(threadId);
    const own = (ref: InboxArtifactRef<InboxMessage>) => ref.message.author.kind === "agent" && ref.message.author.session === session;
    const notFound: string[] = [];
    const notYours: string[] = [];
    const resolve = (entries: readonly string[]) =>
      entries.flatMap((entry) => {
        const hits = refs.filter((ref) => familyIds(ref).includes(entry) || this.familyAttachments(ref).some((a) => namesPath(a, entry)));
        const mine = hits.find(own);
        if (!mine) (hits.length === 0 ? notFound : notYours).push(entry);
        return mine ? [mine.key] : [];
      });
    const keyed = input.key ? new Set(resolve(input.key)) : null;
    const archiving = resolve(input.archive ?? []);
    const sent = new Set(resolve(input.sent ?? []));
    const keptKey = archiving.filter((key) => keyed?.has(key) || (!keyed && this.map().get(key)?.key_set));
    const archived = archiving.filter((key) => !keptKey.includes(key));
    if (!keyed && archived.length === 0 && ![...sent].some((key) => this.map().get(key)?.archived)) return { key: [], archived, not_found: notFound, not_yours: notYours, kept_key: keptKey };
    this.writable();
    const by = { by: session, at: this.now().toISOString() };
    let changed = false;
    for (const ref of refs) {
      if (!own(ref) || this.map().get(ref.key)?.removed) continue;
      changed =
        this.put(ref, threadId, (mark) => {
          if (keyed) {
            if (keyed.has(ref.key)) mark.key_set ??= by;
            else delete mark.key_set;
          }
          if (archived.includes(ref.key)) mark.archived ??= by;
          if (sent.has(ref.key) || keyed?.has(ref.key)) delete mark.archived;
        }) || changed;
    }
    if (changed) this.save();
    return { key: keyed ? [...keyed] : [], archived, not_found: notFound, not_yours: notYours, kept_key: keptKey };
  }

  /** What each entry (a sent path or an att_ id) names in a thread: its artifact's key, or null. */
  keysOf(threadId: string, entries: readonly string[]): { entry: string; key: string | null }[] {
    const refs = this.store.threadArtifactRefs(threadId);
    return entries.map((entry) => ({ entry, key: refs.find((ref) => familyIds(ref).includes(entry) || this.familyAttachments(ref).some((a) => namesPath(a, entry)))?.key ?? null }));
  }

  private familyAttachments(ref: InboxArtifactRef<InboxMessage>): InboxAttachment[] {
    const ids = new Set(familyIds(ref));
    return this.store.threadMessages(ref.message.thread_id).flatMap((m) => [...(m.attachments ?? []), ...(m.inline_images ?? [])].filter((a) => ids.has(a.id)));
  }

  /**
   * Empty: the trashed artifacts `keys` names (null: every one) are marked removed, then every removed artifact's
   * blob no live record uses is removed (so running it again finishes what a crash cut off). Answers what went.
   */
  empty(keys: readonly string[] | null): { artifacts: number; blobs: InboxRemovedBlob[] } {
    this.writable();
    const at = this.now().toISOString();
    let artifacts = 0;
    for (const mark of this.map().values()) {
      if (!mark.trashed || (keys && !keys.includes(mark.key))) continue;
      this.map().set(mark.key, { key: mark.key, thread_id: mark.thread_id, removed: { at } });
      artifacts += 1;
    }
    if (artifacts > 0) this.save();
    return { artifacts, blobs: this.removeBytes() };
  }

  /** The timer: every artifact trashed 30 days ago by its own trash time (inboxTrashDue). */
  emptyDue(clock: { nowMs: number; upMs: number }): { artifacts: number; blobs: InboxRemovedBlob[] } {
    const due = this.all().filter((mark) => mark.trashed && inboxTrashDue(mark.trashed.at, clock.nowMs, clock.upMs)).map((mark) => mark.key);
    return due.length > 0 ? this.empty(due) : { artifacts: 0, blobs: [] };
  }

  /** The blobs of removed artifacts that are still on disk and that no live record uses, removed. */
  private removeBytes(): InboxRemovedBlob[] {
    const removedIds = new Set<string>();
    for (const mark of this.map().values()) {
      if (!mark.removed) continue;
      const ref = this.refOf(mark.thread_id, mark.key);
      if (ref) for (const a of this.familyAttachments(ref)) removedIds.add(a.id);
    }
    if (removedIds.size === 0) return [];
    const used = pendingInboxUploadBlobs(this.store.dir);
    const named = new Map<string, string[]>();
    for (const message of this.store.everyMessage()) {
      for (const file of [...(message.attachments ?? []), ...(message.inline_images ?? [])]) {
        if (removedIds.has(file.id)) named.set(file.sent_sha256, [...(named.get(file.sent_sha256) ?? []), file.id]);
        else used.add(file.sent_sha256);
      }
      if (message.guide) used.add(message.guide.sha256);
    }
    const gone: InboxRemovedBlob[] = [];
    for (const [sha256, ids] of named) {
      if (!used.has(sha256) && existsSync(inboxBlobPath(this.store.dir, sha256))) gone.push({ sha256, attachment_ids: ids });
    }
    if (gone.length > 0) blobsRemoved(gone);
    for (const { sha256 } of gone) {
      try {
        unlinkSync(inboxBlobPath(this.store.dir, sha256));
      } catch {
        // Already gone.
      }
    }
    // A file the person sent is also kept read-only under inbox/uploads/<att_id>/: it goes with its artifact.
    for (const id of removedIds) {
      if (!ATTACHMENT_ID.test(id)) continue;
      const kept = join(this.store.dir, "uploads", id);
      if (existsSync(kept)) rmSync(kept, { recursive: true, force: true });
    }
    if (gone.length > 0) removeOrphanInboxBlobCopies(this.store.dir);
    return gone;
  }
}
