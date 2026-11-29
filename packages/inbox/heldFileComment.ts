/**
 * A comment made in a text, markdown or code file of a linked computer's thread (its file-level comment, one on
 * selected words, a code block or lines, an edit of a listed comment), held for that computer (a `202`). Kept as a
 * picture's or a film's row comment is (heldComments.ts), by what it is on and its words: it is back in its box, with
 * the held status beside it, until it lands, and a reload in this tab puts it back there again. A press of the same
 * words on the same thing is that write again (its annotation id and idempotency key: the outbox answers the entry it
 * has, so the other computer never gets it twice); any other press is a new comment. Nothing is sent unpressed.
 */
import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type { Annotation } from '@plannotator/ui/types';
import type { ViewerHandle } from '@plannotator/ui/components/Viewer';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { InboxHeldError } from './api';
import type { HeldThen } from './components/heldWrite';
import type { CommentDraft, FileCommentDraft } from './fileCommentDrafts';
import { draftIs, fileCommentOn, heldComments, onHeldCommentLanded, settleHeldComment, type HeldComment } from './heldComments';
import { newKey, rowWrote, type RowSave } from './heldRowComment';

type Pane = {
  /** The open file (fileDraftKey). */
  file: string;
  /** Its listed comments (an edit is of one of these). */
  listed: readonly Annotation[];
  viewer: RefObject<ViewerHandle | null>;
  section: RefObject<HTMLElement | null>;
  /** Set while the pane's boxes are pressed to close them: their "save" lands there, not as a comment. */
  capturing: MutableRefObject<FileCommentDraft[] | null>;
  /** Whether a comment popover's box is this pane's. */
  ownsBox: (area: HTMLTextAreaElement) => boolean;
  /** Put kept comments and edits back in their boxes (`true`: the file is on screen). */
  putBack: (drafts: FileCommentDraft[], onScreen: boolean) => void;
  /** What the pane holds back from its boxes (`putBack`): not on screen yet, or put back and not seen yet. */
  waiting: MutableRefObject<FileCommentDraft[]>;
  reopenNext: MutableRefObject<CommentDraft | null>;
  reopening: MutableRefObject<{ draft: FileCommentDraft; seen: () => boolean }[]>;
};
/** A press as it is sent: the comment, and the write's key and what it holds (none: a page's comment, as before). */
export type FileSent = { annotation: Annotation; save?: RowSave };

const pictures = (annotation: Annotation) => (annotation.images ?? []).map((image) => image.path).join('\u0000');
const isEdit = (one: HeldComment) => one.row.on?.startsWith('edit:') === true;
const draftOf = (one: HeldComment): FileCommentDraft =>
  isEdit(one) ? { kind: 'edit', id: one.annotation.id, text: one.annotation.text ?? '' } : { kind: 'comment', annotation: one.annotation };
const landedIn = (one: HeldComment, listed: readonly Annotation[]) =>
  listed.some((annotation) => annotation.id === one.annotation.id && (!isEdit(one) || (annotation.text ?? '').trim() === one.row.text.trim()));
const fileOnes = (file: string) => heldComments(file).filter((one) => one.row.on !== undefined);
const pressEnter = (area: HTMLTextAreaElement) =>
  area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true, composed: true }));

/** The pane's file comments on their way to another computer (AttachmentPane.tsx `save`). */
export function useHeldFileComments(pane: Pane) {
  const live = useRef(pane);
  live.current = pane;
  // Landed: a box still holding exactly it closes (its words are the listed comment now), and its mark is drawn.
  useEffect(
    () =>
      onHeldCommentLanded((file, landed) => {
        const p = live.current;
        if (file !== p.file || landed.row.on === undefined) return;
        // Held back from a box (a second held comment as the file opened): it is listed now, so it never opens again.
        const spent = (draft: FileCommentDraft) => draft.kind !== 'row' && draftIs(draft, landed.row);
        p.waiting.current = p.waiting.current.filter((draft) => !spent(draft));
        if (p.reopenNext.current && spent(p.reopenNext.current)) p.reopenNext.current = null;
        p.reopening.current = p.reopening.current.filter((entry) => !spent(entry.draft));
        const caught: FileCommentDraft[] = [];
        p.capturing.current = caught;
        try {
          for (const area of boxesOf(p, landed)) if (area.value.trim() === landed.row.text.trim()) pressEnter(area);
        } finally {
          p.capturing.current = null;
        }
        // The mark each closed box's "save" drew goes; a box on something else with the same words opens again.
        for (const draft of caught) if (draft.kind === 'comment') p.viewer.current?.removeHighlight(draft.annotation.id);
        const other = caught.filter((draft) => draft.kind !== 'row' && !draftIs(draft, landed.row));
        if (other.length > 0) p.putBack(other, true);
        if (!isEdit(landed)) p.viewer.current?.applySharedAnnotations([landed.annotation]);
      }),
    [],
  );
  // Listed (its landing read another way: the file opened again, a reload): it waits no more.
  useEffect(() => {
    for (const one of fileOnes(pane.file)) if (landedIn(one, pane.listed)) settleHeldComment(pane.file, one.key, true);
  }, [pane.file, pane.listed]);
  return {
    /** What a press sends: the same words on the same thing as a held comment are that write again; else a new one. */
    write(annotation: Annotation): FileSent {
      const p = live.current;
      const on = fileCommentOn(p.listed.some((one) => one.id === annotation.id) ? { kind: 'edit', id: annotation.id, text: '' } : { kind: 'comment', annotation });
      const text = annotation.text ?? '';
      const same = fileOnes(p.file).find(
        (one) => one.row.on === on && one.row.text.trim() === text.trim() && (pictures(annotation) === '' || pictures(annotation) === pictures(one.annotation)),
      );
      if (!same) return { annotation, save: { key: newKey(), file: p.file, row: { text, markup: null, files: [], on } } };
      // The mark the press drew is the held comment's.
      if (same.annotation.id !== annotation.id && !isEdit(same)) {
        p.viewer.current?.removeHighlight(annotation.id);
        p.viewer.current?.applySharedAnnotations([same.annotation]);
      }
      return { annotation: same.annotation, save: { key: same.key, file: p.file, row: same.row } };
    },
    /** Saved at once: a held edit of the same comment before it waits no more (the outbox sends in order, so this one is last). */
    saved<T>(sent: FileSent, record: T): T {
      const save = sent.save;
      if (save?.row.on?.startsWith('edit:')) for (const one of fileOnes(save.file)) if (one.row.on === save.row.on && one.key !== save.key) settleHeldComment(save.file, one.key, false);
      return record;
    },
    /** The save failed (`cause`): held, it is remembered and back in its box; the follow-up for `useHeldWrite.say`. */
    wrote(sent: FileSent, cause: unknown, listed: (record: InboxAnnotationRecord) => void): HeldThen | undefined {
      const then = rowWrote(sent.save, sent.annotation, cause, listed);
      const p = live.current;
      // On another file now: it is back in its box when that file opens (`withHeld`).
      if (!(cause instanceof InboxHeldError) || sent.save?.row.on === undefined || sent.save.file !== p.file) return then;
      const one = heldComments(p.file).find((kept) => kept.key === sent.save!.key);
      if (!one) return then;
      if (!isEdit(one)) p.viewer.current?.removeHighlight(one.annotation.id);
      p.putBack([draftOf(one)], true);
      return then;
    },
    /** A file opening: what waits for it, and its held comments the box held as the window reloaded (or the file closed unseen). */
    withHeld(file: string, drafts: FileCommentDraft[]): FileCommentDraft[] {
      const held = fileOnes(file).filter((one) => one.boxed && !landedIn(one, live.current.listed) && !drafts.some((draft) => draft.kind !== 'row' && draftIs(draft, one.row)));
      return [...drafts, ...held.map(draftOf)];
    },
  };
}

/** The pane's boxes that may hold `landed`: its edit box, or the comment popovers that are the pane's. */
function boxesOf(p: Pane, landed: HeldComment): HTMLTextAreaElement[] {
  if (!isEdit(landed)) return [...document.querySelectorAll<HTMLTextAreaElement>('[data-comment-popover] textarea')].filter(p.ownsBox);
  const scope = p.section.current;
  if (!scope) return [];
  const id = CSS.escape(landed.annotation.id);
  const selector = `[data-annotation-id="${id}"] textarea, [data-code-annotation-id="${id}"] textarea`;
  const roots: ParentNode[] = [scope, ...[...scope.querySelectorAll('diffs-container')].flatMap((container) => (container.shadowRoot ? [container.shadowRoot] : []))];
  return roots.flatMap((root) => [...root.querySelectorAll<HTMLTextAreaElement>(selector)]);
}
