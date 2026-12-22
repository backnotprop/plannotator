/**
 * Plannotator Inbox: Key, Archived and Trash on artifacts (core inbox-artifact-marks.ts).
 *
 *   projects/<key>/artifact-marks.jsonl   one store line per change (kind `artifact_mark`, the store's one seq), the
 *                                         whole state of one artifact's marks; the newest line per id wins
 *
 * A mark change is one appended line, not a whole-file rewrite. Read once at start with the store and kept current
 * on write; never in the event log. A deleted thread's lines go with its lines, a deleted project's file with it.
 * Bytes are removed only by Empty trash or the 30-day timer, and only a blob no live record uses: another message's
 * file (a trashed one too, it may be restored), a file the person added and has not sent (a draft, Send later and
 * the outbox hold theirs there). Only files inside the Inbox's folder are removed; the agent's own file on its disk is
 * never touched.
 */

import { isAgentAuthor } from "@plannotator/core/inbox-types";
import { existsSync, realpathSync, rmSync, unlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, resolve as resolvePath } from "node:path";
import { inboxRowMark, inboxTrashDue, type InboxArtifactMark, type InboxArtifactMarkRecord, type InboxArtifactRowMark, type InboxMarkBy } from "@plannotator/core/inbox-artifact-marks";
import type { InboxArtifactRef } from "@plannotator/core/inbox-artifact-pins";
import type { InboxAttachment } from "@plannotator/core/inbox-attachments";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxBlobPath, inboxBlobsBeingSent } from "./attachments";
import { removeOrphanInboxBlobCopies } from "./blob-copies";
import { InboxError } from "./schema";
import { pendingInboxUploadBlobs } from "./uploads";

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
  threadMessageIds(threadId: string): readonly string[];
  messagesCarrying(attachmentIds: Iterable<string>): InboxMessage[];
  blobUses(sha256: string): number;
  message(id: string): InboxMessage | null;
  onDeletion(listener: () => void): () => void;
  artifactMarkLines(): Iterable<{ record: InboxArtifactMarkRecord }>;
  writeArtifactMark(record: InboxArtifactMarkRecord): void;
}

export type InboxMarkCaller = { kind: "person" } | { kind: "agent"; session: string };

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

const marked = (mark: InboxArtifactMark) => !!(mark.key_set || mark.archived || mark.trashed || mark.removed || mark.cut);

/**
 * Where one file of a thread stands with the trash, by the store's own mark lines: `removed` (never served again, to
 * anyone), `trashed` (the person's window still reads it, for Restore; an agent does not), or null.
 */
export function inboxFileTrashState(store: Pick<InboxMarksStore, "artifactMarkLines" | "threadArtifactRefs">, threadId: string, id: string): "removed" | "trashed" | null {
  const mark = inboxFileTrashMark(store, threadId, id);
  return mark?.removed ? "removed" : mark?.trashed ? "trashed" : null;
}

/** The trash or removed mark `inboxFileTrashState` reads, for its date. */
export function inboxFileTrashMark(store: Pick<InboxMarksStore, "artifactMarkLines" | "threadArtifactRefs">, threadId: string, id: string): InboxArtifactMarkRecord | null {
  const marks: InboxArtifactMarkRecord[] = [];
  for (const { record } of store.artifactMarkLines()) if (record.thread_id === threadId && (record.trashed || record.removed)) marks.push(record);
  if (marks.length === 0) return null;
  const ref = store.threadArtifactRefs(threadId).find((r) => familyIds(r).includes(id));
  return (ref && marks.find((m) => m.key === ref.key)) || null;
}

/** A file removed from the trash, refused (`attachment_removed`): for every route that reads or copies its bytes. */
export function inboxRefuseRemoved(store: Pick<InboxMarksStore, "artifactMarkLines" | "threadArtifactRefs">, hit: { attachment: { id: string; name: string }; message: { thread_id: string } }): void {
  if (inboxFileTrashState(store, hit.message.thread_id, hit.attachment.id) === "removed") throw new InboxError("attachment_removed", `${hit.attachment.name} was removed from the trash.`);
}

export class InboxArtifactMarkBook {
  private marks: Map<string, InboxArtifactMark> | null = null;
  private readonly dirty = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: InboxMarksStore,
    private readonly options: { now?: () => Date } = {},
  ) {
    // A deletion re-reads the store, without the deleted threads' lines: so do the marks.
    store.onDeletion(() => (this.marks = null));
  }

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private map(): Map<string, InboxArtifactMark> {
    if (this.marks) return this.marks;
    this.marks = new Map();
    for (const { record } of this.store.artifactMarkLines()) {
      const { id: _id, project_id: _project, ...mark } = record;
      if (marked(mark)) this.marks.set(mark.key, mark);
    }
    return this.marks;
  }

  /** Each changed mark as one line, then every window hears it. */
  private save(): void {
    for (const key of this.dirty) {
      const mark = this.map().get(key);
      const threadId = mark?.thread_id ?? this.threadOfDirty.get(key);
      const project = threadId ? this.store.message(threadId)?.project_id : undefined;
      if (!threadId || !project) continue;
      const { machine: _machine, ...state } = mark ?? { key, thread_id: threadId };
      this.store.writeArtifactMark({ id: `${threadId}:${key}`, project_id: project, ...state, key, thread_id: threadId });
    }
    this.dirty.clear();
    this.threadOfDirty.clear();
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // A listener's failure never fails the write.
      }
    }
  }
  private readonly threadOfDirty = new Map<string, string>();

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
  }

  private put(ref: InboxArtifactRef<InboxMessage>, threadId: string, change: (mark: InboxArtifactMark) => void): boolean {
    const marks = this.map();
    const before = marks.get(ref.key);
    const mark: InboxArtifactMark = before ? { ...before } : { key: ref.key, thread_id: threadId };
    change(mark);
    if (JSON.stringify(mark) === JSON.stringify(before ?? { key: ref.key, thread_id: threadId })) return false;
    if (marked(mark)) marks.set(ref.key, mark);
    else marks.delete(ref.key);
    this.dirty.add(ref.key);
    this.threadOfDirty.set(ref.key, threadId);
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
      if (!isAgentAuthor(ref.message.author) || ref.message.author.session !== caller.session) throw new InboxError("artifact_not_yours", `${key} was not sent by your session.`);
    }
    if (this.map().get(ref.key)?.removed) throw new InboxError("artifact_removed", `${key} was removed for good.`);
    if (change.trashed !== undefined && !ref.attachment) throw new InboxError("validation_error", "Only files go to the trash.");
    const by = caller.kind === "person" ? "person" : caller.session;
    const at = this.now().toISOString();
    const stamp = (on: boolean | undefined, now: InboxMarkBy | undefined) => (on === undefined ? now : on ? (now ?? { by, at }) : undefined);
    const refs = this.store.threadArtifactRefs(threadId);
    const sentAfter = refs.slice(refs.findIndex((each) => each.key === ref.key) + 1).some((later) => !later.inline && !!later.attachment?.path && later.attachment.path === ref.attachment?.path);
    const changed = this.put(ref, threadId, (mark) => {
      for (const field of ["key_set", "archived", "trashed"] as const) {
        const value = stamp(change[field], mark[field]);
        if (value) mark[field] = value;
        else delete mark[field];
      }
      // The trash ends the artifact at its newest send; Restore keeps that end only once the file was sent again after it.
      if (mark.trashed) mark.cut ??= (ref.revisionKeys ?? [ref.key]).at(-1);
      else if (!sentAfter) delete mark.cut;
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
        const mine = hits.findLast(own);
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

  /**
   * A thread's files as its messages draw them: each artifact that is marked or was sent more than once, with every
   * attachment id of it in sending order (`ids`; the last is the newest send) and its marks.
   */
  threadMarks(threadId: string, nowMs: number): (InboxArtifactRowMark & { key: string; ids: string[]; also: readonly string[] })[] {
    if (!this.store.thread(threadId)) return [];
    return this.store.threadArtifactRefs(threadId).flatMap((ref) => {
      const mark = this.map().get(ref.key);
      const ids = [...(ref.revisionKeys ?? [ref.key])];
      return mark || ids.length > 1 ? [{ key: ref.key, ids, also: ref.also, ...inboxRowMark(mark, nowMs), ...(mark?.cut ? { cut: true as const } : {}) }] : [];
    });
  }

  /** A thread's files this session sent that are neither key nor archived nor trashed, and whether any file is key. */
  curation(threadId: string, session: string): { loose: number; anyKey: boolean } {
    let loose = 0;
    let anyKey = false;
    for (const ref of this.store.threadArtifactRefs(threadId)) {
      const mark = this.map().get(ref.key);
      if (mark?.key_set) anyKey = true;
      const own = ref.message.author.kind === "agent" && ref.message.author.session === session;
      if (own && ref.attachment && !mark) loose += 1;
    }
    return { loose, anyKey };
  }

  /** What each entry (a sent path or an att_ id) names in a thread: its artifact's key, or null. */
  keysOf(threadId: string, entries: readonly string[]): { entry: string; key: string | null }[] {
    const refs = this.store.threadArtifactRefs(threadId);
    return entries.map((entry) => ({ entry, key: refs.findLast((ref) => familyIds(ref).includes(entry) || this.familyAttachments(ref).some((a) => namesPath(a, entry)))?.key ?? null }));
  }

  private familyAttachments(ref: InboxArtifactRef<InboxMessage>): InboxAttachment[] {
    const ids = new Set(familyIds(ref));
    return this.store.threadMessageIds(ref.message.thread_id).flatMap((id) => this.store.message(id) ?? []).flatMap((m) => [...(m.attachments ?? []), ...(m.inline_images ?? [])].filter((a) => ids.has(a.id)));
  }

  /**
   * Empty: the trashed artifacts `keys` names (null: every one) are marked removed, then every removed artifact's
   * blob no live record uses is removed (so running it again finishes what a crash cut off). Answers what went.
   */
  empty(keys: readonly string[] | null): { artifacts: number; blobs: InboxRemovedBlob[]; held: number } {
    this.writable();
    const at = this.now().toISOString();
    let artifacts = 0;
    for (const mark of this.map().values()) {
      if (!mark.trashed || (keys && !keys.includes(mark.key))) continue;
      const ref = this.refOf(mark.thread_id, mark.key);
      const sizes = new Map((ref ? this.familyAttachments(ref) : []).map((a) => [a.sent_sha256, a.size]));
      this.map().set(mark.key, { key: mark.key, thread_id: mark.thread_id, ...(mark.cut ? { cut: mark.cut } : {}), removed: { at, bytes: [...sizes.values()].reduce((n, b) => n + b, 0) } });
      this.dirty.add(mark.key);
      artifacts += 1;
    }
    if (artifacts > 0) this.save();
    return { artifacts, ...this.removeBytes() };
  }

  /** A removed artifact's file: its bytes are never served again, from the moment of the mark, whether or not they are still on disk. */
  removedFile(threadId: string, id: string): boolean {
    return inboxFileTrashState(this.store, threadId, id) === "removed";
  }

  /** The timer: every artifact trashed 30 days ago by its own trash time (inboxTrashDue); and what a stop cut off is finished. */
  emptyDue(clock: { nowMs: number; upMs: number }): { artifacts: number; blobs: InboxRemovedBlob[]; held: number } {
    const due = this.all().filter((mark) => mark.trashed && inboxTrashDue(mark.trashed.at, clock.nowMs, clock.upMs)).map((mark) => mark.key);
    return due.length > 0 ? this.empty(due) : { artifacts: 0, ...this.removeBytes() };
  }

  /** The blobs of removed artifacts that are still on disk and that no live record uses, removed; `held`: those a send still holds. */
  private removeBytes(): { blobs: InboxRemovedBlob[]; held: number } {
    const removedIds = new Set<string>();
    for (const mark of this.map().values()) {
      if (!mark.removed) continue;
      const ref = this.refOf(mark.thread_id, mark.key);
      if (ref) for (const a of this.familyAttachments(ref)) removedIds.add(a.id);
    }
    if (removedIds.size === 0) return { blobs: [], held: 0 };
    const holds = inboxBlobsBeingSent();
    const named = new Map<string, string[]>();
    // A blob is still used while the store counts more uses of it than the removed files make.
    const removedUses = new Map<string, number>();
    for (const message of this.store.messagesCarrying(removedIds)) {
      for (const file of [...(message.attachments ?? []), ...(message.inline_images ?? [])]) {
        if (!removedIds.has(file.id)) continue;
        named.set(file.sent_sha256, [...(named.get(file.sent_sha256) ?? []), file.id]);
        removedUses.set(file.sent_sha256, (removedUses.get(file.sent_sha256) ?? 0) + 1);
      }
    }
    const gone: InboxRemovedBlob[] = [];
    let held = 0;
    // Read only while a removed file's bytes are still here: every pending upload is a file.
    let used: ReadonlySet<string> | null = null;
    for (const [sha256, ids] of named) {
      if (this.store.blobUses(sha256) > removedUses.get(sha256)! || !existsSync(inboxBlobPath(this.store.dir, sha256))) continue;
      if ((used ??= pendingInboxUploadBlobs(this.store.dir)).has(sha256)) continue;
      if (holds.has(sha256)) held += 1;
      else gone.push({ sha256, attachment_ids: ids });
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
    return { blobs: gone, held };
  }
}
