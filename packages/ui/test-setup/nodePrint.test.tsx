/**
 * The happy-dom preload (./happy-dom.ts) prints a DOM node as one short line. Bun's expect prints a failing value
 * through it: without it, one failing focus check that handed an element to `toBe` printed the node's document and
 * React fiber graph, 2.9 million lines, and ran the CI job past its limit.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { expect, test } from 'bun:test';
import React, { act } from 'react';

const hasDom = typeof document !== 'undefined';

test.skipIf(!hasDom)('a React-rendered node prints as one short line', async () => {
  const { createRoot } = await import('react-dom/client');
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <ul>
        {Array.from({ length: 50 }, (_, i) => (
          <li key={i}>
            <button aria-label={`Item ${i}`} onClick={() => {}}>{i}</button>
          </li>
        ))}
      </ul>,
    );
  });
  const button = host.querySelector('[aria-label="Item 7"]')!;
  expect(Bun.inspect(button)).toBe('<button> "Item 7"');
  expect(Bun.inspect(host).split('\n')).toHaveLength(1);
  expect(Bun.inspect(document)).toBe('#document');

  // The real claim: a failing toBe between two rendered nodes fails with a short message naming both.
  let message = '';
  try {
    expect(host.querySelector('[aria-label="Item 3"]')).toBe(button);
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toContain('<button> "Item 7"');
  expect(message).toContain('<button> "Item 3"');
  expect(message.split('\n').length).toBeLessThan(10);
  expect(message.length).toBeLessThan(500);
  act(() => root.unmount());
  host.remove();
});
