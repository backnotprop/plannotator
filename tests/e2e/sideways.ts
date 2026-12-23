import type { Page } from './inbox-test';

/**
 * What in the open thread reaches past its side with no box of its own to scroll in, how far its messages slide, and how
 * much wider than the window the page is. A message is held to the thread's own width, the rest of the pane to the window.
 */
export const sideways = (page: Page, thread?: string) => page.evaluate((id) => {
  const pane = document.querySelector<HTMLElement>(id ? `section.ib-pane[data-thread-id="${id}"]` : 'section.ib-pane')!;
  const feed = pane.querySelector<HTMLElement>('.ib-pbody')!;
  const w = document.documentElement.clientWidth;
  feed.scrollLeft = 0;
  const left = feed.getBoundingClientRect().left + feed.clientLeft;
  const wide = new Set<string>();
  for (const el of pane.querySelectorAll<HTMLElement>('*')) {
    if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
    const r = el.getBoundingClientRect();
    const [from, to] = el !== feed && feed.contains(el) ? [left, left + feed.clientWidth] : [0, w];
    if (r.right <= to + 1 && r.left >= from - 1) continue;
    let own = false;
    for (let n = el.parentElement; n && !n.matches('.ib-pbody, .ib-pane, .ib-phead, .ib-pfoot'); n = n.parentElement) own ||= getComputedStyle(n).overflowX !== 'visible';
    if (!own) wide.add(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}${el.hasAttribute('data-held-live') ? '[data-held-live]' : ''} +${Math.round(Math.max(r.right - to, from - r.left))}`);
  }
  feed.scrollLeft = 300;
  const slid = feed.scrollLeft;
  feed.scrollLeft = 0;
  return { wide: [...wide], slid, page: document.documentElement.scrollWidth - w };
}, thread);
