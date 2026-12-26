import { useCallback, useEffect, useRef } from 'react';
import { overlayOpen } from './idleClock';

export const HERE_MS = 10_000;
const ACTED_MS = 5_000;

const INPUT = ['wheel', 'touchstart'] as const;
const PRESS = ['pointerdown', 'keydown'] as const;

const typing = (event: Event) =>
  event.type === 'keydown' && event.target instanceof HTMLElement && event.target.matches('input, textarea, select, [contenteditable="true"]');

export function usePersonHere(): { here: () => boolean; acted: () => boolean } {
  const last = useRef(Number.NEGATIVE_INFINITY);
  const lastPress = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    const input = () => void (last.current = Date.now());
    const press = (event: Event) => {
      input();
      if (!typing(event)) lastPress.current = Date.now();
    };
    let at: string | null = null;
    const moved = (event: PointerEvent) => {
      const place = `${event.screenX},${event.screenY}`;
      if (at !== null && at !== place) input();
      at = place;
    };
    const options: AddEventListenerOptions = { capture: true, passive: true };
    for (const type of INPUT) window.addEventListener(type, input, options);
    for (const type of PRESS) window.addEventListener(type, press, options);
    window.addEventListener('pointermove', moved, options);
    return () => {
      for (const type of INPUT) window.removeEventListener(type, input, options);
      for (const type of PRESS) window.removeEventListener(type, press, options);
      window.removeEventListener('pointermove', moved, options);
    };
  }, []);
  const here = useCallback(() => Date.now() - last.current < HERE_MS && !overlayOpen(), []);
  const acted = useCallback(() => Date.now() - lastPress.current < ACTED_MS, []);
  return { here, acted };
}
