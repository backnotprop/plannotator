/**
 * In the share portal Settings loads as its own chunk, and the header keeps it
 * mounted inside a hidden wrapper. When that chunk cannot load, opening
 * Settings must still tell the person so ("Couldn't load this view. Reload"):
 * a notice drawn in place would sit inside the hidden wrapper, and the menu
 * item would seem to do nothing.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const lazyParts = hasDom ? await import('./lazyParts') : null;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  if (hasDom) document.body.replaceChildren();
});

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
}

/** Whether an element would be drawn: no ancestor hides it. */
function shown(el: Element): boolean {
  for (let node: Element | null = el; node; node = node.parentElement) {
    if (node.classList.contains('hidden')) return false;
  }
  return true;
}

describe.if(hasDom)('Settings whose chunk cannot load (share portal)', () => {
  test('opening it shows the Reload notice outside the hidden wrapper', async () => {
    const errors = console.error;
    console.error = () => {};
    try {
      const Settings = lazyParts!.lazySettings(() =>
        Promise.reject(new TypeError('Failed to fetch dynamically imported module: http://localhost/assets/Settings-gone.js')),
      );
      type SettingsProps = React.ComponentProps<typeof Settings>;
      const render = (open: boolean) => (
        <header>
          <div className="hidden">
            {/* SAFETY: the failed part never reaches Settings itself; only `externalOpen` is read. */}
            <Settings {...({ externalOpen: open } as unknown as SettingsProps)} />
          </div>
        </header>
      );
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => { root!.render(render(false)); });
      await settle();
      // Closed: nothing is drawn for it.
      expect(document.body.textContent).not.toContain("Couldn't load this view.");

      await act(async () => { root!.render(render(true)); });
      await settle();
      const notice = [...document.querySelectorAll('[data-lazy-load-failed]')];
      expect(notice).toHaveLength(1);
      expect(notice[0]!.textContent).toContain("Couldn't load this view.");
      expect(shown(notice[0]!)).toBe(true);
      const reload = [...notice[0]!.querySelectorAll('button')].find((button) => button.textContent === 'Reload');
      expect(reload).toBeDefined();
    } finally {
      console.error = errors;
    }
  });
});
