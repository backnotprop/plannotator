/**
 * A star's pop waits for the write (starPop.ts `saveStar`). DOM-gated (DOM_TESTS=1). The star is drawn at once; what
 * would regress: the row's star and the sidebar's star popping while the write is still out, so a star refused a
 * moment later pops and then goes away; or a saved star never popping, because the star already on screen does not
 * draw again when the answer comes. The whole window in a browser is tests/e2e/inbox-row-star.spec.ts ("the pop").
 */
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { PinMark } = (hasDom ? await import('./parts/RowPin') : {}) as typeof import('./parts/RowPin');
const { saveStar, useStarPop } = (hasDom ? await import('./starPop') : {}) as typeof import('./starPop');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  setSystemTime();
});

/** The sidebar's Starred star asks with no thread, as Sidebar.tsx does. */
function SidebarStar() {
  return <span data-sidebar-star="" data-pop={useStarPop() ? '' : undefined} />;
}

/** A row whose star is drawn the moment the person stars, before the server answers (as rowActions.ts draws it). */
let starNow: () => void = () => {};
function Row({ threadId }: { threadId: string }) {
  const [starred, setStarred] = useState(false);
  starNow = () => setStarred(true);
  return <div>{starred && <PinMark threadId={threadId} />}</div>;
}

/** Every time an element gained `data-pop`: one entry per pop played. */
function watchPops(): string[] {
  const pops: string[] = [];
  new MutationObserver((records) => {
    for (const record of records) {
      const el = record.target as Element;
      if (record.type === 'attributes' && el.hasAttribute('data-pop')) pops.push(el.hasAttribute('data-sidebar-star') ? 'sidebar' : 'row');
      for (const node of record.addedNodes) if (node instanceof Element && node.matches('[data-pop]')) pops.push('row');
    }
  }).observe(host!, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-pop'] });
  return pops;
}

function draw(threadId: string) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<><SidebarStar /><Row threadId={threadId} /></>));
}

const later = () => new Promise<void>((resolve) => setTimeout(resolve, 30));
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test.skipIf(!hasDom)('a star refused after a moment: drawn at once, nothing pops, while out or after', async () => {
  setSystemTime(new Date('2026-12-05T10:00:00.000Z'));
  draw('thread-refused');
  const pops = watchPops();
  let refused: Promise<void> = Promise.resolve();
  await act(async () => {
    starNow();
    refused = saveStar('thread-refused', true, async () => {
      await later();
      throw new Error('refused');
    }).catch(() => {});
  });
  expect(host!.querySelector('[data-pin-mark]')).not.toBeNull();
  await act(async () => {
    await refused;
    await flush();
  });
  expect(pops).toEqual([]);
  expect(host!.querySelectorAll('[data-pop]').length).toBe(0);
});

test.skipIf(!hasDom)('a star saved after a moment: no pop while out, then one on the row and one in the sidebar', async () => {
  setSystemTime(new Date('2026-12-05T10:05:00.000Z'));
  draw('thread-saved');
  const pops = watchPops();
  let saved: Promise<void> = Promise.resolve();
  await act(async () => {
    starNow();
    saved = saveStar('thread-saved', true, later);
  });
  // Drawn, and still still: the server has not answered.
  expect(host!.querySelector('[data-pin-mark]')).not.toBeNull();
  expect(pops).toEqual([]);
  await act(async () => {
    await saved;
    await flush();
  });
  expect(pops.sort()).toEqual(['row', 'sidebar']);
  // Another redraw inside the moment plays nothing again.
  await act(async () => {
    root!.render(<><SidebarStar /><Row threadId="thread-saved" /></>);
    await flush();
  });
  expect(pops.sort()).toEqual(['row', 'sidebar']);
});
