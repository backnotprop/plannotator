import { inboxGroupWaitsOnPerson, type InboxListSection } from '@plannotator/core/inbox-types';
import { useLayoutEffect, useState, type RefObject } from 'react';

export interface ListQueue {
  items: readonly { thread: { id: string } }[];
  count: number;
  open: (opener: HTMLElement) => void;
}

/** Only add a second way in if Waiting on you leaves something out. Measure
 * from the start of the list, ignoring scroll and the bar's own footprint. */
export function useQueueBar(body: RefObject<HTMLElement | null>, queue: ListQueue | undefined, sections: readonly InboxListSection[], open: (id: InboxListSection['id']) => boolean) {
  const [clipped, setClipped] = useState(false);
  // Most large queues include a passed-up question. No layout reads in that case.
  const missing = new Set(queue?.items.map(item => item.thread.id));
  const keys: string[] = [];
  if (missing.size) {
    for (const section of sections) {
      if (!inboxGroupWaitsOnPerson(section.id) || !open(section.id)) continue;
      for (const [index, row] of section.threads.entries()) {
        if (missing.delete(row.thread_id)) keys.push(section.id + ':' + index);
        if (!missing.size) break;
      }
      if (!missing.size) break;
    }
  }
  const key = missing.size ? '' : keys.join('\n');
  useLayoutEffect(() => {
    const list = body.current;
    if (!list || !key || !queue) return;
    const groups = new Set(key.split('\n').map(place => place.split(':')[0]));
    const needed = new Set(queue.items.map(item => item.thread.id));
    const measure = () => {
      const bar = list.parentElement?.querySelector<HTMLElement>('[data-decide-head]');
      const bottom = list.getBoundingClientRect().bottom - list.scrollTop + (bar?.offsetHeight ?? 0);
      const left = new Set(needed);
      for (const id of groups) {
        const band = list.querySelector<HTMLElement>(`[data-section-id="${id}"]`);
        if (!band) continue;
        for (const row of band.querySelectorAll<HTMLElement>('[data-thread-id]')) {
          if (!left.has(row.dataset.threadId!)) continue;
          if (row.getBoundingClientRect().bottom > bottom) break;
          left.delete(row.dataset.threadId!);
          if (!left.size) break;
        }
      }
      setClipped(left.size > 0);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    for (const child of list.children) observer.observe(child);
    return () => observer.disconnect();
  }, [body, queue, key]);
  return queue?.count && (!key || clipped) ? queue : null;
}
