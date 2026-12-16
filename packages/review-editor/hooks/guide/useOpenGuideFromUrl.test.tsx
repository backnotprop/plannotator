/**
 * `?guide=<id>` (`plannotator review --guide <id>`): the page opens that saved
 * guide once its first diff has loaded, never before (the context switch that
 * load causes would clear it) and never again on a later render.
 *
 * DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { useOpenGuideFromUrl } = hasDom ? await import('./useOpenGuideFromUrl') : ({} as typeof import('./useOpenGuideFromUrl'));

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

function mount(): (props: { ready: boolean; search: string }) => Promise<void> {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  return async (props) => {
    await act(async () => root!.render(<Probe {...props} />));
  };
}

const opened: string[] = [];
function Probe({ ready, search }: { ready: boolean; search: string }) {
  useOpenGuideFromUrl(ready, (jobId) => opened.push(jobId), search);
  return null;
}

test.skipIf(!hasDom)('opens the saved guide once, after the first diff has loaded', async () => {
  opened.length = 0;
  const render = mount();
  await render({ ready: false, search: '?guide=1796127932478-harbor' });
  expect(opened).toEqual([]);
  await render({ ready: true, search: '?guide=1796127932478-harbor' });
  expect(opened).toEqual(['saved:1796127932478-harbor']);
  // Later renders, even with another query, open nothing more.
  await render({ ready: true, search: '?guide=other' });
  await render({ ready: false, search: '' });
  await render({ ready: true, search: '' });
  expect(opened).toEqual(['saved:1796127932478-harbor']);
});

test.skipIf(!hasDom)('without the query nothing opens', async () => {
  opened.length = 0;
  const render = mount();
  await render({ ready: true, search: '' });
  await render({ ready: true, search: '?other=1' });
  expect(opened).toEqual([]);
});
