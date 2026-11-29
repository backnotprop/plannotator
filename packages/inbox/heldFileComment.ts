/**
 * A comment made in a text, markdown or code file of a linked computer's thread (its file-level comment, one on
 * selected words, a code block or lines, an edit of a listed comment), held for that computer (a `202`). Kept as a
 * picture's or a film's row comment is (heldComments.ts), by what it is on and its words: it is back in its box, with
 * the held status beside it, until it lands, and a reload in this tab puts it back there again. A press of the same
 * words on the same thing is that write again (its annotation id and idempotency key: the outbox answers the entry it
 * has, so the other computer never gets it twice). Other words (or pictures) pressed in the held comment's own box
 * (the box this pane put its words back into: after its `202`, a reload, the file opened again) replace it, while it
 * is held or, once it landed, while it is still listed: the same annotation id under a new key, queued behind it. The
 * other computer's annotation write keeps one comment per id (`store.saveAnnotation`, an upsert, as a card's edit
 * always was), and the outbox delivers in order, so one comment lands, with the last words. A press from any other box
 * (one the person opened, though on the same thing) is a new comment, and both land. A write refused at once goes
 * back in its box, with why beside it. Nothing is sent unpressed.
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
/**
 * A press as it is sent: the comment, and the write's key and what it holds (none: a page's comment, as before).
 * `press`: its place among this pane's presses, so an earlier write's late answer never lists over a later one's.
 */
export type FileSent = { annotation: Annotation; save?: RowSave; press?: number };

const pictures = (annotation: Annotation) => (annotation.images ?? []).map((image) => image.path).join('\u0000');
const isEdit = (one: HeldComment) => one.row.on?.startsWith('edit:') === true;
const draftOf = (one: HeldComment): FileCommentDraft =>
  isEdit(one) ? { kind: 'edit', id: one.annotation.id, text: one.annotation.text ?? '' } : { kind: 'comment', annotation: one.annotation };
// Listed with its words (a later write of the same id, still on its way, is not landed when the earlier one is listed).
const landedIn = (one: HeldComment, listed: readonly Annotation[]) =>
  listed.some((annotation) => annotation.id === one.annotation.id && (annotation.text ?? '').trim() === one.row.text.trim());
const fileOnes = (file: string) => heldComments(file).filter((one) => one.row.on !== undefined);
const pressEnter = (area: HTMLTextAreaElement) =>
  area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true, composed: true }));

/** The pane's file comments on their way to another computer (AttachmentPane.tsx `save`). */
export function useHeldFileComments(pane: Pane) {
  const live = useRef(pane);
  live.current = pane;
  // Each held comment's own box: a comment box this pane opened with a held comment's words (`reopening`: put back
  // after its 202, a reload, the file opened again), while it is on the page. A box the person opens is never one.
  const own = useRef(new Map<HTMLTextAreaElement, { id: string; on: string }>());
  const bound = useRef(new WeakSet<FileCommentDraft>());
  const watching = useRef<MutationObserver | null>(null);
  const bind = () => {
    const p = live.current;
    const held = fileOnes(p.file).filter((one) => !isEdit(one));
    if (held.length === 0) return stopWatch();
    for (const { draft } of p.reopening.current) {
      const one = draft.kind === 'comment' && !bound.current.has(draft) ? held.find((kept) => draftIs(draft, kept.row)) : undefined;
      if (!one || draft.kind !== 'comment') continue;
      const words = (draft.annotation.text ?? '').trim();
      const area = [...document.querySelectorAll<HTMLTextAreaElement>('[data-comment-popover] textarea')].find((box) => !own.current.has(box) && box.value.trim() === words);
      if (!area) continue;
      own.current.set(area, { id: one.annotation.id, on: one.row.on! });
      bound.current.add(draft);
    }
  };
  // The box mounts a render after the pane asks for it: watched only while the file has held comments.
  const watch = () => {
    if (watching.current || typeof MutationObserver === 'undefined') return;
    watching.current = new MutationObserver(bind);
    watching.current.observe(document.body, { childList: true, subtree: true });
  };
  const stopWatch = () => {
    watching.current?.disconnect();
    watching.current = null;
  };
  useEffect(() => stopWatch, []);
  // Presses in order, and the latest whose answer was listed, by annotation id.
  const presses = useRef({ next: 0, listed: new Map<string, number>() });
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
        // Its own box, if it still holds other words, stays its own: their press edits the listed comment (`write`).
        if (!isEdit(landed)) p.viewer.current?.applySharedAnnotations([landed.annotation]);
      }),
    [],
  );
  // Listed (its landing read another way: the file opened again, a reload): it waits no more.
  useEffect(() => {
    for (const one of fileOnes(pane.file)) if (landedIn(one, pane.listed)) settleHeldComment(pane.file, one.key, true);
  }, [pane.file, pane.listed]);
  return {
    /**
     * What a press sends: the same words on the same thing as a held comment are that write again; other words from
     * a held comment's own box a later write of it, under its id (held, or landed and still listed); else a new comment.
     */
    write(annotation: Annotation): FileSent {
      const p = live.current;
      const on = fileCommentOn(p.listed.some((one) => one.id === annotation.id) ? { kind: 'edit', id: annotation.id, text: '' } : { kind: 'comment', annotation });
      const text = annotation.text ?? '';
      const press = presses.current.next++;
      const held = fileOnes(p.file).filter((one) => one.row.on === on);
      const same = held.filter((one) => one.row.text.trim() === text.trim() && (pictures(annotation) === '' || pictures(annotation) === pictures(one.annotation))).pop();
      for (const area of own.current.keys()) if (!area.isConnected) own.current.delete(area);
      // The press came from a held comment's own box: the one on the page that holds exactly the pressed words.
      const box = [...own.current].find(([area, of]) => of.on === on && area.value.trim() === text.trim())?.[1];
      const mine = box && (held.some((one) => one.annotation.id === box.id) || p.listed.some((one) => one.id === box.id)) ? box.id : undefined;
      const id = mine ?? annotation.id;
      const sent = same?.annotation ?? (id === annotation.id ? annotation : { ...annotation, id });
      // The mark the press drew is the held comment's.
      if (sent.id !== annotation.id && !on.startsWith('edit:')) {
        p.viewer.current?.removeHighlight(annotation.id);
        p.viewer.current?.applySharedAnnotations([sent]);
      }
      if (same) return { annotation: same.annotation, save: { key: same.key, file: p.file, row: same.row }, press };
      return { annotation: sent, save: { key: newKey(), file: p.file, row: { text, markup: null, files: [], on } }, press };
    },
    /** Saved at once: a held write of the same comment before it waits no more (the outbox sends in order, so this one is last). */
    saved<T>(sent: FileSent, record: T): T {
      const save = sent.save;
      if (save?.row.on !== undefined) for (const one of fileOnes(save.file)) if (one.annotation.id === sent.annotation.id && one.key !== save.key) settleHeldComment(save.file, one.key, false);
      if (sent.press !== undefined) presses.current.listed.set(sent.annotation.id, Math.max(sent.press, presses.current.listed.get(sent.annotation.id) ?? -1));
      return record;
    },
    /** The save failed (`cause`): held, it is remembered and back in its box; the follow-up for `useHeldWrite.say`. */
    wrote(sent: FileSent, cause: unknown, onListed: (record: InboxAnnotationRecord) => void): HeldThen | undefined {
      // Landed late: listed unless a later press of the same comment was listed already.
      const listed = (record: InboxAnnotationRecord) => {
        const shown = presses.current.listed;
        if (sent.press !== undefined && (shown.get(record.id) ?? -1) > sent.press) return;
        if (sent.press !== undefined) shown.set(record.id, sent.press);
        onListed(record);
      };
      const then = rowWrote(sent.save, sent.annotation, cause, listed);
      const p = live.current;
      // On another file now: it is back in its box when that file opens (`withHeld`).
      const on = sent.save?.row.on;
      if (on === undefined || sent.save!.file !== p.file) return then;
      if (!(cause instanceof InboxHeldError)) {
        // Refused at once (or never sent): the words go back in their box, with why beside it (`useHeldWrite.say`).
        if (on.startsWith('edit:')) return then;
        if (!p.listed.some((one) => one.id === sent.annotation.id)) p.viewer.current?.removeHighlight(sent.annotation.id);
        p.putBack([{ kind: 'comment', annotation: sent.annotation }], true);
        return then;
      }
      const one = heldComments(p.file).find((kept) => kept.key === sent.save!.key);
      if (!one) return then;
      if (!isEdit(one)) p.viewer.current?.removeHighlight(one.annotation.id);
      watch();
      p.putBack([draftOf(one)], true);
      return then;
    },
    /** A file opening: what waits for it, and its held comments the box held as the window reloaded (or the file closed unseen). */
    withHeld(file: string, drafts: FileCommentDraft[]): FileCommentDraft[] {
      const held = fileOnes(file).filter((one) => one.boxed && !landedIn(one, live.current.listed) && !drafts.some((draft) => draft.kind !== 'row' && draftIs(draft, one.row)));
      if (fileOnes(file).length > 0) watch();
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
