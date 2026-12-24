import { useEffect } from 'react';
import { inOverlay, isComposingKey, isEditableTarget, keyTarget, modalOpen } from './guards';

const THREAD = 'section.ib-pane[data-thread-id]';
/** A file beside the thread: the key is the browser's while it is the one used last. Opening one moves the focus into it. */
const FILE = '[data-attachment-pane]';
const PANES = `.ib-listcol, ${THREAD}, ${FILE}`;
/** The keys that use the pane they are pressed in; a letter on a focused row acts on the open thread. */
const MOVES = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Tab']);

let used: Element | null = null;
let watchers = 0;

function note(event: Event) {
  const target = keyTarget(event);
  if (event.type === 'focusin' && !target?.closest(FILE)) return;
  if (event instanceof KeyboardEvent && (event.metaKey || event.ctrlKey || !(MOVES.has(event.key) || isEditableTarget(target)))) return;
  used = target?.closest(PANES) ?? used;
}

/** On screen, with nothing over its middle. */
function onTop(pane: Element): boolean {
  const box = pane.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return !!hit && pane.contains(hit);
}

/** Keeps which pane was used last, while a pane that answers ⌘F is mounted. */
export function useFindKeyPanes() {
  useEffect(() => {
    const events = ['pointerdown', 'wheel', 'keydown', 'focusin'] as const;
    if (watchers++ === 0) for (const name of events) window.addEventListener(name, note, { capture: true, passive: true });
    return () => {
      if (--watchers === 0) for (const name of events) window.removeEventListener(name, note, true);
    };
  }, []);
}

/** A thread just opened is what the person is on, though the press was on its row. */
export function noteUsed(pane: Element | null | undefined) {
  used = pane ?? used;
}

/**
 * ⌘F / Ctrl+F is the pane's that was used last, else the thread's on screen. The browser keeps it in the find fields
 * themselves (the second press), in a file used last, in any other field outside a thread, and under a dialog or a layer over the pane.
 */
export function findKeyIs(event: KeyboardEvent, pane: Element | null | undefined): boolean {
  if (!pane || event.defaultPrevented || isComposingKey(event) || modalOpen()) return false;
  const target = keyTarget(event);
  if (target && (inOverlay(target) || target.closest('[data-thread-find]') || (isEditableTarget(target) && !target.closest(THREAD)))) return false;
  const shown = [...document.querySelectorAll(PANES)].filter(onTop);
  return pane === (shown.find((one) => one === used) ?? shown.find((one) => one.matches(THREAD)) ?? shown[0]);
}
