import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { whenIdle } from '../fileStage';

/** Messages Expand all draws in one go: a long thread opened whole at once is one long task. */
export const OPEN_BATCH = 20;
/** Keeping the reader's place sets the scroll, which would end a scroll under way: a batch waits until the view has been still this long. */
const STILL_MS = 100;
/** The scroll of a jump starts some frames after the press. */
const JUMP_MS = 500;

interface Opening {
  threadId: string;
  /** Not drawn open yet, in the order they open. */
  left: readonly string[];
  /** Of those, the ones drawn as a line until then; the rest are not drawn. */
  lines: ReadonlySet<string>;
}

/** What the reader is looking at first: from the message in view (`at`) down, then up from it. */
export function openOrder(ids: readonly string[], closed: ReadonlySet<string>, at: string | null): string[] {
  const from = Math.max(0, at === null ? 0 : ids.indexOf(at));
  return [...ids.slice(from), ...ids.slice(0, from).reverse()].filter((id) => closed.has(id));
}

/**
 * Expand all, a batch at a time: the fold is whole at once (Thread.tsx), and `waits` says how a message still to come is
 * drawn meanwhile. `keepPlace` runs before each batch, so what opens above the reader moves nothing in view; the message
 * they jumped to meanwhile is their place while it is in view (what opens between it and the one above pushes it down).
 */
export function useOpenAll(threadId: string, bodyRef: RefObject<HTMLElement | null>, keepPlace: (jumpedTo: string | null) => void) {
  const [state, setState] = useState<Opening | null>(null);
  if (state && (state.threadId !== threadId || state.left.length === 0)) setState(null);
  const opening = state?.threadId === threadId ? state : null;
  const jumped = useRef<{ id: string | null; at: number }>({ id: null, at: -Infinity });
  useEffect(() => {
    if (!opening) return;
    let cancel = () => {};
    let at = bodyRef.current?.scrollTop;
    const wait = (ms: number) => {
      const timer = setTimeout(next, ms);
      cancel = () => clearTimeout(timer);
    };
    const next = () => {
      cancel = whenIdle(() => {
        const now = bodyRef.current?.scrollTop;
        if (now !== at) {
          at = now;
          return wait(STILL_MS);
        }
        keepPlace(jumped.current.id);
        setState({ ...opening, left: opening.left.slice(OPEN_BATCH) });
      });
    };
    const jump = jumped.current.at + JUMP_MS - performance.now();
    if (jump > 0) wait(jump);
    else next();
    return () => cancel();
  }, [opening]);
  const left = useMemo(() => new Set(opening?.left), [opening]);
  const leftRef = useRef(left);
  leftRef.current = left;
  return {
    opening,
    waits: (id: string): 'line' | 'undrawn' | null => (!left.has(id) ? null : opening!.lines.has(id) ? 'line' : 'undrawn'),
    start: (order: readonly string[], lines: ReadonlySet<string>) => {
      jumped.current = { id: null, at: -Infinity };
      setState({ threadId, left: order.slice(OPEN_BATCH), lines });
    },
    stop: () => setState(null),
    /** One message ahead of its turn (its line pressed, a jump to it), and the rest after the jump; false when it was not waiting. */
    openNow(id: string): boolean {
      jumped.current = { id, at: performance.now() };
      setState((now) => now && { ...now, left: now.left.filter((other) => other !== id) });
      return leftRef.current.has(id);
    },
  };
}
