/**
 * Settings → Accounts → Plannotator: the one row for this computer's sign-in. Signed out it offers Sign in; a sign-in
 * with no browser shows the code to enter; signed in it names the account and this computer and offers Sign out.
 * After each button the keyboard's focus lands on the new row's first button, never on the page body. The Inbox's
 * answers are stubs: no sign-in service is reached.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAccountView } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { PlannotatorAccountSettings } = (hasDom ? await import('./components/PlannotatorAccountSettings') : {}) as typeof import('./components/PlannotatorAccountSettings');

const SIGNED_OUT: InboxAccountView = { state: 'signed_out', error: null, relay_needs_sign_in: false };
const CODE: InboxAccountView = { state: 'signing_in', flow: 'code', user_code: 'WDJB-MJHT', verification_uri: 'https://signin.example/device', verification_uri_complete: 'https://signin.example/device?user_code=WDJB-MJHT', error: null };
const SIGNED_IN: InboxAccountView = { state: 'signed_in', name: 'Charlie Dunn', email: 'charlie@acme.example', computer: 'Studio', error: null };

let root: Root | null = null;
let host: HTMLElement | null = null;
let restoreFetch: (() => void) | null = null;
/** The Inbox's answers: GET gives `current`; a POST's path picks the next one. */
let current: InboxAccountView = SIGNED_OUT;
let posts: string[] = [];
let answers: Record<string, InboxAccountView> = {};

beforeEach(() => {
  if (!hasDom) return;
  current = SIGNED_OUT;
  posts = [];
  answers = { '/sign-in': CODE, '/sign-in/cancel': SIGNED_OUT, '/sign-out': SIGNED_OUT };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname.replace(/^.*\/api\/inbox\/account/, '');
    if ((init?.method ?? 'GET') === 'POST') {
      posts.push(path);
      current = answers[path] ?? current;
    }
    return Response.json(current);
  }) as unknown as typeof fetch;
  restoreFetch = () => {
    globalThis.fetch = real;
  };
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  restoreFetch?.();
  restoreFetch = null;
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

async function mount(): Promise<void> {
  root = createRoot(host!);
  act(() => root!.render(<PlannotatorAccountSettings />));
  await settle();
}

const row = () => host!.querySelector('[data-plannotator-account]');
const click = async (selector: string) => {
  const button = host!.querySelector(selector) as HTMLButtonElement;
  button.focus();
  await act(async () => button.click());
  await settle();
};

test.skipIf(!hasDom)('signed out: one row with Sign in; it shows the code to enter, and Cancel goes back; focus follows each change', async () => {
  await mount();
  expect(row()?.getAttribute('data-plannotator-account')).toBe('signed-out');
  expect(row()?.textContent).toContain('Not signed in');
  expect(host!.querySelectorAll('button')).toHaveLength(1);
  await click('[data-plannotator-account-sign-in]');
  expect(posts).toEqual(['/sign-in']);
  expect(row()?.getAttribute('data-plannotator-account')).toBe('code');
  expect(row()?.textContent).toContain('Your code: WDJB-MJHT');
  expect(row()?.querySelector('a')?.getAttribute('href')).toBe('https://signin.example/device?user_code=WDJB-MJHT');
  expectFocusOn(host!.querySelector('[data-plannotator-account-cancel]'), 'Cancel');
  await click('[data-plannotator-account-cancel]');
  expect(row()?.getAttribute('data-plannotator-account')).toBe('signed-out');
  expectFocusOn(host!.querySelector('[data-plannotator-account-sign-in]'), 'Sign in');
});

test.skipIf(!hasDom)('signed in: the account and this computer, and Sign out, after which focus is on Sign in', async () => {
  current = SIGNED_IN;
  await mount();
  expect(row()?.getAttribute('data-plannotator-account')).toBe('signed-in');
  expect(row()?.textContent).toContain('Charlie Dunn');
  expect(row()?.textContent).toContain('charlie@acme.example · This computer: Studio');
  await click('[data-plannotator-account-sign-out]');
  expect(posts).toEqual(['/sign-out']);
  expect(row()?.getAttribute('data-plannotator-account')).toBe('signed-out');
  expectFocusOn(host!.querySelector('[data-plannotator-account-sign-in]'), 'Sign in');
});

test.skipIf(!hasDom)('the service out of reach, or the relay wanting a sign-in: one plain line, no dialog', async () => {
  current = { ...SIGNED_IN, name: '', email: '', error: "Couldn't reach the sign-in service." };
  await mount();
  expect(host!.querySelector('[data-plannotator-account-error]')?.textContent).toBe("Couldn't reach the sign-in service.");
  expect(host!.querySelector('[role="dialog"]')).toBeNull();
  act(() => root?.unmount());
  current = { ...SIGNED_OUT, relay_needs_sign_in: true };
  await mount();
  expect(row()?.textContent).toContain('Sign in again on this computer to keep your cloud agents connected.');
});

test.skipIf(!hasDom)('signing in off (the Inbox answers `off`): no Plannotator section at all, and nothing logged', async () => {
  current = { state: 'off' };
  const logged: unknown[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    await mount();
    await settle();
  } finally {
    console.error = realError;
  }
  expect(host!.querySelector('[data-settings-plannotator-account]')).toBeNull();
  expect(host!.textContent).toBe('');
  expect(logged).toEqual([]);
});

test.skipIf(!hasDom)('after Sign out, what it disconnected in one line; a mailbox tied to another account, said under the row', async () => {
  current = SIGNED_IN;
  answers['/sign-out'] = { ...SIGNED_OUT, note: 'Signed out. Phones paired with this computer were disconnected; pair them again to use them.' };
  await mount();
  await click('[data-plannotator-account-sign-out]');
  expect(host!.querySelector('[data-plannotator-account-note]')?.textContent).toBe('Signed out. Phones paired with this computer were disconnected; pair them again to use them.');
  expect(host!.querySelector('[role="dialog"]')).toBeNull();
  act(() => root?.unmount());
  current = { ...SIGNED_IN, relay_conflict: 'Tied to another account.' };
  await mount();
  expect(host!.querySelector('[data-plannotator-account-note]')?.textContent).toBe('Tied to another account.');
});
