/**
 * The launched thread's Delete-session confirm (Thread.tsx `data-launch-confirm`): it renders at the top of
 * the message body, so in a long thread opened at its latest message it used to appear off-screen and the
 * ⋯ menu click looked like it did nothing.
 *
 * What this catches: the confirm appearing with no scroll into view and no focus move (the person clicks the
 * menu item repeatedly, seeing nothing happen), focus landing anywhere but Cancel (the sidebar delete
 * dialog's rule for the same action), and Cancel or Delete wired to the wrong handler.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxLaunchRecord } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { LaunchDeleteConfirm } = (hasDom ? await import('./parts/LaunchDeleteConfirm') : {}) as typeof import('./parts/LaunchDeleteConfirm');

const LAUNCHED: InboxLaunchRecord = {
  id: 'lch_1',
  agent: 'codex',
  session_ref: 'sess_codex',
  folder: '/work/billing-svc',
  scratch: false,
  started_at: '2026-11-01T10:00:00.000Z',
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let scrolledTo: Element[] = [];
let savedScrollIntoView: typeof Element.prototype.scrollIntoView;

beforeEach(() => {
  if (!hasDom) return;
  scrolledTo = [];
  savedScrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledTo.push(this);
  } as typeof Element.prototype.scrollIntoView;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  Element.prototype.scrollIntoView = savedScrollIntoView;
});

async function settle(ms = 0) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function render(onCancel: () => void, onDelete: () => void) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<LaunchDeleteConfirm launched={LAUNCHED} onCancel={onCancel} onDelete={onDelete} />);
  });
  await settle();
  return host!;
}

const confirm = (el: HTMLElement) => el.querySelector('[data-launch-confirm]') as HTMLElement;
const cancel = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('[data-launch-cancel]')!;

test.skipIf(!hasDom)('appearing brings the confirm into view and lands focus on Cancel; Cancel changes nothing', async () => {
  let cancels = 0;
  let deletes = 0;
  const el = await render(() => cancels++, () => deletes++);
  expect(confirm(el).getAttribute('aria-label')).toBe('Delete the Codex session');
  expect(scrolledTo).toEqual([confirm(el)]);
  expectFocusOn(cancel(el), 'the confirm Cancel button');
  act(() => cancel(el).click());
  await settle();
  expect([cancels, deletes]).toEqual([1, 0]);
});

test.skipIf(!hasDom)('Delete session asks no second question: it runs the delete the confirm names', async () => {
  let cancels = 0;
  let deletes = 0;
  const el = await render(() => cancels++, () => deletes++);
  act(() => el.querySelector<HTMLButtonElement>('[data-launch-delete]')!.click());
  await settle();
  expect([cancels, deletes]).toEqual([0, 1]);
});
