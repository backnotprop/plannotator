/**
 * Owns every highlight inside a `<code>` element, whoever painted it, for both
 * annotation highlighter hooks (`useAnnotationHighlighter` and its touch-offer
 * copy), and puts it back after a syntax highlight swap replaced the code's
 * contents. See `utils/pendingCodeMark`.
 *
 * Three painters, one memory:
 *   - the highlighter (`painted`, from its CREATE event; forgotten on REMOVE);
 *   - a restore's text search (`foundByText`), which knows the words, not which
 *     copy of them: where the block has several, the saved positions are tried
 *     again after each swap, since they can name a token that is not there yet;
 *   - a comment on the whole block (`utils/codeBlockMark`), read from the
 *     annotations: the last one whose quote is the block's text.
 *
 * Painted back is what `isOpen` (the selection waiting in the comment box, a
 * draft mark) or the annotations still name. `onRepainted` hands the host the
 * new first mark, to re-anchor what it placed on the old one (the comment box,
 * the toolbar). While one of those is open on a fence (`openOn`, the mark it
 * stands on), waiting colours stay away: they would split the mark, and what
 * stands on it would move. They land as it closes, which can be before a host
 * that saves first names the annotation: a mark that had something open on it
 * is kept until it is removed.
 */
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type Highlighter from '@plannotator/web-highlighter';
import { AnnotationType, type Annotation } from '../types';
import { metaWithBelowTitle } from '../utils/belowTitleSlot';
import { paintCodeBlockMark } from '../utils/codeBlockMark';
import { CODE_BLOCK_CLASS, holdHighlight, onCodeHighlightSwap } from '../utils/codeHighlight';
import { measureCodeMarks, repaintCodeMark, repaintHandMark, type CodeMark } from '../utils/pendingCodeMark';
import { unwrapMark } from '../utils/quoteMarks';

export interface CodeMarksAcrossSwaps {
  /** The highlighter painted `id`. */
  painted: (id: string, doms: readonly HTMLElement[]) => void;
  /** A restore painted `annotation` where the text search found its quote. */
  foundByText: (annotation: Annotation, marks: readonly HTMLElement[]) => void;
  /** The highlighter took these away (one it paints again is remembered again). */
  forget: (ids: readonly string[]) => void;
  /** The host removes this annotation: it can still be listed for a moment. */
  removed: (id: string) => void;
  forgetAll: () => void;
}

const compact = (text: string): string => text.replace(/\s+/g, '');
const blockIdOf = (el: Element): string | undefined => el.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;

export function useCodeMarksAcrossSwaps(
  containerRef: RefObject<HTMLElement | null>,
  highlighterRef: RefObject<Highlighter | null>,
  annotations: readonly Annotation[],
  isOpen: (id: string) => boolean,
  onSelect: (id: string) => void,
  onRepainted: (id: string, first: HTMLElement) => void,
  openOn: HTMLElement | null,
): CodeMarksAcrossSwaps {
  // Per highlight id, its part in each `<code>` it covers.
  const marksRef = useRef(new Map<string, CodeMark[]>());
  const openedRef = useRef(new Set<string>());
  /** Found by text in a block that has the words more than once. */
  const unsureRef = useRef(new Set<string>());
  const removedRef = useRef(new Set<string>());
  const hostRef = useRef({ annotations, isOpen, onSelect, onRepainted });
  hostRef.current = { annotations, isOpen, onSelect, onRepainted };
  // Removed for good once the host's list agrees; kept longer, it would block the same comment coming back.
  for (const id of removedRef.current) {
    if (!annotations.some((a) => a.id === id)) removedRef.current.delete(id);
  }

  useEffect(() => {
    const select = (id: string) => hostRef.current.onSelect(id);

    /** Move an unsure mark to its saved positions, once they lead to the words in its block. */
    const settle = (highlighter: Highlighter, root: HTMLElement, id: string) => {
      const annotation = hostRef.current.annotations.find((a) => a.id === id);
      const kept = marksRef.current.get(id);
      if (!annotation?.startMeta || !annotation.endMeta || !kept) {
        unsureRef.current.delete(id);
        return;
      }
      const guess = [...root.querySelectorAll<HTMLElement>('mark[data-bind-id]')].filter((mark) => mark.dataset.bindId === id);
      const codeEl = guess[0]?.closest('code');
      guess.forEach(unwrapMark);
      let doms: HTMLElement[] = [];
      try {
        highlighter.fromStore(
          metaWithBelowTitle(root, annotation.startMeta),
          metaWithBelowTitle(root, annotation.endMeta),
          annotation.originalText,
          id,
        );
        doms = highlighter.getDoms(id) ?? [];
      } catch {}
      if (
        doms.length > 0
        && compact(doms.map((dom) => dom.textContent ?? '').join('')) === compact(annotation.originalText)
        && doms.every((dom) => blockIdOf(dom) === kept[0]!.blockId)
      ) {
        for (const dom of doms) dom.className = kept[0]!.first.className;
        unsureRef.current.delete(id);
        return;
      }
      if (doms.length > 0) highlighter.remove(id);
      // The removal forgot it.
      marksRef.current.set(id, kept);
      unsureRef.current.add(id);
      if (codeEl) for (const mark of kept) repaintHandMark(codeEl, mark, select);
    };

    const paintWholeBlock = (root: HTMLElement, codeEl: HTMLElement) => {
      const text = codeEl.textContent;
      if (!text) return;
      const blockId = blockIdOf(codeEl) ?? '';
      // A share link's comment comes with no block.
      const owner = hostRef.current.annotations.filter((a) =>
        a.type !== AnnotationType.GLOBAL_COMMENT
        && !a.diffContext
        && a.originalText === text
        && (a.blockId === blockId || !a.blockId)
        && !removedRef.current.has(a.id)
        && !root.querySelector(`[data-bind-id="${a.id}"], [data-highlight-id="${a.id}"]`)
      ).at(-1);
      if (owner) paintCodeBlockMark(codeEl, owner.id, owner.type);
    };

    return onCodeHighlightSwap((codeEl) => {
      const root = containerRef.current;
      if (!root || !root.contains(codeEl)) return;
      const highlighter = highlighterRef.current;
      const listed = hostRef.current.annotations;
      const wanted = (id: string) => openedRef.current.has(id) || hostRef.current.isOpen(id) || listed.some((a) => a.id === id);
      const repaint = (byHand: boolean, paint: (mark: CodeMark) => HTMLElement[] | null) => {
        // A repaint's CREATE measures its id again: walk a copy.
        for (const mark of [...marksRef.current.values()].flat()) {
          if (mark.byHand !== byHand || !wanted(mark.id)) continue;
          const doms = paint(mark);
          if (doms) hostRef.current.onRepainted(mark.id, doms[0]!);
        }
      };
      if (highlighter) {
        for (const id of [...unsureRef.current]) settle(highlighter, root, id);
        repaint(false, (mark) => repaintCodeMark(highlighter, root, codeEl, mark));
      }
      // Before the marks by hand: it takes away the ones it finds.
      if (listed.length > 0) paintWholeBlock(root, codeEl);
      repaint(true, (mark) => repaintHandMark(codeEl, mark, select));
    });
  }, [containerRef, highlighterRef]);

  const openFence = openOn?.closest(`.${CODE_BLOCK_CLASS}`) ?? null;
  const openId = openOn?.dataset.highlightId;
  useEffect(() => {
    if (openId) openedRef.current.add(openId);
  }, [openId]);
  useEffect(() => (openFence ? holdHighlight(openFence) : undefined), [openFence]);

  return useMemo(() => {
    const remember = (id: string, marks: CodeMark[]) => {
      removedRef.current.delete(id);
      if (marks.length > 0) marksRef.current.set(id, marks);
      else marksRef.current.delete(id);
    };
    const forget = (ids: readonly string[]) => {
      for (const id of ids) {
        marksRef.current.delete(id);
        openedRef.current.delete(id);
        unsureRef.current.delete(id);
      }
    };
    return {
      painted: (id, doms) => remember(id, measureCodeMarks(id, doms)),
      foundByText: (annotation, doms) => {
        const { id } = annotation;
        const marks = measureCodeMarks(id, doms);
        const codeText = doms[0]?.closest('code')?.textContent ?? '';
        // One on the whole block is read from the annotations.
        remember(id, annotation.originalText === codeText ? [] : marks);
        const [only] = marks;
        if (
          annotation.startMeta && annotation.endMeta
          && only && marks.length === 1 && doms.every((dom) => dom.closest('code'))
          && codeText.indexOf(only.text) !== codeText.lastIndexOf(only.text)
        ) unsureRef.current.add(id);
      },
      forget,
      removed: (id) => {
        forget([id]);
        removedRef.current.add(id);
      },
      forgetAll: () => {
        marksRef.current.clear();
        openedRef.current.clear();
        unsureRef.current.clear();
      },
    };
  }, []);
}
