import { useEffect, useRef } from 'react';
import type { InboxFileSource } from '../fileSource';

// Reading and preparing the page can overlap a reply. Starting a large document's
// native table layout, however, can block the next keystroke for hundreds of ms.
export function usePageInput(frame: InboxFileSource['pageFrameUrl'], enabled: boolean) {
  const last = useRef(-Infinity);
  useEffect(() => {
    if (!enabled) return;
    const input = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('[data-co-chat] .ib-rbox')) last.current = performance.now();
    };
    document.addEventListener('input', input, true);
    return () => {
      document.removeEventListener('input', input, true);
      last.current = -Infinity;
    };
  }, [enabled]);
  if (!enabled || !frame) return frame;
  return async (html: string) => {
    const url = await frame(html);
    if (!url || html.length < 512 * 1024) return url;
    const deadline = performance.now() + 1800;
    for (;;) {
      const wait = Math.min(deadline, last.current + 160) - performance.now();
      if (wait <= 0) return url;
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  };
}
