/**
 * New super thread with no Composio key yet (ComposioKeyRow.tsx), and "Any app" finding an app with no triggers, in
 * the real dialog over a faked server (agentCurates.fixtures.tsx) whose Composio answers `key_missing` until a key is
 * saved. What this catches: no way to enter a key; a key sent anywhere but its route, or shown again; the apps not
 * appearing after Save without reopening; a refused key saying nothing; no way to remove the key; an app with no
 * triggers not landing on a scheduled check.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { inboxUrl } from '../inboxUrl';
import { $, $$, click, hasDom, openNew, server, settle, useCurateWorld } from './agentCurates.fixtures';

const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');
const { SUPER_WORDS: W } = (hasDom ? await import('./words') : {}) as typeof import('./words');

useCurateWorld();

const KEY = 'ak_made_up_harbor_0000';
let saved: string | null = null;
let refuse = false;
let overLimit = false;
let fail = false;
const OVER = 'Composio usage limit reached. Check your Composio plan or billing.';
beforeEach(() => {
  if (!hasDom) return;
  saved = null;
  refuse = false;
  overLimit = false;
  fail = false;
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    if (path === inboxUrl('/super/sources/composio/key')) {
      server.calls.push({ path, method: init?.method ?? 'GET', body });
      if (fail) return Response.json({ error: 'Invalid key.', code: 'invalid' }, { status: 400 });
      saved =typeof body?.key === 'string' ? body.key : null;
      return Response.json({ key: { source: saved ? 'saved' : null }, composio: { state: !saved ? 'key_missing' : refuse ? 'key_rejected' : 'ok' } });
    }
    if (path.startsWith(inboxUrl('/super/sources/composio/toolkits/pagerduty/triggers'))) {
      return Response.json({ toolkit: 'pagerduty', triggers: [], error: null, error_code: null });
    }
    if (path.startsWith(inboxUrl('/super/sources/composio/toolkits?'))) {
      server.calls.push({ path, method: 'GET', body: null });
      if (saved && overLimit) return Response.json({ toolkits: [], error: OVER, error_code: 'quota_exceeded' });
      if (!saved || refuse) return Response.json({ toolkits: [], error: 'No key.', error_code: saved ? 'key_rejected' : 'key_missing' });
      const q = new URL(path, 'http://x').searchParams.get('q') ?? '';
      const apps = [
        { slug: 'pagerduty', name: 'PagerDuty', description: 'Incidents', triggers_count: 0, connected: true, polished: false },
        { slug: 'linear', name: 'Linear', description: 'Issues and projects', triggers_count: 2, connected: false, polished: true },
      ];
      return Response.json({ toolkits: apps.filter((a) => a.name.toLowerCase().includes(q.toLowerCase())), error: null, error_code: null });
    }
    return inner(input, init);
  }) as typeof fetch;
});

const typeKey = async (text: string) => {
  const el = $<HTMLInputElement>('[data-super-key-input]');
  expect(el).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text);
    el!.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const keyPosts = () => server.calls.filter((c) => c.path === inboxUrl('/super/sources/composio/key')).map((c) => c.body);

test.skipIf(!hasDom)('no key: More apps takes one in a password field; saved, the apps appear in the same dialog and the field is gone', async () => {
  adoptSuperOn(true);
  await openNew();
  expect($('[data-super-source="any"]')).toBeNull();
  await click($('[data-super-source="composio-key"]'));
  const input = $<HTMLInputElement>('[data-super-key-input]')!;
  expect(input.type).toBe('password');
  expect($<HTMLButtonElement>('[data-super-key-save]')!.disabled).toBe(true);
  await typeKey(`  ${KEY} `);
  await click($('[data-super-key-save]'));
  await settle(50);
  expect(keyPosts()).toEqual([{ key: KEY }]);
  expect($('[data-super-key-input]')).toBeNull();
  expect($('[data-super-source="composio-key"]')).toBeNull();
  expect($('[data-super-source="app:pagerduty"]')).not.toBeNull();
  expect($('[data-super-source="any"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain(KEY);
});

test.skipIf(!hasDom)('a key Composio refuses says so and the field stays', async () => {
  adoptSuperOn(true);
  refuse = true;
  await openNew();
  await click($('[data-super-source="composio-key"]'));
  await typeKey(KEY);
  await click($('[data-super-key-save]'));
  await settle(50);
  expect($('[data-super-key] [role="alert"]')?.textContent).toBe(W.composioKeyRefused);
  expect($<HTMLInputElement>('[data-super-key-input]')!.value).toBe('');
  expect($('[data-super-source="any"]')).toBeNull();
});

test.skipIf(!hasDom)('a saved key over its limit: the card says why; Cancel goes back to it; a failed save clears the field; Remove brings plain More apps', async () => {
  adoptSuperOn(true);
  saved = KEY;
  overLimit = true;
  await openNew();
  expect($('[data-super-source="any"]')).toBeNull();
  expect($('[data-super-key-note]')?.textContent).toBe(OVER);
  await click($('[data-super-source="composio-key"]'));
  expect($('[data-super-key] label')?.textContent).toBe(W.composioKey);
  await click($('[data-super-key-cancel]'));
  expect($('[data-super-key-input]')).toBeNull();
  expect($('[data-super-source="composio-key"]')).not.toBeNull();

  await click($('[data-super-source="composio-key"]'));
  fail = true;
  await typeKey(KEY);
  await click($('[data-super-key-save]'));
  await settle(50);
  expect($<HTMLInputElement>('[data-super-key-input]')!.value).toBe('');
  expect($('[data-super-key] [role="alert"]')).not.toBeNull();

  fail = false;
  await click($('[data-super-key-remove]'));
  await settle(50);
  expect(keyPosts().at(-1)).toEqual({ key: null });
  expect($('[data-super-key-note]')).toBeNull();
  expect($('[data-super-source="composio-key"]')).not.toBeNull();
});

test.skipIf(!hasDom)('Any app finds an app with no triggers and lands on a check every 10 minutes; Remove Composio key brings More apps back', async () => {
  adoptSuperOn(true);
  saved = KEY;
  await openNew();
  await click($('[data-super-source="any"]'));
  const search = $<HTMLInputElement>('[data-super-app-search]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'pager');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle(300);
  expect($$('[data-super-source^="app:"]').map((el) => el.getAttribute('data-super-source'))).toEqual(['app:pagerduty']);

  await click($('[data-super-source="app:pagerduty"]'));
  await settle();
  expect($('[data-super-value="listen"]')?.textContent).toBe(W.checkEvery(10));
  await click($('[data-super-value="listen"]'));
  expect($$('[data-super-reason]')).toHaveLength(0);
  expect($$('[data-super-every]').length).toBe(4);

  // Back to the search, then the key goes: More apps is offered again.
  await click($('[data-super-every="10"]'));
  await click($('[data-super-back]'));
  await click($('[data-super-key-remove]'));
  await settle(50);
  expect(keyPosts()).toEqual([{ key: null }]);
  expect($('[data-super-source="any"]')).toBeNull();
  expect($('[data-super-source="composio-key"]')).not.toBeNull();
});
