/**
 * Link cards in message bodies (linkCards.tsx, ui linkCard.tsx). What regresses: a link inside a sentence turned into a
 * card; a private link (localhost, the tailnet, an address) asked about or drawn as a card; a card that changes size
 * or loses its domain when the preview fails.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { linkLinesOf } from '@plannotator/ui/components/linkCard';

const hasDom = typeof document !== 'undefined';
const ui = (hasDom ? await import('@plannotator/ui/components/BlockRenderer') : {}) as typeof import('@plannotator/ui/components/BlockRenderer');
const { LinkCardContext } = (hasDom ? await import('@plannotator/ui/components/linkCard') : {}) as typeof import('@plannotator/ui/components/linkCard');
const cards = (hasDom ? await import('./linkCards') : {}) as typeof import('./linkCards');
const { parseMarkdownToBlocks } = (hasDom ? await import('@plannotator/ui/utils/parser') : {}) as typeof import('@plannotator/ui/utils/parser');

let root: Root | null = null;
let host: HTMLElement | null = null;
let undo: (() => void) | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  undo?.();
  root = host = null;
  undo = null;
});

test('a line that is only a link becomes a card; a link in a sentence stays text', () => {
  expect(linkLinesOf('https://harbor.example/notes')).toEqual([{ href: 'https://harbor.example/notes', label: null }]);
  expect(linkLinesOf('Add these:\n[Release notes](https://harbor.example/notes)\n<https://cdn.example/a>\nThanks')).toEqual([
    'Add these:',
    { href: 'https://harbor.example/notes', label: 'Release notes' },
    { href: 'https://cdn.example/a', label: null },
    'Thanks',
  ]);
  expect(linkLinesOf('See https://harbor.example/notes for more')).toBeNull();
  expect(linkLinesOf('[![shot](a.png)](https://harbor.example/)')).toBeNull();
  expect(linkLinesOf('just words')).toBeNull();
});

test.skipIf(!hasDom)('draws lone public links as cards, asks once each, and keeps the domain when the preview fails', async () => {
  const asked: string[] = [];
  undo = cards.setLinkPreviewFetch(async (url) => {
    asked.push(url);
    return url.includes('harbor')
      ? new Response(JSON.stringify({ preview: { title: 'Harbor release notes', site: 'Harbor', image: false, icon: false } }), { headers: { 'content-type': 'application/json' } })
      : new Response('{}', { status: 404 });
  });
  const saved = globalThis.IntersectionObserver;
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
  const markdown = 'https://harbor.example/notes\n\nSee https://harbor.example/notes in a sentence.\n\nAdd this one too:\nhttps://gone.example/page\n\nhttps://localhost:3000/\n\nhttps://box.tail1234.ts.net/x\n\nhttps://10.0.0.4/';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  try {
    await act(async () => {
      root!.render(
        <div className="pn-inbox">
          <LinkCardContext.Provider value={cards.renderLinkCard}>
            {parseMarkdownToBlocks(markdown).map((block) => (
              <ui.BlockRenderer key={block.id} block={block} />
            ))}
          </LinkCardContext.Provider>
        </div>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  } finally {
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = saved;
  }
  const drawn = [...host.querySelectorAll('[data-link-card]')];
  expect(drawn.map((card) => card.getAttribute('data-link-card'))).toEqual(['ready', 'failed']);
  expect(drawn.map((card) => [card.querySelector('.ib-lcard-title')!.textContent, card.querySelector('.ib-lcard-host')!.textContent])).toEqual([
    ['Harbor release notes', 'harbor.example'],
    ['gone.example', '/page'],
  ]);
  expect(asked.map((url) => decodeURIComponent(url.split('url=')[1]!))).toEqual(['https://harbor.example/notes', 'https://gone.example/page']);
  // The words above a card, the sentence and the private links stay text.
  expect(host.querySelector('[data-link-cards] > p')?.textContent).toBe('Add this one too:');
  expect(host.querySelectorAll('p a[href]').length).toBe(4);
});
