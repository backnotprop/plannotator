/**
 * The thread the coordinator just pointed at (docs/agent-guides/inbox-coordinator.md): its row in the list and its lines
 * in the chat fill briefly and fade (the list's own `ib-rws-flash` fill; reduced motion: a plain brief background step).
 * Nothing here follows the pointer or the focus: a row's hover is CSS alone (the person, 2026-12-15).
 */
import { useSyncExternalStore } from 'react';

interface FocusState {
  /** The pointed thread and its run (`a`/`b` alternate, so a second point while one still fades starts it again). */
  pointed: { thread: string; run: 'a' | 'b' } | null;
}

let state: FocusState = { pointed: null };
const listeners = new Set<() => void>();
const set = (next: FocusState) => {
  state = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** How long a point stays shown, and how fresh a point must be to show at all. */
export const POINT_SHOWN_MS = 1600;
export const POINT_FRESH_MS = 10_000;

export const coordinatorFocus = {
  point(thread: string) {
    set({ pointed: { thread, run: state.pointed?.run === 'a' ? 'b' : 'a' } });
  },
  unpoint(thread: string) {
    if (state.pointed?.thread === thread) set({ pointed: null });
  },
};

/** The attribute a thread's row or line carries while the coordinator points at it. */
export function useCoordinatorMarks(thread: string): { 'data-co-point'?: 'a' | 'b' } {
  const pointed = useSyncExternalStore(subscribe, () => (state.pointed?.thread === thread ? state.pointed.run : null), () => null);
  return pointed ? { 'data-co-point': pointed } : {};
}
