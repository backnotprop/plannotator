/**
 * The marks a restore paints by hand (`<mark data-bind-id>`) over a quote the
 * text search found, for both annotation highlighter hooks and for painting
 * them back after a syntax-highlight swap (`hooks/useCodeMarksAcrossSwaps`).
 */

// web-highlighter 0.8.x accepts only class, ID, and tag exclusions.
export const ANNOTATION_EXCLUDED_SELECTOR = '.annotation-exclude';

export const isAnnotationExcludedTextNode = (node: Node): boolean =>
  Boolean(node.parentElement?.closest(ANNOTATION_EXCLUDED_SELECTOR));

export interface TextRun {
  node: Text;
  start: number;
  end: number;
}

/**
 * The text of `range`, node by node. Excluded chrome is rejected by the search
 * that produces a quote's range, so a run of it inside the range is not part
 * of the quote; wrapping it anyway would paint a list marker the reviewer
 * never selected (and, on the next reload, make the painted text disagree
 * with the quote).
 */
export function textRunsIn(range: Range): TextRun[] {
  const runs: TextRun[] = [];
  const scope = range.commonAncestorContainer;
  const walker = document.createTreeWalker(
    scope.nodeType === Node.TEXT_NODE ? scope.parentNode! : scope,
    NodeFilter.SHOW_TEXT,
    { acceptNode: (node) => (isAnnotationExcludedTextNode(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) },
  );
  let inRange = false;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node === range.startContainer) inRange = true;
    if (inRange) {
      const start = node === range.startContainer ? range.startOffset : 0;
      const end = node === range.endContainer ? range.endOffset : node.length;
      if (end > start) runs.push({ node, start, end });
    }
    if (node === range.endContainer) break;
  }
  return runs;
}

/** `root`'s text from `start` to `end`, offsets into its whole text. */
export function textRunsAt(root: Node, start: number, end: number): TextRun[] {
  const runs: TextRun[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let at = 0;
  for (let node = walker.nextNode() as Text | null; node && at < end; node = walker.nextNode() as Text | null) {
    const from = Math.max(0, start - at);
    const to = Math.min(node.length, end - at);
    if (to > from && !isAnnotationExcludedTextNode(node)) runs.push({ node, start: from, end: to });
    at += node.length;
  }
  return runs;
}

/** Wrap each run in a mark of annotation `id`. Returns the marks, in document order. */
export function wrapTextRuns(
  runs: readonly TextRun[],
  id: string,
  className: string,
  onSelect: (id: string) => void,
): HTMLElement[] {
  const marks: HTMLElement[] = [];
  // Last first: wrapping splits a text node, which would move the offsets after it.
  for (const { node, start, end } of [...runs].reverse()) {
    try {
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      const mark = document.createElement('mark');
      mark.className = className;
      mark.dataset.bindId = id;
      range.surroundContents(mark);
      mark.addEventListener('click', () => onSelect(id));
      marks.unshift(mark);
    } catch (error) {
      console.warn(`Failed to wrap text node for annotation ${id}:`, error);
    }
  }
  return marks;
}

/** Take `mark` away and leave what it wraps. */
export function unwrapMark(mark: Element): void {
  while (mark.firstChild) mark.parentNode?.insertBefore(mark.firstChild, mark);
  mark.remove();
}
