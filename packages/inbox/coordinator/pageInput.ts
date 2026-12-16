import type { AttachmentView } from '../api';

// A large viewer mount builds the served document and starts native layout.
// Let an active burst of reply input finish first. A continuous writer still
// gets the page, and the read itself starts immediately.
export async function readChatPage<T extends Pick<AttachmentView, 'html'>>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  let last = -Infinity;
  const input = (event: Event) => {
    if (event.target instanceof Element && event.target.closest('[data-co-chat] .ib-rbox')) last = performance.now();
  };
  document.addEventListener('input', input, true);
  try {
    const result = await read();
    if (!result.html || result.html.length < 512 * 1024) return result;
    const deadline = performance.now() + 1500;
    while (!signal?.aborted) {
      const wait = Math.min(deadline, last + 160) - performance.now();
      if (wait <= 0) break;
      await new Promise(resolve => setTimeout(resolve, wait));
    }
    return result;
  } finally {
    document.removeEventListener('input', input, true);
  }
}
