/**
 * Keeps the highlights inside `<code>` elements through syntax highlight
 * swaps, for both annotation highlighter hooks (`useAnnotationHighlighter`
 * and its touch-offer copy). See `utils/pendingCodeMark`.
 *
 * The hook remembers every highlight painted inside code (`remember`, from
 * the highlighter's CREATE event, while its marks are on the page), forgets
 * it on REMOVE, and after each swap paints back the ones `keeps` still wants:
 * the selection waiting in the comment box, a draft mark, a saved annotation.
 * `onRepainted` hands the host the new first mark, to re-anchor what it
 * placed on the old one (the comment box, the toolbar). While one of those is
 * open on a fence (`openOn`, the mark it stands on), waiting colours stay away:
 * they would split the mark, and what stands on it would move. They land as it
 * closes, which can be before a host that saves first names the annotation: a
 * mark that had something open on it is kept until it is removed.
 */
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type Highlighter from '@plannotator/web-highlighter';
import { CODE_BLOCK_CLASS, holdHighlight, onCodeHighlightSwap } from '../utils/codeHighlight';
import { measureCodeMarks, repaintCodeMark, type CodeMark } from '../utils/pendingCodeMark';

export interface CodeMarksAcrossSwaps {
  remember: (highlighter: Highlighter, ids: readonly (string | undefined)[]) => void;
  forget: (ids: readonly string[]) => void;
}

export function useCodeMarksAcrossSwaps(
  containerRef: RefObject<HTMLElement | null>,
  highlighterRef: RefObject<Highlighter | null>,
  keeps: (id: string) => boolean,
  onRepainted: (id: string, first: HTMLElement) => void,
  openOn: HTMLElement | null,
): CodeMarksAcrossSwaps {
  // Per highlight id, its part in each `<code>` it covers.
  const marksRef = useRef(new Map<string, CodeMark[]>());
  const keepsRef = useRef(keeps);
  keepsRef.current = keeps;
  const onRepaintedRef = useRef(onRepainted);
  onRepaintedRef.current = onRepainted;
  const openedRef = useRef(new Set<string>());

  useEffect(() => onCodeHighlightSwap((codeEl) => {
    const highlighter = highlighterRef.current;
    const root = containerRef.current;
    if (!highlighter || !root || marksRef.current.size === 0 || !root.contains(codeEl)) return;
    // A repaint's CREATE re-measures its id (`remember`): walk a copy.
    for (const mark of [...marksRef.current.values()].flat()) {
      if (!keepsRef.current(mark.id) && !openedRef.current.has(mark.id)) continue;
      const doms = repaintCodeMark(highlighter, root, codeEl, mark);
      if (doms) onRepaintedRef.current(mark.id, doms[0]!);
    }
  }), [containerRef, highlighterRef]);

  const openFence = openOn?.closest(`.${CODE_BLOCK_CLASS}`) ?? null;
  const openId = openOn?.dataset.highlightId;
  useEffect(() => {
    if (openId) openedRef.current.add(openId);
  }, [openId]);
  useEffect(() => (openFence ? holdHighlight(openFence) : undefined), [openFence]);

  const remember = useCallback((highlighter: Highlighter, ids: readonly (string | undefined)[]) => {
    for (const id of ids) {
      if (!id) continue;
      const marks = measureCodeMarks(highlighter, id);
      if (marks.length > 0) marksRef.current.set(id, marks);
      else marksRef.current.delete(id);
    }
  }, []);
  const forget = useCallback((ids: readonly string[]) => {
    for (const id of ids) {
      marksRef.current.delete(id);
      openedRef.current.delete(id);
    }
  }, []);
  return { remember, forget };
}
