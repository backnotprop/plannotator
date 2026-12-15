/**
 * What links the coordinator screen's two sides (docs/agent-guides/inbox-coordinator.md): the thread under the pointer
 * or keyboard focus on either side (its row in the list, its line in the chat and in the summary all step their
 * background), and the thread the coordinator just pointed at (a brief fill that fades, the list's own
 * `ib-rws-flash` fill; reduced motion: a plain brief background step). One small store, no imports.
 */
import { useEffect, useSyncExternalStore } from 'react';

interface FocusState {
  hovered: string | null;
  /** The ask under the pointer or focus in the Asks list, with the threads it links (`ask --thread`). */
  ask: { key: string; threads: readonly string[] } | null;
  /** The pointed thread and its run (`a`/`b` alternate, so a second point while one still fades starts it again). */
  pointed: { thread: string; run: 'a' | 'b' } | null;
}

let state: FocusState = { hovered: null, ask: null, pointed: null };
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
  hoverAsk(key: string, threads: readonly string[]) {
    if (state.ask?.key !== key) set({ ask: { key, threads } });
  },
  leaveAsk(key: string) {
    if (state.ask?.key === key) set({ ask: null });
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

/** True while the ask under the pointer or focus links this thread. */
export const useLinkedByAsk = (thread: string) => useSyncExternalStore(subscribe, () => state.ask?.threads.includes(thread) === true, () => false);
/** True while the hovered thread is one of this ask's threads. */
export const useLinkedToThread = (threads: readonly string[]) => useSyncExternalStore(subscribe, () => state.hovered !== null && threads.includes(state.hovered), () => false);

/**
 * Marks `root` while one side's hovered item links a row drawn on the other, so CSS dims the rest; a link whose row is
 * folded away dims nothing. An attribute, not a render: the lists stay as drawn however many rows they hold.
 */
export function useLinkingMarks(root: React.RefObject<HTMLElement | null>, asks: readonly { key: string; threads?: readonly string[] }[]) {
  useEffect(() => {
    const keys = new Map<string, string[]>();
    for (const ask of asks) for (const thread of ask.threads ?? []) keys.set(thread, [...(keys.get(thread) ?? []), ask.key]);
    const mark = () => {
      const el = root.current;
      if (!el) return;
      const drawn = (attr: string, ids: readonly string[] = []) => ids.some((id) => el.querySelector(`[${attr}="${CSS.escape(id)}"]`));
      el.toggleAttribute('data-co-ask-links', drawn('data-co-row', state.ask?.threads));
      el.toggleAttribute('data-co-thread-links', drawn('data-co-ask', state.hovered ? keys.get(state.hovered) : undefined));
    };
    mark();
    return subscribe(mark);
  }, [root, asks]);
}

/** Pointer and focus handlers that link a thread both ways. */
export const linkHandlers = (thread: string) => ({
  onMouseEnter: () => coordinatorFocus.hover(thread),
  onMouseLeave: () => coordinatorFocus.leave(thread),
  onFocus: () => coordinatorFocus.hover(thread),
  onBlur: () => coordinatorFocus.leave(thread),
});
