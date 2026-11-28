/**
 * A file's own comment row (an image's, a film's, an HTML page's) whose comment is on its way to the linked computer
 * the thread lives on (a `202` held write), or came back refused: kept here from that answer until the comment is
 * listed, so its words, drawing and files outlive the box (the file closing, the phone's pin card closing, a thread
 * switch, a reload) and a press again is the same comment (its id, and with the same words its very write).
 *
 * Kept in this window's memory and in sessionStorage, as the Ask box's unsent words are (ask/askWords.ts): a reload in
 * this tab keeps them. One per file (`fileDraftKey`): a row has one box.
 */
import type { Annotation, ImageAttachment } from '@plannotator/ui/types';
import type { InboxUpload } from '@plannotator/core/inbox-types';
import type { MachineView, OutboxView } from './api';
import { keepFileDrafts, peekFileDrafts } from './fileCommentDrafts';

/** What the row held as it was pressed: its words, a drawing, a film's moment, the files added to it. */
export type HeldRow = { text: string; markup: ImageAttachment | null; time?: number | null; files: readonly InboxUpload[] };

export type HeldComment = {
  file: string;
  /** The comment as it was sent: its id is the row's comment's until it is listed. */
  annotation: Annotation;
  /** Its write's idempotency key while that write is unsettled; null once refused (a press again is a new write). */
  key: string | null;
  /** The outbox entry and its machine as the `202` named them, to say the status again after a reload. */
  outbox: OutboxView | null;
  machine: Pick<MachineView, 'name' | 'state'> | null;
  row: HeldRow;
};

const PREFIX = 'plannotator-inbox-held-comment:';
const memory = new Map<string, HeldComment>();
const listeners = new Set<(landed: HeldComment) => void>();

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/** The file's held (or refused) row comment, if any. */
export function heldComment(file: string): HeldComment | null {
  const kept = memory.get(file);
  if (kept) return kept;
  try {
    const raw = storage()?.getItem(PREFIX + file);
    const parsed = raw ? (JSON.parse(raw) as HeldComment) : null;
    if (parsed && parsed.file === file && parsed.annotation && typeof parsed.annotation.id === 'string') {
      memory.set(file, parsed);
      return parsed;
    }
  } catch {
    // Unreadable: nothing waits.
  }
  return null;
}

export function keepHeldComment(comment: HeldComment): void {
  memory.set(comment.file, comment);
  try {
    storage()?.setItem(PREFIX + comment.file, JSON.stringify(comment));
  } catch {
    // Storage full or off: the window's memory still has it.
  }
}

export function dropHeldComment(file: string, id?: string): void {
  const kept = heldComment(file);
  if (!kept || (id !== undefined && kept.annotation.id !== id)) return;
  memory.delete(file);
  try {
    storage()?.removeItem(PREFIX + file);
  } catch {
    // Off: nothing was kept there.
  }
}

/** Whether the row holds exactly what was pressed (same words, drawing, moment and files). */
export function sameRow(a: Pick<HeldRow, 'text' | 'markup' | 'time'> & { files?: readonly InboxUpload[] }, b: HeldRow): boolean {
  const ids = (files: readonly InboxUpload[] | undefined) => (files ?? []).map((file) => file.upload_id).join('\u0000');
  return a.text === b.text && (a.markup?.path ?? null) === (b.markup?.path ?? null) && (a.time ?? null) === (b.time ?? null) && ids(a.files) === ids(b.files);
}

/** A row's comment box listens: a held comment landed (`heldCommentLanded`). */
export function onHeldComment(listener: (landed: HeldComment) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The comment of `file` with id `id` landed: it is listed, so it waits no more, and the file's kept row draft that is
 * still exactly those words goes too (the box was closed). A row on screen clears itself (`onHeldComment`).
 */
export function heldCommentLanded(file: string, id: string): void {
  const kept = heldComment(file);
  if (!kept || kept.annotation.id !== id) return;
  dropHeldComment(file, id);
  const waiting = peekFileDrafts(file);
  const rest = waiting.filter((draft) => !(draft.kind === 'row' && sameRow(draft, kept.row)));
  if (rest.length !== waiting.length) keepFileDrafts(file, rest);
  for (const listener of [...listeners]) listener(kept);
}

/** Refused (or never sent): the words stay (in the box, the file's kept draft and here); a press again is a new write of the same comment. */
export function heldCommentRefused(file: string, id: string): void {
  const kept = heldComment(file);
  if (!kept || kept.annotation.id !== id || kept.key === null) return;
  keepHeldComment({ ...kept, key: null, outbox: null });
}

/** For tests: a reload (this window's memory starts clean; sessionStorage stays). */
export function forgetHeldCommentsInMemory(): void {
  memory.clear();
}

/** For tests: forget every held comment of this window (sessionStorage's too). */
export function clearHeldComments(): void {
  for (const file of [...memory.keys()]) dropHeldComment(file);
  try {
    const store = storage();
    if (!store) return;
    for (let i = store.length - 1; i >= 0; i--) {
      const name = store.key(i);
      if (name?.startsWith(PREFIX)) store.removeItem(name);
    }
  } catch {
    // Off.
  }
}
