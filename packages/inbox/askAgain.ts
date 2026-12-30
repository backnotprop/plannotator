import { useEffect, useRef } from 'react';

const FIRST_MS = 2_000;
const MAX_MS = 30_000;

/**
 * While `key` is not null (something could not be read: the line was down, the Inbox stopped for a moment): `ask`
 * again, quietly, on the person's next press or key, when the line comes back, when the tab is shown again, and now
 * and then (2 s, doubling to 30 s). Its first answer goes to `got`, and the asking stops. A new `key` starts again.
 */
export function useAskAgain<T>(key: string | null, ask: () => Promise<T>, got: (value: T) => void): void {
  const askRef = useRef(ask);
  askRef.current = ask;
  const gotRef = useRef(got);
  gotRef.current = got;
  useEffect(() => {
    if (key === null) return;
    let live = true;
    let asking = false;
    let wait = FIRST_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      if (!live || asking) return;
      asking = true;
      clearTimeout(timer);
      askRef.current().then(
        (value) => {
          if (live) gotRef.current(value);
        },
        () => {
          asking = false;
          if (!live) return;
          wait = Math.min(wait * 2, MAX_MS);
          timer = setTimeout(again, wait);
        },
      );
    };
    const shown = () => {
      if (document.visibilityState === 'visible') again();
    };
    timer = setTimeout(again, wait);
    window.addEventListener('online', again);
    window.addEventListener('pointerdown', again, true);
    window.addEventListener('keydown', again, true);
    document.addEventListener('visibilitychange', shown);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener('online', again);
      window.removeEventListener('pointerdown', again, true);
      window.removeEventListener('keydown', again, true);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [key]);
}
