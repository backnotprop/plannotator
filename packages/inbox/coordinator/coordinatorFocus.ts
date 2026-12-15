/**
 * What links the coordinator screen's two sides (docs/agent-guides/inbox-coordinator.md): the thread under the pointer
 * or keyboard focus on either side (its row in the list, its line in the chat and in the summary all step their
 * background), and the thread the coordinator just pointed at (a brief fill that fades, the list's own
 * `ib-rws-flash` fill; reduced motion: a plain brief background step). One small store, no imports.
 */
import { useSyncExternalStore } from 'react';

interface FocusState {
  hovered: string | null;
  /** The pointed thread and its run (`a`/`b` alternate, so a second point while one still fades starts it again). */
  pointed: { thread: string; run: 'a' | 'b' } | null;
}

let state: FocusState = { hovered: null, pointed: null };
const listeners = new Set<() => void>();
const set = (next: Partial<FocusState>) => {
  state = { ...state, ...next };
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
  hover(thread: string | null) {
    if (state.hovered !== thread) set({ hovered: thread });
  },
  /** Leaving `thread`: only clears it if it is still the one shown. */
  leave(thread: string) {
    if (state.hovered === thread) set({ hovered: null });
  },
  point(thread: string) {
    set({ pointed: { thread, run: state.pointed?.run === 'a' ? 'b' : 'a' } });
  },
  unpoint(thread: string) {
    if (state.pointed?.thread === thread) set({ pointed: null });
  },
};

/** The attributes a thread's row or line carries: `data-co-hover` while linked, `data-co-point` while pointed at. */
export function useCoordinatorMarks(thread: string): { 'data-co-hover'?: ''; 'data-co-point'?: 'a' | 'b' } {
  const hovered = useSyncExternalStore(subscribe, () => state.hovered === thread, () => false);
  const pointed = useSyncExternalStore(subscribe, () => (state.pointed?.thread === thread ? state.pointed.run : null), () => null);
  return { ...(hovered ? { 'data-co-hover': '' as const } : {}), ...(pointed ? { 'data-co-point': pointed } : {}) };
}

/** Pointer and focus handlers that link a thread both ways. */
export const linkHandlers = (thread: string) => ({
  onMouseEnter: () => coordinatorFocus.hover(thread),
  onMouseLeave: () => coordinatorFocus.leave(thread),
  onFocus: () => coordinatorFocus.hover(thread),
  onBlur: () => coordinatorFocus.leave(thread),
});
