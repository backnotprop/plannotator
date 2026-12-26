/**
 * The comments of a file's own row (a picture's, a film's) on their way to the linked computer the thread lives on
 * (a `202` held write). Each is remembered by what was sent (its words, drawing, moment and files), with its
 * annotation id and its write's idempotency key, until that write (by its key) lands or is refused. A press whose
 * row holds exactly what one of them sent is that write again; any other press is a new comment (heldRowComment.ts).
 * A comment made in a text, markdown or code file is kept here the same way, by what it is on (heldFileComment.ts).
 * A picture's comment that left its box with its save (unsavedComments.ts) is kept here too, under its thread (`way`).
 *
 * Kept in this window's memory and in this browser (tabKept.ts: a reload or a closed tab keeps them), at most as long as the outbox keeps a write's answer (OUTBOX_KEEP_SETTLED_MS, inbox-outbox.ts).
 */
import type { Annotation, ImageAttachment } from '@plannotator/ui/types';
import type { InboxUpload, InboxVideoMark } from '@plannotator/core/inbox-types';
import { clearKept, onTakenOver, readKept, writeKept } from './tabKept';
import { anchorKeyOf, keepFileDrafts, peekFileDrafts, type FileCommentDraft } from './fileCommentDrafts';

/**
 * What the row held as it was pressed: its words, a drawing, a film's moment (and its stretch's `end`) and its mark on the frame, the files added to it. `on`: a comment
 * made in a text, markdown or code file instead (heldFileComment.ts), what it is on; a row's never has one.
 */
export type HeldRow = { text: string; markup: ImageAttachment | null; time?: number | null; end?: number | null; mark?: InboxVideoMark | null; files: readonly InboxUpload[]; on?: string };

/** `at`: when it was first pressed. `boxed`: the box still holds it (a reload puts it back; emptied by hand, not). */
export type HeldComment = { annotation: Annotation; key: string; row: HeldRow; at: number; boxed: boolean; way?: CommentWay };

/** Where a comment no box holds goes, and how its save stands (unsavedComments.ts). */
export interface CommentWay {
  state: 'saving' | 'held' | 'failed';
  thread: string;
  attachment: string;
  version: string;
  path: string;
  message: string;
  /** On the message's own words, not a file: when that message was made. */
  messageAt?: string;
  /** The linked computer its thread is on (null: this one), for a page that has not read its list yet. */
  machine?: string | null;
  /** The outbox key of its last write, while held for a linked computer. */
  write?: string;
  /** The person changed a comment that was saved, or whose save had been tried. */
  edited?: boolean;
  /** Sent already (from another window, say): no save changes it any more. */
  closed?: boolean;
  /** Edited since the write on its way was sent. */
  again?: boolean;
  /** Removed by the person: off the picture, and removed there once its save ends. */
  gone?: boolean;
  /** Why it was not saved. */
  why?: string;
  /** The file viewer waits for this save and says how it goes: shown here only once that page is gone. */
  viewer?: boolean;
  /** The key of its last write, while nobody said how that ended: the same words go again under it. */
  sending?: string;
  /** That write got no answer: the next page sends it again by itself. */
  cut?: boolean;
  /** The save this one was made over (its `updated_at`), null for a new comment. */
  was?: string | null;
  /** Sent again by itself, and refused: the comment was changed since. Only the person sends these words over it. */
  changed?: boolean;
  /** Pictures it had still to bring, which a reload loses: the person sends it again. */
  frames?: boolean;
}

const KEEP_MS = 7 * 24 * 3600_000;
const PREFIX = 'plannotator-inbox-held-comments:';
const memory = new Map<string, readonly HeldComment[]>();
const listeners = new Set<(file: string, landed: HeldComment) => void>();
const watchers = new Set<() => void>();
let changes = 0;

/** Counts every change to what is kept here (`onHeldCommentsChange` says when). */
export const heldCommentsVersion = (): number => changes;
export function onHeldCommentsChange(listener: () => void): () => void {
  watchers.add(listener);
  return () => void watchers.delete(listener);
}
/** The names comments are kept under, as this window has read them. */
export const heldCommentFiles = (): string[] => [...memory.keys()];

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isWay = (way: unknown): boolean =>
  isObject(way) && ['saving', 'held', 'failed'].includes(way.state as string) && ['thread', 'attachment', 'version', 'path', 'message'].every((name) => typeof way[name] === 'string');

/** A stored entry as this window writes it (another or older value under the name is dropped, never read). */
function isHeldComment(one: unknown): one is HeldComment {
  if (!isObject(one) || typeof one.key !== 'string' || !isObject(one.annotation) || typeof one.annotation.id !== 'string') return false;
  if (one.way !== undefined && !isWay(one.way)) return false;
  if (typeof one.at !== 'number' || typeof one.boxed !== 'boolean' || !isObject(one.row)) return false;
  const { text, markup, time, end, files, on } = one.row;
  const markupOk = markup === null || (isObject(markup) && typeof markup.path === 'string');
  const timeOk = [time, end].every((at) => at === undefined || at === null || typeof at === 'number');
  const onOk = on === undefined || typeof on === 'string';
  return typeof text === 'string' && markupOk && timeOk && onOk && Array.isArray(files) && files.every((upload) => isObject(upload) && typeof upload.upload_id === 'string');
}

function readHeld(text: string | null): HeldComment[] {
  const parsed: unknown = JSON.parse(text ?? '[]');
  return Array.isArray(parsed) ? parsed.filter(isHeldComment) : [];
}

/** The file's row comments still on their way (or not heard of since: refused while no pane followed them). */
export function heldComments(file: string): readonly HeldComment[] {
  let kept = memory.get(file);
  if (!kept) {
    try {
      kept = readHeld(readKept(PREFIX + file));
    } catch {
      kept = [];
    }
    memory.set(file, kept);
  }
  return kept.filter((one) => Date.now() - one.at < KEEP_MS);
}

function write(file: string, list: readonly HeldComment[]): void {
  memory.set(file, list);
  try {
    writeKept(PREFIX + file, list.length > 0 ? JSON.stringify(list) : null);
  } catch {
    // Storage full or off: the window's memory still has them.
  }
  changes += 1;
  for (const watcher of [...watchers]) watcher();
}

/**
 * Held (again): remembered under its key, from its first press. A later write of a file's comment (an edit of it, or
 * other words pressed while it is held: the same annotation id) replaces the one held before it: one held write per
 * comment, the newest (the outbox delivers both in order, and the other computer keeps the last under its id).
 */
export function keepHeldComment(file: string, comment: HeldComment): void {
  const list = heldComments(file);
  const was = list.find((one) => one.key === comment.key);
  const replaced = (one: HeldComment) => comment.row.on !== undefined && one.row.on !== undefined && one.annotation.id === comment.annotation.id;
  write(file, [...list.filter((one) => one !== was && !replaced(one)), { ...comment, at: was?.at ?? comment.at }]);
}

/**
 * The write under `key` settled: it waits no more. Landed: the file's kept row draft (or comment, or edit) that is
 * still exactly it goes too (the box was closed), and a box on screen that holds exactly it empties (`onHeldCommentLanded`).
 */
export function settleHeldComment(file: string, key: string, landed: boolean): void {
  const list = heldComments(file);
  const done = list.find((one) => one.key === key);
  if (!done) return;
  write(file, list.filter((one) => one !== done));
  if (!landed) return;
  const waiting = peekFileDrafts(file);
  const rest = waiting.flatMap((draft): FileCommentDraft[] => {
    const left = draft.kind === 'row' ? rowAfter(draft, done.row) : draftIs(draft, done.row) ? null : draft;
    return left ? [left] : [];
  });
  if (rest.length !== waiting.length || rest.some((draft, n) => draft !== waiting[n])) keepFileDrafts(file, rest);
  for (const listener of [...listeners]) listener(file, done);
}

type BoxDraft = Exclude<FileCommentDraft, { kind: 'row' }>;
/** What a text, markdown or code file's comment is on (HeldRow.on): an edit, the comment it edits; a new one, its anchor. */
export const fileCommentOn = (draft: BoxDraft): string => (draft.kind === 'edit' ? `edit:${draft.id}` : anchorKeyOf(draft.annotation));
/** Whether a kept comment or edit is exactly the file comment `sent` (on the same thing, the same words). */
export const draftIs = (draft: BoxDraft, sent: HeldRow): boolean =>
  sent.on !== undefined && fileCommentOn(draft) === sent.on && (draft.kind === 'edit' ? draft.text : (draft.annotation.text ?? '')).trim() === sent.text.trim();

/** The box holds `row` now: each comment is put back by a reload only while the box holds it. */
export function boxHolds(file: string, row: HeldRow): void {
  const list = heldComments(file);
  if (list.every((one) => one.boxed === holds(row, one.row))) return;
  write(file, list.map((one) => ({ ...one, boxed: holds(row, one.row) })));
}

/** The files of the row that ride `annotation` (a drawing's check with no words sends none of them). */
export function filesSent(files: readonly InboxUpload[], annotation: Annotation): InboxUpload[] {
  return files.filter((upload) => (annotation.images ?? []).some((image) => image.path.startsWith(`${upload.upload_id}/`)));
}

/** Whether a row (the box, a kept draft) holds what was sent: the same words, drawing and moment, and its files when it sent any. */
export function holds(row: Pick<HeldRow, 'text' | 'markup' | 'time' | 'end'> & { files?: readonly InboxUpload[] }, sent: HeldRow): boolean {
  return sameRow({ ...row, files: sent.files.length > 0 ? row.files : [] }, sent);
}

type RowLeft = Pick<HeldRow, 'text' | 'markup' | 'time' | 'end' | 'mark'> & { files?: readonly InboxUpload[]; late?: readonly unknown[]; frame?: Blob | null };

/**
 * A row once `sent` landed: as it is when it does not hold it; else what did not go with it (the files a drawing's
 * check left in the box), or null when nothing is left.
 */
export function rowAfter<D extends RowLeft>(row: D, sent: HeldRow): D | null {
  if (!holds(row, sent)) return row;
  // What it did not carry stays: its other files, and uploads still on their way.
  const files = row.files?.filter((upload) => !sent.files.some((one) => one.upload_id === upload.upload_id));
  const left = (files?.length ?? 0) > 0 || (row.late?.length ?? 0) > 0;
  return left ? { ...row, text: '', markup: null, time: null, ...('end' in row ? { end: null } : {}), ...('mark' in row ? { mark: null } : {}), ...(files ? { files } : {}), ...('frame' in row ? { frame: null } : {}) } : null;
}

/** Whether the row holds exactly what was pressed (same words as sent, trimmed; drawing, moment, files, what it is on). */
export function sameRow(a: Pick<HeldRow, 'text' | 'markup' | 'time' | 'end' | 'mark' | 'on'> & { files?: readonly InboxUpload[] }, b: HeldRow): boolean {
  const ids = (files: readonly InboxUpload[] | undefined) => (files ?? []).map((file) => file.upload_id).join('\u0000');
  const sameMarkup = (a.markup?.path ?? null) === (b.markup?.path ?? null);
  const sameOn = (a.on ?? null) === (b.on ?? null);
  const sameMark = JSON.stringify(a.mark ?? null) === JSON.stringify(b.mark ?? null);
  return a.text.trim() === b.text.trim() && sameMarkup && sameMark && sameOn && (a.time ?? null) === (b.time ?? null) && (a.end ?? null) === (b.end ?? null) && ids(a.files) === ids(b.files);
}

export function onHeldCommentLanded(listener: (file: string, landed: HeldComment) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

onTakenOver(PREFIX, (name, text) => {
  const file = name.slice(PREFIX.length);
  const list = heldComments(file);
  const theirs = readHeld(text).filter((one) => !list.some((own) => own.key === one.key || own.annotation.id === one.annotation.id));
  if (theirs.length > 0) write(file, [...list, ...theirs]);
  if (file.startsWith('thread:')) void import('./unsavedComments').then(({ sendCutOff }) => sendCutOff(file.slice(7)));
  return true;
});

/** For tests: a reload (this window's memory starts clean; what the browser keeps stays). */
export function forgetHeldCommentsInMemory(): void {
  memory.clear();
}

/** For tests: forget every held comment. */
export function clearHeldComments(): void {
  memory.clear();
  clearKept(PREFIX);
}
