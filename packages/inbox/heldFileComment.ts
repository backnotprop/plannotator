/**
 * A comment made in a text, markdown or code file of a linked computer's thread (its file-level comment, one on
 * selected words, a code block or lines, an edit of a listed comment), held for that computer (a `202`). Kept as a
 * picture's or a film's row comment is (heldComments.ts), by what it is on and its words: it is back in its box, with
 * the held status beside it, until it lands, and a reload in this tab puts it back there again. A press of the same
 * words on the same thing is that write again (its annotation id and idempotency key: the outbox answers the entry it
 * has, so the other computer never gets it twice). Other words (or pictures) pressed in the held comment's own box
 * (the box this pane put its words back into: after its `202`, a reload, the file opened again; and, after it closed
 * unpressed, a box that opens holding the words it kept as its draft, until those are emptied) replace it, while it
 * is held or, once it landed, while it is still listed: the same annotation id under a new key, queued behind it. The
 * other computer's annotation write keeps one comment per id (`store.saveAnnotation`, an upsert, as a card's edit
 * always was), and the outbox delivers in order, so one comment lands, with the last words. A press from any other box
 * (one the person opened, though on the same thing) is a new comment, and both land. A write refused at once goes
 * back in its box, with why beside it. Nothing is sent unpressed.
 */
import { useEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import type { Annotation } from '@plannotator/ui/types';
import type { ViewerHandle } from '@plannotator/ui/components/Viewer';
import { withoutSpending } from '@plannotator/ui/utils/commentDraftStore';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { InboxHeldError } from './api';
import type { HeldThen } from './components/heldWrite';
import type { Reopening } from './components/reopenWatch';
import type { CommentDraft, FileCommentDraft } from './fileCommentDrafts';
import { draftIs, fileCommentOn, heldComments, onHeldCommentLanded, settleHeldComment, type HeldComment } from './heldComments';
import { newKey, rowWrote, type RowSave } from './heldRowComment';
import { heldMark } from './spentDrafts';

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
  /** Take a comment popover's box as this pane's (as its focus or a press in it does: `claimBox`). */
  claim: (area: HTMLTextAreaElement) => void;
  /** Put kept comments and edits back in their boxes (`true`: the file is on screen). */
  putBack: (drafts: FileCommentDraft[], onScreen: boolean) => void;
  /** What the pane holds back from its boxes (`putBack`): not on screen yet, or put back and not seen yet. */
  waiting: MutableRefObject<FileCommentDraft[]>;
  reopenNext: MutableRefObject<CommentDraft | null>;
  reopening: Reopening;
};
/**
 * A press as it is sent: the comment, and the write's key and what it holds (none: a page's comment, as before).
 * `press`: its place among this pane's presses, so an earlier write's late answer never lists over a later one's.
 */
export type FileSent = { annotation: Annotation; save?: RowSave; press?: number };

const pictures = (annotation: Annotation) => (annotation.images ?? []).map((image) => image.path).join('\u0000');
const isEdit = (one: HeldComment) => one.row.on?.startsWith('edit:') === true;
const draftOf = (one: HeldComment): FileCommentDraft =>
  isEdit(one) ? { kind: 'edit', id: one.annotation.id, text: one.annotation.text ?? '' } : { kind: 'comment', annotation: one.annotation, mark: heldMark(one.key) };
// Listed with its words (a later write of the same id, still on its way, is not landed when the earlier one is listed).
const landedIn = (one: HeldComment, listed: readonly Annotation[]) =>
  listed.some((annotation) => annotation.id === one.annotation.id && (annotation.text ?? '').trim() === one.row.text.trim());
const fileOnes = (file: string) => heldComments(file).filter((one) => one.row.on !== undefined);
const pressEnter = (area: HTMLTextAreaElement) =>
  area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true, composed: true }));
/**
 * Own boxes closed unpressed (Escape, a click outside, the file closed), by file, one per thing: the words each held,
 * which the comment box keeps as its draft. A box of that file that opens holding exactly them is still that comment's own.
 */
const leftBoxes = new Map<string, { id: string; on: string; words: string }[]>();
/** For tests: a reload (this window's memory starts clean). */
export function forgetLeftBoxes(): void {
  leftBoxes.clear();
}
/**
 * The comment box an event in the pane's tree is in (AttachmentPane.tsx `claimBox`): a box focused or typed in, or
 * any press inside a comment popover (a touch screen opens one without focus, and its Save is tapped straight away).
 */
export function claimedBox(target: EventTarget | null): HTMLTextAreaElement | null {
  if (target instanceof HTMLTextAreaElement) return target.closest('[data-comment-popover], [data-diagram-composer]') ? target : null;
  return (target instanceof Element ? target.closest('[data-comment-popover]')?.querySelector('textarea') : null) ?? null;
}

/** The pane's file comments on their way to another computer (AttachmentPane.tsx `save`). */
export function useHeldFileComments(pane: Pane) {
  const live = useRef(pane);
  live.current = pane;
  // Each held comment's own box, while it is on the page: a box of this pane's that opens with a held comment's words
  // because the pane put them back (`reopening`: after its 202, a reload, the file opened again), or with the words an
  // own box kept as it closed unpressed (`leftBoxes`). Any other box the person opens is never one.
  const own = useRef(new Map<HTMLTextAreaElement, { id: string; on: string; file: string }>());
  const bound = useRef(new WeakSet<FileCommentDraft>());
  /**
   * Own boxes gone from the page unpressed (all of them: the pane goes) leave their words in `leftBoxes`; empty ones
   * nothing. Swept before `leftBoxes` is read (a focus, a press; the landing never reads it), so when is not seen.
   */
  const closed = (all = false) => {
    for (const [area, of] of own.current) {
      if (area.isConnected && !all) continue;
      own.current.delete(area);
      const words = area.value.trim();
      const rest = (leftBoxes.get(of.file) ?? []).filter((one) => one.on !== of.on);
      leftBoxes.set(of.file, words === '' ? rest : [...rest, { id: of.id, on: of.on, words }]);
    }
  };
  // Bound as it takes focus (it focuses itself as it opens; no typing without it), once the pane has claimed it, or
  // as it is pressed (`on`: what the press is on) when it never took focus.
  const take = (area: HTMLTextAreaElement, on?: string) => {
    const p = live.current;
    if (own.current.has(area) || !area.matches('[data-comment-popover] textarea') || !p.ownsBox(area)) return;
    closed();
    const words = area.value.trim();
    const held = fileOnes(p.file).filter((one) => !isEdit(one));
    if (words === '' || (held.length === 0 && !leftBoxes.has(p.file))) return;
    let of: { id: string; on: string } | undefined;
    for (const { draft } of p.reopening.current) {
      const one = draft.kind === 'comment' && !bound.current.has(draft) && (draft.annotation.text ?? '').trim() === words ? held.find((kept) => draftIs(draft, kept.row) && (on === undefined || kept.row.on === on)) : undefined;
      if (!one) continue;
      bound.current.add(draft);
      of = { id: one.annotation.id, on: one.row.on! };
      break;
    }
    of ??= leftBoxes.get(p.file)?.find((one) => one.words === words && (on === undefined || one.on === on) && (held.some((kept) => kept.annotation.id === one.id) || p.listed.some((listed) => listed.id === one.id)));
    if (!of) return;
    const { id, on: thing } = of;
    leftBoxes.set(p.file, (leftBoxes.get(p.file) ?? []).filter((one) => one.on !== thing));
    own.current.set(area, { id, on: thing, file: p.file });
  };
  /**
   * A box open with the words of a held comment the pane is putting back is the pane's and that comment's own from
   * the moment it shows, focused or not (a touch screen opens it without focus): taken as the reopen watch looks
   * each frame, and again before a press or a landing (`landed`: no longer held) is matched.
   */
  const opened = (landed?: HeldComment) => {
    const p = live.current;
    const held = [...fileOnes(p.file), ...(landed ? [landed] : [])].filter((one) => !isEdit(one));
    const words = p.reopening.current.flatMap(({ draft }) =>
      draft.kind === 'comment' && !bound.current.has(draft) && held.some((kept) => draftIs(draft, kept.row)) ? [(draft.annotation.text ?? '').trim()] : [],
    );
    if (words.length === 0) return;
    for (const area of document.querySelectorAll<HTMLTextAreaElement>('[data-comment-popover] textarea')) {
      if (p.ownsBox(area) || area.value.trim() === '' || !words.includes(area.value.trim())) continue;
      p.claim(area);
      take(area);
    }
  };
  useEffect(() => {
    const onFocus = (event: FocusEvent) => {
      if (event.target instanceof HTMLTextAreaElement) take(event.target);
    };
    document.addEventListener('focusin', onFocus);
    const reopening = live.current.reopening;
    reopening.look = opened;
    return () => {
      document.removeEventListener('focusin', onFocus);
      if (reopening.look === opened) reopening.look = undefined;
      closed(true);
    };
  }, []);
  // Presses in order, and the latest whose answer was listed, by annotation id.
  const presses = useRef({ next: 0, listed: new Map<string, number>() });
  // Landed: a box still holding exactly it closes (its words are the listed comment now), and its mark is drawn.
  useEffect(
    () =>
      onHeldCommentLanded((file, landed) => {
        const p = live.current;
        if (file !== p.file || landed.row.on === undefined) return;
        opened(landed);
        // Held back from a box (a second held comment as the file opened): it is listed now, so it never opens again.
        const spent = (draft: FileCommentDraft) => draft.kind !== 'row' && draftIs(draft, landed.row);
        p.waiting.current = p.waiting.current.filter((draft) => !spent(draft));
        if (p.reopenNext.current && spent(p.reopenNext.current)) p.reopenNext.current = null;
        p.reopening.current = p.reopening.current.filter((entry) => !spent(entry.draft));
        const caught: FileCommentDraft[] = [];
        p.capturing.current = caught;
        try {
          for (const area of boxesOf(p, landed)) {
            if (area.value.trim() !== landed.row.text.trim()) continue;
            own.current.delete(area);
            withoutSpending(() => pressEnter(area));
          }
        } finally {
          p.capturing.current = null;
        }
        // The mark each closed box's "save" drew goes; a box on something else with the same words opens again.
        for (const draft of caught) if (draft.kind === 'comment') p.viewer.current?.removeHighlight(draft.annotation.id);
        const other = caught.filter((draft) => draft.kind !== 'row' && !draftIs(draft, landed.row));
        if (other.length > 0) p.putBack(other, true);
        // Its own box, if it still holds other words, stays its own: their press edits the listed comment (`write`). So
        // does one closed unpressed (`leftBoxes`), whatever its words: a box opening with them edits it while it is listed.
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
      closed();
      opened();
      // A box of the pane's on this thing that never took focus (a touch screen opens one without it) is matched now.
      for (const area of document.querySelectorAll<HTMLTextAreaElement>('[data-comment-popover] textarea')) if (area.value.trim() === text.trim()) take(area, on);
      // The press came from a held comment's own box: the pane's one on the page that holds exactly the pressed words.
      const pressed = [...own.current].find(([one, of]) => of.on === on && one.value.trim() === text.trim() && p.ownsBox(one));
      const box = pressed?.[1];
      // Pressed: it is spent (its words, once held, come back in a new own box).
      if (pressed) own.current.delete(pressed[0]);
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
    wrote(sent: FileSent, cause: unknown, onListed: (record: InboxAnnotationRecord) => void, refused?: (answer: unknown) => void): HeldThen | undefined {
      // Landed late: listed unless a later press of the same comment was listed already.
      const listed = (record: InboxAnnotationRecord) => {
        const shown = presses.current.listed;
        if (sent.press !== undefined && (shown.get(record.id) ?? -1) > sent.press) return;
        if (sent.press !== undefined) shown.set(record.id, sent.press);
        onListed(record);
      };
      const then = rowWrote(sent.save, sent.annotation, cause, listed, refused);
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
