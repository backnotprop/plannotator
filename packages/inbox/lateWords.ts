/**
 * A closed tab's words for the file that is open here, when they come after it opened (tabKept.ts): in their boxes as
 * on opening, with the focus and the scroll left alone. Only into a file the person has nothing written or open in;
 * otherwise they wait, and are there once the file closes. So do an edit of a saved comment, a film's row and a phone's
 * page card, whose boxes cannot open without moving something.
 */
import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { arrivingMark } from '@plannotator/ui/utils/commentDraftStore';
import { unsavedComposer } from './components/unsavedComposers';
import { onLateDrafts, type CommentDraft, type FileCommentDraft, type FillRow } from './fileCommentDrafts';

type Pane = {
  file: string;
  section: RefObject<HTMLElement | null>;
  /** The bytes shown. */
  sha: MutableRefObject<string>;
  savedText: MutableRefObject<(id: string) => string | undefined>;
  /** No comment can be put on the file now. */
  off: boolean;
  /** Whether the pane holds words not on screen, or its rows any. */
  holds: () => boolean;
  claim: (area: HTMLTextAreaElement) => void;
  putBack: (drafts: FileCommentDraft[]) => void;
};

const OPEN_BOX = '[data-comment-popover] textarea, [data-diagram-composer] textarea, .annotation-toolbar';

export function useLateWords(pane: Pane) {
  const live = useRef(pane);
  live.current = pane;
  const late = useRef(new Set<FileCommentDraft>()).current;
  const rows = useRef(new Set<FillRow>()).current;
  useLayoutEffect(() => {
    late.clear();
    return onLateDrafts(pane.file, (drafts) => {
      const p = live.current;
      if (p.off || document.visibilityState === 'hidden' || drafts.some((one) => one.kind === 'edit' || (one.sha && one.sha !== p.sha.current))) return false;
      if (document.querySelector(OPEN_BOX) || unsavedComposer(p.section.current, p.savedText.current) || p.holds()) return false;
      const row = rows.size > 0 ? drafts.find((one) => one.kind === 'row') : undefined;
      if (row && ![...rows].some((fill) => fill(row))) return false;
      const rest = drafts.filter((one) => one !== row).map((one): FileCommentDraft => (one.kind === 'comment' ? { ...one, mark: arrivingMark(one.mark) } : one));
      for (const one of rest) if (one.kind === 'comment') late.add(one);
      p.putBack(rest);
      return true;
    });
  }, [pane.file]);
  return useRef({
    rows,
    /** The person opened a box before `draft`'s: theirs stays. */
    yields: (draft: CommentDraft): boolean => late.has(draft) && document.querySelector(OPEN_BOX) !== null,
    /** A box that opened with late words is the pane's, though it never took the focus. */
    claims: (area: HTMLTextAreaElement): boolean => {
      const own = [...late].find((one) => one.kind === 'comment' && (one.annotation.text ?? '').trim() !== '' && area.value.includes(one.annotation.text!.trim()));
      if (!own) return false;
      late.delete(own);
      live.current.claim(area);
      return true;
    },
  }).current;
}
