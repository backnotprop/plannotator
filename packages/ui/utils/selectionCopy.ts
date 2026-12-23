import { useEffect, type RefObject } from 'react';
import { richCopySourceFromRange } from './richClipboard';

/** Buttons and other excluded UI a selection may end in. */
const SKIP = 'button, svg, input, textarea, select, style, script, img, video, iframe, .annotation-exclude, [aria-hidden="true"], [data-print-hide]';

const toElement = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);

function skipped(node: Node, within: Element): boolean {
  const hit = toElement(node)?.closest(SKIP);
  return !!hit && hit !== within && within.contains(hit);
}

function isField(node: Node | null): boolean {
  const el = node ? toElement(node) : null;
  return !!el && (!!el.closest('input, textarea, select') || (el as HTMLElement).isContentEditable);
}

/** What a copy of `range` puts on the clipboard: its words as shown and the rendered HTML; null when it is too large for that. */
export function rangeCopy(range: Range): { text: string; html: string } | null {
  const copy = richCopySourceFromRange(range, range.toString());
  return copy && 'html' in copy ? copy : null;
}

/** The same for a pending highlight, from the marks that show it. */
export function marksCopy(marks: readonly Element[] | null | undefined): { text: string; html: string } | null {
  const first = marks?.[0];
  const last = marks?.[marks.length - 1];
  if (!first?.isConnected || !last?.isConnected) return null;
  const range = document.createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  return rangeCopy(range);
}

/**
 * Ctrl+C / Cmd+C of the person's own selection inside `containerRef`, the same
 * as a highlight's copy: the browser's leaves out list markers and carries the
 * page's styles. A selection that reaches outside the container, ends in a
 * field or excluded UI (a host card, a button), or an event another handler
 * took keeps the browser's copy.
 */
export function useSelectionCopy(containerRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const onCopy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData || isField(event.target as Node | null)) return;
      const selection = container.ownerDocument.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return;
      const range = selection.getRangeAt(0);
      if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return;
      if (isField(range.startContainer) || isField(range.endContainer)) return;
      if (skipped(range.startContainer, container) || skipped(range.endContainer, container)) return;
      const copy = rangeCopy(range);
      if (!copy) return;
      event.preventDefault();
      event.clipboardData.setData('text/plain', copy.text);
      event.clipboardData.setData('text/html', copy.html);
    };
    container.addEventListener('copy', onCopy);
    return () => container.removeEventListener('copy', onCopy);
  });
}
