/**
 * Whether keyboard focus (`:focus-visible`) is on the control an element sits in, for the few tooltips that show on
 * it without a badge card: a list row's agent tiles while one carries a status mark (RowAgents.tsx) and the sidebar's
 * face button with one (AgentMark.tsx). One set of document listeners for all of them, there only while one is
 * drawn, so a row without a mark pays nothing. Escape hides it and still reaches the window.
 */
import { useSyncExternalStore, type RefObject } from 'react';

let held: Element | null = null;
const heard = new Set<() => void>();

function focusVisible(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

function hold(next: Element | null): void {
  if (next === held) return;
  held = next;
  for (const tell of heard) tell();
}

const onFocusIn = (event: FocusEvent) => hold(event.target instanceof Element && focusVisible(event.target) ? event.target : null);
const onFocusOut = (event: FocusEvent) => {
  if (event.target === held) hold(null);
};
const onKeyDown = (event: KeyboardEvent) => {
  if (event.key === 'Escape') hold(null);
};

function listen(tell: () => void): () => void {
  if (heard.size === 0) {
    const now = document.activeElement;
    held = now && now !== document.body && focusVisible(now) ? now : null;
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('keydown', onKeyDown, true);
  }
  heard.add(tell);
  return () => {
    heard.delete(tell);
    if (heard.size > 0) return;
    held = null;
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    document.removeEventListener('keydown', onKeyDown, true);
  };
}

/** True while keyboard focus is on the element itself or on the button, link or option it sits in. */
export function useKeyboardOn(of: RefObject<Element | null>): boolean {
  const read = () => {
    const el = of.current;
    return !!el && !!held && (el === held || el.parentElement?.closest('button, a[href], [role="option"]') === held);
  };
  return useSyncExternalStore(listen, read, () => false);
}

/** The control keyboard focus is on, or null: for the one tooltip shown for whichever it is (agents/AgentTip.tsx). */
export function useKeyboardHeld(): Element | null {
  return useSyncExternalStore(listen, () => held, () => null);
}
