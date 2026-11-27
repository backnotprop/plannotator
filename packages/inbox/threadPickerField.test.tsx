/**
 * The `[[` thread picker in the reply box, as the person uses it (issue #4102). What regresses: a row picked before it
 * was arrowed onto (Enter must keep its meaning), a pick that leaves the typed `[[query` in the words or puts in words
 * instead of the thread mention a drag puts in, the thread being replied in offered, an archived thread not offered
 * or not painted grey, Escape not closing the list, and the list opening where it must not (`[[1`, `a[[b`).
 *
 * Happy-dom lays nothing out; the list's placement is FloatingSkillMenu's, as for the `#` and `@` lists.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { InboxComposerField } = (hasDom ? await import('./components/ComposerField') : {}) as typeof import('./components/ComposerField');
const { resetReplyMentionsForTests } = (hasDom ? await import('./threadMentions') : {}) as typeof import('./threadMentions');
const { createInboxQueryClient } = (hasDom ? await import('./data/client') : {}) as typeof import('./data/client');
const { inboxKeys } = (hasDom ? await import('./data/keys') : {}) as typeof import('./data/keys');

const idOf = (seed: string) => `msg_${seed.padEnd(26, '0')}`;
const HERE = idOf('01JD5HERE');
const RATE = idOf('01JD5RATE');
const RATES_API = idOf('01JD5RAPI');
const COOKIE = idOf('01JD5C00K1E');

const row = (id: string, name: string, project: string, over: Partial<InboxListRow> = {}): InboxListRow =>
  ({
    thread_id: id,
    thread_name: name,
    subject: null,
    resolved_at: null,
    project: { id: `prj_${project}`, name: project },
    project_id: `prj_${project}`,
    participants: [],
    author: { kind: 'agent', host: 'claude-code', session: 'ses_1' },
    last_at: '2026-11-27T09:00:00.000Z',
    ...over,
  }) as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
let words = '';
let client: QueryClient;
let archivedReads = 0;

beforeEach(() => {
  realFetch = globalThis.fetch;
  archivedReads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/threads/archived')) {
      archivedReads++;
      return Response.json({ serverSession: 's', cursor: 1, threads: [row(COOKIE, 'Cookie domains in staging', 'web', { resolved_at: '2026-11-20T09:00:00.000Z' })], total: 1, offset: 0, limit: 200, projects: [] });
    }
    // The field asks for the skills list when it mounts: none here.
    return Response.json({ skills: [] });
  }) as unknown as typeof fetch;
  client = createInboxQueryClient();
  client.setQueryData(inboxKeys.list(), {
    sections: [{ threads: [row(HERE, 'Retry worker', 'web'), row(RATE, 'Rate limit for the public API', 'web'), row(RATES_API, 'Rate card for the API', 'api')] }],
  });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  resetReplyMentionsForTests();
});

function Box() {
  const [value, setValue] = useState('');
  words = value;
  return (
    <QueryClientProvider client={client}>
      <div className="pn-inbox">
        <div className="ib-rbox">
          <InboxComposerField value={value} onChange={setValue} placeholder="Write a reply" ariaLabel="Reply" destination="your reply" mentionThread={HERE} textareaRef={{ current: null }} />
        </div>
      </div>
    </QueryClientProvider>
  );
}

function draw() {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Box />));
}

const field = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
const list = () => document.querySelector<HTMLElement>('[data-thread-picker]');
const titles = () => [...document.querySelectorAll('[data-thread-pick]')].map((o) => o.querySelector('[data-thread-pick-part="title"]')?.textContent);
const tokens = () => [...document.querySelectorAll('[data-skill-ref-token^="ib-mention"]')].map((t) => [t.getAttribute('data-skill-ref-token'), t.textContent]);

/** The person's typing: the field's words become `text`, the caret at their end. */
async function type(text: string) {
  await act(async () => {
    const el = field();
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
    el.setSelectionRange(text.length, text.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
  });
}

function key(name: string): boolean {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true });
  act(() => void field().dispatchEvent(event));
  return event.defaultPrevented;
}

describe.skipIf(!hasDom)('the [[ thread picker', () => {
  test('`[[` and letters list the matching threads, this project first, never the thread you reply in; nothing is active, so Enter keeps its meaning', async () => {
    draw();
    await type('Same as [[rate');
    expect(list()).not.toBeNull();
    expect(titles()).toEqual(['Rate limit for the public API', 'Rate card for the API']);
    expect([...document.querySelectorAll('[data-thread-pick-heading]')].map((h) => h.textContent)).toEqual(['This project', 'Other projects']);
    // The other project's row says where it is.
    expect(document.querySelector(`[data-thread-pick="${RATES_API}"] [data-thread-pick-part="where"]`)?.textContent).toBe('api');
    expect(field().getAttribute('aria-controls')).toBe(list()!.id);
    expect(key('Enter')).toBe(false);
    expect(words).toBe('Same as [[rate');
  });

  test('an arrowed row picked with Enter becomes the thread mention, the typed `[[query` gone', async () => {
    draw();
    await type('Same as [[rate');
    expect(key('ArrowDown')).toBe(true);
    expect(field().getAttribute('aria-activedescendant')).toMatch(/-option-0$/);
    expect(key('Enter')).toBe(true);
    expect(words).toBe('Same as Rate limit for the public API ');
    expect(tokens()).toEqual([[`ib-mention:${RATE}`, 'Rate limit for the public API']]);
    expect(list()).toBeNull();
    // Mentioned once: the next `[[` offers it no more.
    await type(`${words}and [[rate`);
    expect(titles()).toEqual(['Rate card for the API']);
  });

  test('archived threads are offered, marked Archived, and paint grey once picked', async () => {
    draw();
    await type('see [[cook');
    // The archived read answers after the list first opens.
    await act(async () => {
      for (let i = 0; i < 5 && titles().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    });
    expect(archivedReads).toBe(1);
    expect(titles()).toEqual(['Cookie domains in staging']);
    expect(document.querySelector(`[data-thread-pick="${COOKIE}"] [data-thread-pick-part="where"]`)?.textContent).toBe('Archived');
    key('ArrowDown');
    key('Tab');
    expect(tokens()).toEqual([[`ib-mention-archived:${COOKIE}`, 'Cookie domains in staging']]);
  });

  test('Escape closes the list and keeps the words; it opens on no digit, no space and never inside a word', async () => {
    draw();
    await type('see [[rate');
    expect(key('Escape')).toBe(true);
    expect(list()).toBeNull();
    expect(words).toBe('see [[rate');
    for (const text of ['see [[1', 'see [[ rate', 'see a[[rate', 'see [[nothing like it']) {
      await type(text);
      expect(list()).toBeNull();
    }
  });
});
