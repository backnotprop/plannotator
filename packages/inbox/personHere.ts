import { useCallback, useEffect, useRef } from 'react';
import { pageCovered } from './idleClock';

export const HERE_MS = 10_000;

const INPUT = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;

export function usePersonHere(): () => boolean {
  const last = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    const input = () => void (last.current = Date.now());
    let at: string | null = null;
    const moved = (event: PointerEvent) => {
      const place = `${event.clientX},${event.clientY}`;
      if (at !== null && at !== place) input();
      at = place;
    };
    const options: AddEventListenerOptions = { capture: true, passive: true };
    for (const type of INPUT) window.addEventListener(type, input, options);
    window.addEventListener('pointermove', moved, options);
    return () => {
      for (const type of INPUT) window.removeEventListener(type, input, options);
      window.removeEventListener('pointermove', moved, options);
    };
  }, []);
  return useCallback(() => Date.now() - last.current < HERE_MS && !pageCovered(), []);
}
