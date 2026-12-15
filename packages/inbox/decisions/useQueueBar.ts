import { useLayoutEffect, useState, type RefObject } from 'react';

export interface ListQueue {
  items: readonly { thread: { id: string } }[];
  count: number;
  open: (opener: HTMLElement) => void;
}

/** Only add a second way in if Waiting on you leaves something out. Measure
 * from the start of the list, ignoring scroll and the bar's own footprint. */
export function useQueueBar(body: RefObject<HTMLElement | null>, queue: ListQueue | undefined, waiting: readonly { thread_id: string }[] | undefined) {
  const [clipped, setClipped] = useState(false);
  const ids = queue?.items.length ? new Set(queue.items.map(item => item.thread.id)) : null;
  // Most large queues include a passed-up question. No layout reads in that case.
  const covered = ids && waiting && waiting.length >= ids.size && waiting.filter(row => ids.has(row.thread_id)).length === ids.size;
  const key = covered ? waiting.map(row => row.thread_id).join('\n') : '';
  useLayoutEffect(() => {
    const list = body.current;
    if (!list || !key || !queue) return;
    const group = list.querySelector<HTMLElement>('[data-section-id="waiting"]');
    if (!group) {
      setClipped(true);
      return;
    }
    const needed = new Set(queue.items.map(item => item.thread.id));
    const measure = () => {
      const bar = list.parentElement?.querySelector<HTMLElement>('[data-decide-head]');
      const bottom = list.getBoundingClientRect().bottom - list.scrollTop + (bar?.offsetHeight ?? 0);
      const left = new Set(needed);
      for (const row of group.querySelectorAll<HTMLElement>('[data-thread-id]')) {
        if (!left.has(row.dataset.threadId!)) continue;
        if (row.getBoundingClientRect().bottom > bottom) break;
        left.delete(row.dataset.threadId!);
        if (!left.size) break;
      }
      setClipped(left.size > 0);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    for (let node: Element | null = group; node; node = node.previousElementSibling) observer.observe(node);
    return () => observer.disconnect();
  }, [body, queue, key]);
  return queue?.count && (!covered || clipped) ? queue : null;
}
