/**
 * Simple list's dialog by keyboard (components/SimpleIntro.tsx). What regresses: the two views as two tab stops, or
 * arrow keys that do not move the pick between them as a radio group's do; Escape leaving focus anywhere but where it
 * was before the dialog opened.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { SimpleIntroDialog } = (hasDom ? await import('./components/SimpleIntro') : {}) as typeof import('./components/SimpleIntro');

let root: Root | null = null;
afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

// The pictures' rows are not what this is about: an empty list.
const sections: InboxListSection[] = [];

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-opener="" onClick={() => setOpen(true)}>Open</button>
      {open && <SimpleIntroDialog kind="deep" phone={false} sections={sections} names={new Map()} onMain={() => setOpen(false)} onClose={() => setOpen(false)} />}
    </>
  );
}

const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));

test.if(hasDom)('the two views are one tab stop; the arrows move the pick and focus; Escape gives focus back', () => {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<Harness />));
  const opener = document.querySelector<HTMLElement>('[data-opener]')!;
  opener.focus();
  act(() => opener.click());
  const view = (v: string) => document.querySelector<HTMLElement>(`[data-simple-intro-view="${v}"]`)!;
  // Deep: Smart groups first, Simple list picked.
  expect([view('grouped').tabIndex, view('list').tabIndex]).toEqual([-1, 0]);
  view('list').focus();
  key(view('list'), 'ArrowLeft');
  expect(view('grouped').getAttribute('aria-checked')).toBe('true');
  expect([view('grouped').tabIndex, view('list').tabIndex]).toEqual([0, -1]);
  expectFocusOn(view('grouped'));
  expect(document.querySelector('[data-simple-intro="main"]')!.textContent).toBe('Keep Smart groups');
  key(view('grouped'), 'ArrowRight');
  expectFocusOn(view('list'));
  key(view('list'), 'Escape');
  expect(document.querySelector('[data-dialog="deep-inbox"]')).toBeNull();
  expectFocusOn(opener);
});
