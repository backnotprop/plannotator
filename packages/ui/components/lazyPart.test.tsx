/**
 * The plan page loads its editor, popouts, dialogs and the comment box as
 * chunks on first use (`lazyPart`), so a shared plan paints without them.
 * What regresses without the part's boundary: a chunk that cannot arrive (a
 * flaky link, a tab older than the server's build) makes React.lazy throw,
 * and React unmounts the whole page, comments and all, leaving it blank.
 * And while a chunk loads, a part must not suspend the page around it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import React, { act, lazy } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { lazyPart } from './lazyPart';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

function mount(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

test.skipIf(!hasDom)('a part whose chunk fails shows its fallback and Reload; the page around it stays', async () => {
  const errors = console.error;
  console.error = () => {};
  try {
    const Editor = lazyPart<{ text: string }>(
      lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: http://localhost/assets/MarkdownEditor-gone.js'))),
      (notice, props) => <div data-testid="fallback">{notice}<pre>{props.text}</pre></div>,
    );
    mount(
      <main>
        <p data-testid="comment">Charlie Dunn: keep the ledger rollout behind the flag</p>
        <Editor text="# Harbor plan" />
      </main>,
    );
    await flush();
    expect(host!.querySelector('[data-testid="comment"]')?.textContent).toContain('ledger rollout');
    const fallback = host!.querySelector('[data-testid="fallback"]');
    expect(fallback?.textContent).toContain("Couldn't load this view.");
    expect(fallback?.querySelector('pre')?.textContent).toBe('# Harbor plan');
    expect([...host!.querySelectorAll('button')].map((b) => b.textContent)).toContain('Reload');
  } finally {
    console.error = errors;
  }
});

test.skipIf(!hasDom)('while its chunk loads a part draws its pending view, and the page around it is drawn', async () => {
  let arrive!: (m: { default: React.FC<{ text: string }> }) => void;
  const Part = lazyPart<{ text: string }>(
    lazy(() => new Promise<{ default: React.FC<{ text: string }> }>((r) => { arrive = r; })),
    undefined,
    (props) => <pre data-testid="pending">{props.text}</pre>,
  );
  mount(
    <main>
      <h1>Harbor plan</h1>
      <Part text="plain text first" />
    </main>,
  );
  await flush();
  expect(host!.querySelector('h1')?.textContent).toBe('Harbor plan');
  expect(host!.querySelector('[data-testid="pending"]')?.textContent).toBe('plain text first');
  await act(async () => arrive({ default: ({ text }) => <section data-testid="loaded">{text}</section> }));
  await flush();
  expect(host!.querySelector('[data-testid="loaded"]')?.textContent).toBe('plain text first');
  expect(host!.querySelector('[data-testid="pending"]')).toBeNull();
});
