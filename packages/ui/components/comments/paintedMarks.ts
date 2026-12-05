/**
 * Finds the marks the package's highlighter painted for one comment
 * (`hooks/useAnnotationHighlighter`): `data-highlight-id` or `data-bind-id`
 * on the mark, or, where two comments share a stretch of text, the id inside
 * `data-highlight-id-extra` (a `;` separated list). In document order.
 *
 * It is the default `marksOf` of `CommentsBeside`; a host whose marks are
 * painted another way passes its own finder.
 */
export function paintedMarksInContainer(container: HTMLElement, id: string): HTMLElement[] {
  const escaped = escapeAttributeValue(id);
  const direct = [
    ...container.querySelectorAll<HTMLElement>(`[data-highlight-id="${escaped}"], [data-bind-id="${escaped}"]`),
  ];
  if (direct.length > 0) return direct;
  return [...container.querySelectorAll<HTMLElement>('[data-highlight-id-extra]')].filter((wrap) => {
    const extra = wrap.getAttribute('data-highlight-id-extra');
    return extra !== null && extra.split(';').includes(id);
  });
}

/** An id made safe inside a quoted attribute selector. */
export function escapeAttributeValue(value: string): string {
  if (globalThis.CSS !== undefined && typeof globalThis.CSS.escape === 'function') {
    return globalThis.CSS.escape(value);
  }
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
