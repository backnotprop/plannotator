import { useContext, useLayoutEffect, useRef } from 'react';
import type { InboxFileSource } from '../fileSource';
import { FileTools } from './fileTools';

// Fetch immediately. On a large page, yield before the viewer builds its
// document and starts native layout if the person is typing a reply.
export function usePageInput(source: InboxFileSource, page: boolean): InboxFileSource {
  const enabled = useContext(FileTools) !== undefined && page;
  const last = useRef(-Infinity);
  useLayoutEffect(() => {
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
  if (!enabled) return source;
  return {
    ...source,
    async view(attachment, version, signal) {
      const result = await source.view(attachment, version, signal);
      if (!result.html || result.html.length < 512 * 1024) return result;
      const deadline = performance.now() + 1500;
      while (!signal?.aborted) {
        const wait = Math.min(deadline, last.current + 160) - performance.now();
        if (wait <= 0) break;
        await new Promise(resolve => setTimeout(resolve, wait));
      }
      return result;
    },
  };
}
