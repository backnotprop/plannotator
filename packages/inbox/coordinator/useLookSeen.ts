import { useEffect, useRef, type RefObject } from 'react';

/** Count a continuous second of the result itself, never time in a covered tab or waiting for the picture. */
export function useLookSeen(target: RefObject<HTMLElement | null>, version: string, onSeen?: () => void) {
  const send = useRef(onSeen);
  send.current = onSeen;
  const enabled = !!onSeen;
  useEffect(() => {
    const node = target.current;
    if (!enabled || !node) return;
    let inView = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const check = () => {
      clearTimeout(timer);
      if (!done && inView && !document.hidden) timer = setTimeout(() => {
        if (!document.hidden && node.isConnected) {
          done = true;
          send.current?.();
        }
      }, 1000);
    };
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting && entry.intersectionRatio >= .5;
      check();
    }, { threshold: .5 });
    observer.observe(node);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener('visibilitychange', check);
    };
  }, [target, enabled, version]);
}
