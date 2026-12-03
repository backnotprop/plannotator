import { escapeAttributeValue } from '../comments/paintedMarks';

/**
 * Finds the rings `DiagramOverlay` draws for one comment on a Mermaid or
 * Graphviz diagram: the ring on its part, then the dashed rings on any further
 * parts, in document order. Empty while the diagram is not drawn, or when the
 * comment's part is gone.
 *
 * A host that lays cards beside the text passes it to `CommentsBeside` as
 * `marksOf`, after the text finder, so a card sits level with its diagram part:
 * `(c, id) => { const marks = paintedMarksInContainer(c, id); return marks.length ? marks : diagramMarksInContainer(c, id); }`.
 */
export function diagramMarksInContainer(container: HTMLElement, id: string): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(`[data-diagram-mark="${escapeAttributeValue(id)}"] > div`)];
}

/**
 * Finds the pin a native diagram (`plannotator-diagram` fence, `NativeDiagramReview`) draws for one comment: the
 * first in `container`, in document order. Null while the drawing is not drawn, when the comment's part is gone,
 * or when the part has no pin in the frame. Pass the page for the inline drawing, and the pop-out
 * (`[data-diagram-popout]`) for the drawing opened large. Pins move without the page scrolling: re-measure on the
 * `Viewer`'s `onNativeDiagramPinsMove`.
 *
 * For `CommentsBeside`'s `marksOf`: `(c, id) => { const pin = nativeDiagramPinInContainer(c, id); return pin ? [pin] : []; }`.
 */
export function nativeDiagramPinInContainer(container: ParentNode, commentId: string): HTMLElement | null {
  // Compared, not put into a selector: any id works, whatever characters it holds.
  for (const pin of container.querySelectorAll<HTMLElement>('[data-native-comment]')) {
    if (pin.getAttribute('data-native-comment') === commentId) return pin;
  }
  return null;
}
