/**
 * The window's warm-up queue (warmQueue.ts) for hooks: the mounted window's (firstListGate.tsx `WindowWarmups`), or
 * null outside InboxApp, where nothing waits.
 */
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { WarmQueue, WarmStep } from './warmQueue';

export const WarmQueueContext = createContext<WarmQueue | null>(null);

export const useWarmQueue = (): WarmQueue | null => useContext(WarmQueueContext);

/**
 * A warm-up a hook does (Tidy's plan, the highlighter): `go` turns true when the queue reaches `step` (or it ran
 * before; at once with no queue), and `done()` ends its turn so the next one can start. `step` null: not in the
 * queue, and `go` false.
 */
export function useWarmTurn(step: WarmStep | null): { go: boolean; done: () => void } {
  const queue = useWarmQueue();
  const finish = useRef<(() => void) | null>(null);
  const [, setStarted] = useState(0);
  useEffect(() => {
    if (!queue || !step || queue.done(step)) return;
    return queue.offer(
      step,
      () =>
        new Promise<void>((resolve) => {
          finish.current = resolve;
          setStarted((n) => n + 1);
        }),
    );
  }, [queue, step]);
  const [done] = useState(() => () => {
    finish.current?.();
    finish.current = null;
  });
  return { go: step !== null && (!queue || queue.done(step)), done };
}
