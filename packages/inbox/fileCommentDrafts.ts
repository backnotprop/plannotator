/**
 * A comment being written when its file closes (approval
 * "inbox-file-close-keeps-comment-draft", 2026-11-07): closing the file, or
 * going to another one, never asks; the words (and what they were on) wait
 * here, and are back in the comment box when that same file opens again.
 *
 * Kept in this window's memory and in this browser, as the held comments are
 * (tabKept.ts): a reload or a closed tab closes the file the same way
 * (AttachmentPane's `pagehide`), so it keeps all but an upload still on its way
 * and a film's frame, which is read again. A hidden tab, which a phone may end
 * without a `pagehide`, stores what its open file holds (`storeOpenFile`). A film's row is also kept as it is
 * typed (`keepRowWords`). A file is one attachment at one version
 * (`fileDraftKey`); attachment ids are unique, so the thread needs no part of
 * the key.
 */
import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { Annotation, ImageAttachment } from '@plannotator/ui/types';
import { lookForClosedTabs, onTakenOver, readKept, writeKept } from './tabKept';
import { isKeptByHost, joinDrafts, joinWords, type DraftMark, type StoredCommentDraft } from '@plannotator/ui/utils/commentDraftStore';
import { isSpentDraft } from './spentDrafts';
import type { NaturalBox } from '@plannotator/ui/components/ImageZoomStage';
import { readInboxVideoMark, type InboxAttachmentState, type InboxUpload, type InboxVideoMark } from '@plannotator/core/inbox-types';

/** `sha`: the bytes it was written on (absent: a draft kept before that was). */
export type FileCommentDraft = { sha?: string } & (
  /** A comment composer of the viewer (a selection's, a pin's, code lines', a diagram part's): its anchor, its words as `text`; a phone page's pin card, the files added to it (`late`: still uploading as it closed). */
  | { kind: 'comment'; annotation: Annotation; files?: readonly InboxUpload[]; late?: readonly Promise<InboxUpload | null>[]; /** The comment box it was in (its `draftKey`), and which writing it is. */ box?: string; mark?: DraftMark }
  /** A saved comment's edit box, its words changed and not saved. */
  | { kind: 'edit'; id: string; text: string }
  /** The file's own comment row (an image's, a film's): its words, a drawing not yet added, the image's spot or area it is on (`box`), a film's pinned moment, its mark and frame, the files added to it (`late`: still uploading as it closed). */
  | { kind: 'row'; text: string; markup: ImageAttachment | null; box?: NaturalBox | null; time?: number | null; end?: number | null; mark?: InboxVideoMark | null; frame?: Blob | null; files?: readonly InboxUpload[]; late?: readonly Promise<InboxUpload | null>[] }
);

const drafts = new Map<string, FileCommentDraft[]>();
/** The files whose boxes hold their drafts now: what they hold as they close replaces what waits. */
const open = new Set<string>();
/** By open file, its pane's way to take a closed tab's words now (lateWords.ts): false, they wait. */
const late = new Map<string, (drafts: FileCommentDraft[]) => boolean>();
const STORED = 'plannotator-inbox-file-drafts:';
/** Before a file's draft key, in the `draftKey` of a box on it (boxDraftsReload.ts). */
export const SCOPE = 'inbox-file:';

const wordsOf = ({ annotation, mark }: Extract<FileCommentDraft, { kind: 'comment' }>): StoredCommentDraft => ({ text: annotation.text ?? '', images: annotation.images ?? [], mark });

function isDraft(one: unknown): one is FileCommentDraft {
  if (typeof one !== 'object' || one === null) return false;
  const { kind, id, text, annotation, files } = one as Record<string, unknown>;
  if (files !== undefined && !Array.isArray(files)) return false;
  if (kind === 'comment') return typeof annotation === 'object' && annotation !== null && typeof (annotation as Annotation).id === 'string';
  return typeof text === 'string' && (kind === 'row' || (kind === 'edit' && typeof id === 'string'));
}

/** Read once: whoever asks again gets the same objects, by which the pane knows a draft its row took. */
function waitingFor(key: string): FileCommentDraft[] {
  const all = drafts.get(key) ?? onePerSpot(stored(key));
  const kept = all.some(isSpent) ? all.filter((one) => !isSpent(one)) : all;
  if (kept.length > 0) drafts.set(key, kept);
  return kept;
}

const stored = (key: string): FileCommentDraft[] => readDrafts(() => readKept(STORED + key));

function readDrafts(read: () => string | null): FileCommentDraft[] {
  try {
    const kept: unknown = JSON.parse(read() ?? '[]');
    return Array.isArray(kept) ? kept.filter(isDraft).map((one) => (one.kind === 'row' ? { ...one, markup: one.markup ?? null, mark: readInboxVideoMark(one.mark) } : one)) : [];
  } catch {
    return [];
  }
}

function store(key: string, kept: readonly FileCommentDraft[]): void {
  try {
    const plain = kept.map((one) => ({ ...one, late: undefined, frame: undefined })).filter((one) => draftHasWords(one as FileCommentDraft));
    writeKept(STORED + key, plain.length > 0 ? JSON.stringify(plain) : null);
  } catch {
    // No storage here, or it is full: this window's memory has them.
  }
}

export const fileDraftKey = (attachmentId: string, version: string) => `${attachmentId}\u0000${version}`;

/** What waits for this file now (nothing removed). */
export function peekFileDrafts(key: string): readonly FileCommentDraft[] {
  return waitingFor(key);
}

/** Take what waits for this file: it is the open file's again until it closes. */
export function takeFileDrafts(key: string): FileCommentDraft[] {
  const kept = waitingFor(key);
  open.add(key);
  drafts.delete(key);
  store(key, []);
  return kept;
}

function closed(key: string): void {
  if (open.delete(key)) lookForClosedTabs();
}

/** For the file's pane, while it is open. */
export function onLateDrafts(key: string, take: (drafts: FileCommentDraft[]) => boolean): () => void {
  late.set(key, take);
  return () => {
    if (late.get(key) === take) late.delete(key);
    closed(key);
  };
}

const writtenOn = (kept: readonly FileCommentDraft[], sha: string | undefined) => onePerSpot(sha ? kept.map((one) => (one.sha ? one : { ...one, sha })) : kept);

/** Whether two drafts are one box's: on the same thing (or edits of the same comment), in the same version. */
function sameSpot(a: FileCommentDraft, b: FileCommentDraft): boolean {
  if (a.sha && b.sha && a.sha !== b.sha) return false;
  if (a.kind === 'edit') return b.kind === 'edit' && a.id === b.id;
  if (a.kind !== 'comment' || b.kind !== 'comment') return false;
  if (a.box && b.box) return a.box === b.box;
  return !a.annotation.imageRegion && !b.annotation.imageRegion && anchorKeyOf(a.annotation) === anchorKeyOf(b.annotation);
}

function joined(first: FileCommentDraft, then: FileCommentDraft): FileCommentDraft {
  if (first.kind === 'edit' && then.kind === 'edit') return { ...first, text: joinWords(first.text, then.text) };
  if (first.kind !== 'comment' || then.kind !== 'comment') return first;
  const { mark, ...words } = joinDrafts(wordsOf(first), wordsOf(then));
  const mentions = [...new Set([...(first.annotation.mentions ?? []), ...(then.annotation.mentions ?? [])])];
  const files = [...(first.files ?? []), ...(then.files ?? [])];
  const late = [...(first.late ?? []), ...(then.late ?? [])];
  return {
    ...first,
    annotation: { ...first.annotation, ...words, ...(mentions.length > 0 ? { mentions } : {}) },
    box: first.box ?? then.box,
    mark,
    ...(files.length > 0 ? { files } : {}),
    ...(late.length > 0 ? { late } : {}),
  };
}

/** Sent or thrown away; or a held comment's own words, which heldComments.ts has until they arrive. */
const isSpent = (one: FileCommentDraft): boolean => one.kind === 'comment' && (isKeptByHost(one) || isSpentDraft(one.mark)) && !one.files?.length;

/** One box opens on a thing, and saving it uses up what it shows: the words several tabs left there are one draft. */
function onePerSpot(kept: readonly FileCommentDraft[]): FileCommentDraft[] {
  const one: FileCommentDraft[] = [];
  for (const draft of kept) {
    if (isSpent(draft)) continue;
    const at = one.findIndex((other) => sameSpot(other, draft));
    if (at < 0) one.push(draft);
    else one[at] = joined(one[at]!, draft);
  }
  return one;
}

/** What the file held as it closed, in place of what waited before (nothing typed: nothing waits). `sha`: the bytes it showed. */
export function keepFileDrafts(key: string, held: readonly FileCommentDraft[], sha?: string): void {
  if (sha !== undefined) closed(key);
  const kept = writtenOn(held, sha);
  if (kept.length === 0) drafts.delete(key);
  else drafts.set(key, [...kept]);
  store(key, kept);
}

/** The tab is hidden and may be ended there: what the open file holds, stored while its boxes keep it. */
export const storeOpenFile = (key: string, held: readonly FileCommentDraft[], sha: string): void => store(key, writtenOn(held, sha));
/** The tab is shown again: the boxes have it, and only they know what is sent or discarded from now on. */
export const forgetOpenFile = (key: string): void => store(key, drafts.get(key) ?? []);

/** Whether a comment written in a file waits here for it. */
export function fileDraftsWaiting(): boolean {
  for (const kept of drafts.values()) if (kept.some(draftHasWords)) return true;
  return false;
}

/** Whether a draft holds anything worth keeping. */
export function draftHasWords(draft: FileCommentDraft): boolean {
  switch (draft.kind) {
    case 'comment':
      return (draft.annotation.text ?? '').trim() !== '' || (draft.annotation.images?.length ?? 0) > 0 || (draft.files?.length ?? 0) > 0 || (draft.late?.length ?? 0) > 0;
    case 'edit':
      return true;
    case 'row':
      return draft.text.trim() !== '' || draft.markup !== null || (draft.files?.length ?? 0) > 0 || (draft.late?.length ?? 0) > 0;
  }
}

/**
 * What a comment is on, as a key: two comments on the same words, lines,
 * pin or part read the same. A comment saved on what a kept draft is on
 * replaces it (the person wrote it again there).
 */
export function anchorKeyOf(annotation: Annotation): string {
  const a = annotation as Annotation & { inboxCode?: { lineStart: number; lineEnd: number } };
  return JSON.stringify([
    a.type,
    a.originalText,
    a.startMeta ?? null,
    a.endMeta ?? null,
    a.htmlAnchor?.selector ?? null,
    a.diagramAnchor ?? null,
    a.inboxCode ? [a.inboxCode.lineStart, a.inboxCode.lineEnd] : null,
  ]);
}

const ROW_WORDS = 'plannotator-inbox-row-words:';

/** What a film's row holds as it is written, for a reload or a closed tab (its frame is read again from the film). */
export function keepRowWords(key: string, row: RowDraft | null): void {
  try {
    writeKept(ROW_WORDS + key, row && draftHasWords(row) ? JSON.stringify(row) : null);
  } catch {
    // No storage here, or it is full: the words are in this window's memory.
  }
}

export function readRowWords(key: string): (RowDraft & { files: readonly InboxUpload[] }) | null {
  try {
    const row = JSON.parse(readKept(ROW_WORDS + key) ?? 'null') as RowDraft | null;
    const time = (at: unknown) => at == null || typeof at === 'number';
    if (row?.kind !== 'row' || typeof row.text !== 'string' || !time(row.time) || !time(row.end) || !Array.isArray(row.files)) return null;
    return { ...row, markup: null, mark: readInboxVideoMark(row.mark), files: row.files };
  } catch {
    return null;
  }
}

/** A file's two versions, as its drafts are kept: the file as it is now, and the one sent. */
type Versions = Pick<InboxAttachmentState, 'id' | 'sent_sha256' | 'current' | 'changed_since_sent' | 'unavailable'>;

/**
 * Which of a file's drafts change version before it opens at `shown`: those written on the version sent go there once
 * the file is another; with one version only, all go to the one shown.
 */
export function draftMoves(file: Versions, shown: 'current' | 'sent'): { from: string; to: string; mine: (sha: string | undefined) => boolean } | null {
  const [now, sent] = ['current', file.sent_sha256] as const;
  if (file.unavailable) return { from: now, to: sent, mine: () => true };
  // Not read yet.
  if (!file.current) return null;
  if (file.changed_since_sent) return { from: now, to: sent, mine: (sha) => sha === file.sent_sha256 };
  return shown === 'sent' ? { from: now, to: sent, mine: () => true } : { from: sent, to: now, mine: () => true };
}

/** The words of two rows of one film in its one row, at the first one's moment. */
const joinRows = (first: RowDraft, then: RowDraft): RowDraft => ({
  ...first,
  text: joinWords(first.text, then.text),
  files: [...(first.files ?? []), ...(then.files ?? [])],
});

/** `older`: those moved were written on the older version. */
export function moveFileDrafts(from: string, to: string, mine: (sha: string | undefined) => boolean, older: boolean): void {
  const kept = waitingFor(from);
  const going = kept.filter((one) => mine(one.sha));
  if (going.length > 0) {
    keepFileDrafts(from, kept.filter((one) => !mine(one.sha)));
    keepFileDrafts(to, [...waitingFor(to), ...going.map((one) => (one.kind === 'comment' && one.box ? { ...one, box: one.box.replace(SCOPE + from, SCOPE + to) } : one))]);
  }
  const row = readRowWords(from);
  if (!row || !mine(row.sha)) return;
  const there = readRowWords(to);
  const joined = !there ? row : older ? joinRows(row, there) : joinRows(there, row);
  keepRowWords(to, joined);
  keepRowWords(from, null);
  if (!there) return;
  // The row takes what this window's memory has before the stored words: that has both too.
  const held = waitingFor(to);
  const rows = held.filter((one): one is RowDraft => one.kind === 'row');
  if (rows.length === 0) return;
  const frame = rows.find((one) => one.time === joined.time)?.frame ?? null;
  keepFileDrafts(to, [...held.filter((one) => one.kind !== 'row'), { ...joined, frame, late: rows.flatMap((one) => one.late ?? []) }]);
}

onTakenOver(STORED, (name, text) => {
  const key = name.slice(STORED.length);
  if (open.has(key)) {
    const theirs = onePerSpot(readDrafts(() => text));
    return theirs.length === 0 || (late.get(key)?.(theirs) ?? false);
  }
  const own = waitingFor(key);
  const has = new Set(own.map((one) => JSON.stringify(one)));
  const theirs = readDrafts(() => text).filter((one) => !has.has(JSON.stringify(one)));
  if (own.length === 0) writeKept(name, text);
  else if (theirs.length > 0) keepFileDrafts(key, [...own, ...theirs]);
  return true;
});
onTakenOver(ROW_WORDS, (name, text) => {
  const key = name.slice(ROW_WORDS.length);
  if (open.has(key) || readRowWords(key)) return false;
  writeKept(name, text);
  return true;
});

/** For tests: forget every kept draft. */
export function clearFileDrafts(): void {
  for (const key of drafts.keys()) store(key, []);
  drafts.clear();
  open.clear();
}

/** A viewer comment's draft, as the pane puts it back. */
export type CommentDraft = Extract<FileCommentDraft, { kind: 'comment' }>;

/** A row draft, as the file's own comment row takes it. */
export type RowDraft = Extract<FileCommentDraft, { kind: 'row' }>;

/** Put a closed tab's words in the open row; false: it holds something, or cannot. */
export type FillRow = (row: RowDraft) => boolean;

/**
 * What the pane gives the file's own comment row (an image's, a film's):
 * the draft waiting for it as it mounts, and a way to be read as the file
 * closes. The row is keyed by file, so it mounts fresh for each.
 */
export interface FileDraftSeat {
  /** The row's waiting draft (read in its first render: nothing is removed). */
  peekRow: () => RowDraft | null;
  /** Read the row's words as the file closes; returns the way to stop. */
  register: (read: () => RowDraft | null, fill?: FillRow) => () => void;
}

export const FileDraftContext = createContext<FileDraftSeat | null>(null);

/** For the file's own comment row: its waiting draft (once, as it mounts), and its words read as the file closes. */
export function useRowDraft(read: () => RowDraft | null, fill?: FillRow): RowDraft | null {
  const seat = useContext(FileDraftContext);
  const [initial] = useState(() => seat?.peekRow() ?? null);
  const readRef = useRef(read);
  readRef.current = read;
  const fillRef = useRef(fill);
  fillRef.current = fill;
  // A layout effect: still registered when the pane, closing, reads it (a parent's cleanup runs before its children's).
  useLayoutEffect(() => seat?.register(() => readRef.current(), (row) => fillRef.current?.(row) ?? false), [seat]);
  return initial;
}
