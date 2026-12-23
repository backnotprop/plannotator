import { useEffect, type RefObject } from 'react';
import { richCopySourceFromRange, type RichCopySource } from './richClipboard';

/**
 * Copying a selection of rendered Markdown as Markdown. The converter
 * (./selectionMarkdownConvert) is its own chunk, fetched while idle once a
 * document has drawn: a copy event must fill the clipboard synchronously, so
 * a Ctrl+C before it arrives keeps the browser's copy. The toolbar's Copy
 * waits for it.
 */

type Converter = typeof import('./selectionMarkdownConvert');

let converter: Converter | null = null;
let loading: Promise<Converter> | null = null;

export function loadSelectionMarkdown(): Promise<Converter> {
  loading ??= import('./selectionMarkdownConvert').then(
    (m) => (converter = m),
    (error) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}

const sources = new WeakMap<Element, string>();

export function setMarkdownSource(root: Element | null, markdown: string): void {
  if (root) sources.set(root, markdown);
}

export const SKIP = 'button, svg, input, textarea, select, style, script, img, video, iframe, .annotation-exclude, [aria-hidden="true"], [data-print-hide]';

export const toElement = (node: Node): Element | null => (node instanceof Element ? node : node.parentElement);

export function skipped(node: Node, within: Element): boolean {
  const hit = toElement(node)?.closest(SKIP);
  return !!hit && hit !== within && within.contains(hit);
}

export function sourceRoot(node: Node): { el: Element; source: string } | null {
  for (let el = toElement(node); el; el = el.parentElement) {
    const source = sources.get(el);
    if (source !== undefined) return { el, source };
  }
  return null;
}

/** Text and HTML for a copy of `range`, or null while the converter has not loaded. */
export function markdownCopy(range: Range): { text: string; html: string | null } | null {
  return converter ? converter.markdownCopy(range) : null;
}

/** The toolbar Copy's source: the rendered HTML with Markdown as its plain text. */
export function markdownCopySourceFromRange(range: Range, fallbackText: string): RichCopySource | Promise<RichCopySource> {
  if (converter) return converter.markdownCopySourceFromRange(range, fallbackText);
  return loadSelectionMarkdown().then(
    (m) => m.markdownCopySourceFromRange(range, fallbackText),
    () => richCopySourceFromRange(range, fallbackText),
  );
}

/** The range spanning a pending highlight's marks. */
export function rangeOverMarks(marks: readonly Element[] | null | undefined): Range | null {
  const first = marks?.[0];
  const last = marks?.[marks.length - 1];
  if (!first?.isConnected || !last?.isConnected) return null;
  const range = document.createRange();
  range.setStartBefore(first);
  range.setEndAfter(last);
  return range;
}

function isField(node: Node | null): boolean {
  const el = node ? toElement(node) : null;
  return !!el && (!!el.closest('input, textarea, select') || (el as HTMLElement).isContentEditable);
}

function preloadWhenIdle(): () => void {
  const load = () => void loadSelectionMarkdown().catch(() => {});
  if (typeof window.requestIdleCallback === 'function') {
    const handle = window.requestIdleCallback(load, { timeout: 2000 });
    return () => window.cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(load, 0);
  return () => window.clearTimeout(handle);
}

/**
 * Ctrl+C / Cmd+C of the person's own selection inside `containerRef`: Markdown
 * as the plain text, rendered HTML beside it. A selection that reaches outside
 * the container, ends in a field or excluded UI (a host card, a button), or an
 * event another handler took keeps the browser's copy.
 */
export function useSelectionMarkdownCopy(containerRef: RefObject<HTMLElement | null>): void {
  useEffect(() => (converter ? undefined : preloadWhenIdle()), []);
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
      const copy = markdownCopy(range);
      if (!copy) return;
      event.preventDefault();
      event.clipboardData.setData('text/plain', copy.text);
      if (copy.html) event.clipboardData.setData('text/html', copy.html);
    };
    container.addEventListener('copy', onCopy);
    return () => container.removeEventListener('copy', onCopy);
  });
}
