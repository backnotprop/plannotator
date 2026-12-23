import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ListRowProps } from './listRowProps';

// ResizeObserver skips descendants of content-visibility:auto boxes the browser
// isn't laying out. The button is inside such a box. Observe only until the
// browser needs it again, and finish the whole batch before the next paint.
const waiting = new Map<Element, () => void>();
let observer: ResizeObserver | undefined;
// Find can reveal a skipped button with its match already selected. The button
// survives a format change but its text nodes do not. Keep a single-text match
// on that exact text, without touching a selection elsewhere in the window.
function keepMatch() {
  const selection = window.getSelection?.();
  const text = selection?.anchorNode;
  if (!selection || selection.isCollapsed || !(text instanceof Text) || selection.focusNode !== text) return;
  const button = text.parentElement?.closest<HTMLElement>('button[data-thread-id]');
  if (!button || !waiting.has(button)) return;
  const { anchorOffset, focusOffset } = selection;
  const field = text.parentElement?.closest('.ib-title, .ib-pv');
  const selector = field?.classList.contains('ib-title') ? '.ib-title' : field ? '.ib-pv' : null;
  return () => {
    if (text.isConnected || !button.isConnected || !selection.isCollapsed) return;
    const scope = selector ? button.querySelector(selector) : button;
    if (!scope) return;
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const next = walker.currentNode;
      if (next.nodeValue !== text.data) continue;
      selection.setBaseAndExtent(next, anchorOffset, next, focusOffset);
      button.scrollIntoView({ block: 'nearest' });
      return;
    }
  };
}

function beforePaint(entries: ResizeObserverEntry[]) {
  const restore = keepMatch();
  flushSync(() => {
    for (const entry of entries) {
      if (entry.contentRect.width) waiting.get(entry.target)?.();
    }
  });
  restore?.();
}

type Format = 'narrow' | 'short' | 'full';
// Read the old buttons together when the column is measured, before React
// swaps any cells. Checking them individually after the swap would force
// another layout and a second commit even for rows already on screen.
export function useSkippedRows(body: React.RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [skipped, setSkipped] = useState<Set<string>>();
  // Some engines accept the checkVisibility options but report every
  // button visible. The browser also signals which wrappers it skips.
  // Listen in capture phase (the event doesn't bubble). Scrolling alone
  // doesn't update React, and removing a row can't retain its element.
  const [hidden] = useState(() => new WeakSet<Element>());
  useLayoutEffect(() => {
    const list = body.current;
    if (!enabled || !list) return;
    const changed = (event: Event) => {
      const row = event.target;
      if (!(row instanceof Element) || !row.matches('.ib-rw')) return;
      if ((event as ContentVisibilityAutoStateChangeEvent).skipped) hidden.add(row);
      else hidden.delete(row);
    };
    list.addEventListener('contentvisibilityautostatechange', changed, true);
    return () => list.removeEventListener('contentvisibilityautostatechange', changed, true);
  }, [body, enabled, hidden]);
  // The width can cross several thresholds in the same update.
  const measured = useRef(false);
  useLayoutEffect(() => { measured.current = false; }, [skipped]);
  const measure = useCallback(() => {
    if (!enabled || measured.current || !body.current || typeof ResizeObserver === 'undefined') return;
    measured.current = true;
    const ids = new Set<string>();
    // An engine that lays out every row skips none: no need to check a thousand buttons.
    const first = body.current.querySelector('.ib-group > .ib-rw');
    if (!('contentVisibility' in document.body.style) || (first && getComputedStyle(first).contentVisibility === 'visible')) return setSkipped(ids);
    for (const button of body.current.querySelectorAll<HTMLButtonElement>('button[data-thread-id]')) {
      if (button !== document.activeElement && (hidden.has(button.parentElement!) || button.checkVisibility?.({ contentVisibilityAuto: true }) === false)) {
        ids.add(button.dataset.threadId!);
      }
    }
    setSkipped(ids);
  }, [body, enabled, hidden]);
  return [skipped, measure] as const;
}

/**
 * Stage only the format. Pass through the latest row, actions and selection
 * immediately so a skipped button remains live and searchable. A quick Back
 * cancels the pending swap. Browsers without skipping draw everything.
 */
export function useDesktopRowLayout(props: ListRowProps & { skipped?: boolean }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wanted: Format = props.shape === 'narrow' ? 'narrow' : props.full ? 'full' : 'short';
  const [drawn, draw] = useState(wanted);
  // A wide list with pins measures every counts column before paint.
  const immediate = !props.skipped || props.pinColumn || props.selected || props.menu || typeof ResizeObserver === 'undefined';
  if (immediate && drawn !== wanted) draw(wanted);
  // A skipped row keeps the star's cell of the format it still draws, so opening a thread changes nothing in it.
  const drawnPinColumn = useRef(props.pinColumn);
  const pinColumn = drawn === wanted || immediate ? props.pinColumn : drawnPinColumn.current;
  useLayoutEffect(() => { drawnPinColumn.current = pinColumn; }, [pinColumn]);
  useLayoutEffect(() => {
    if (drawn === wanted) return;
    const button = buttonRef.current;
    if (!button) return;
    observer ??= new ResizeObserver(beforePaint);
    waiting.set(button, () => draw(wanted));
    observer.observe(button);
    return () => {
      observer?.unobserve(button);
      waiting.delete(button);
      if (!waiting.size) {
        observer?.disconnect();
        observer = undefined;
      }
    };
  }, [drawn, wanted]);
  return { buttonRef, drawn, pinColumn };
}
