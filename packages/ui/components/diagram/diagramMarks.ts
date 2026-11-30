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
