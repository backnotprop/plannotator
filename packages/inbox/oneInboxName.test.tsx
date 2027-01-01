/**
 * The only Inbox's name at the top of the sidebar. Regressions: a name the person gave lost for the wordmark (it was given
 * while there were several) or written over by a card left untouched, an emptied one that cannot go back to it, and a
 * rename offered with several Inboxes off.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_FIRST_ID, type InboxDef } from '../shared/inbox/inbox-set';
import { takeInboxes } from './inboxes/current';

const hasDom = typeof document !== 'undefined';
const { SidebarHeading } = (hasDom ? await import('./parts/SidebarHeading') : {}) as typeof import('./parts/SidebarHeading');

const first = (name: string): InboxDef => ({ id: INBOX_FIRST_ID, name, colour: 'violet', created_at: '' });
const home: InboxDef = { id: `box_${'0'.repeat(25)}1`, name: 'Home', colour: 'green', created_at: '' };

let root: Root;
let host: HTMLElement;
let savedFetch: typeof fetch;
let sent: { url: string; name?: string }[] = [];

beforeEach(async () => {
  if (!hasDom) return;
  sent = [];
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { name } = JSON.parse(String(init?.body ?? '{}')) as { name?: string };
    sent.push({ url: new URL(String(input), 'http://127.0.0.1:1').pathname, name });
    return Response.json({ inboxes: [first(name ?? 'Inbox')] });
  }) as typeof fetch;
  host = document.body.appendChild(document.createElement('div'));
  host.className = 'pn-inbox';
  root = createRoot(host);
  await act(async () => root.render(<SidebarHeading logo acts={false} />));
});
afterEach(() => {
  if (!hasDom) return;
  act(() => root.unmount());
  host.remove();
  globalThis.fetch = savedFetch;
  takeInboxes(undefined);
});

const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 60))));
const heading = () => host.querySelector('.ib-brand-name')?.textContent;
const field = () => document.querySelector<HTMLInputElement>('[data-ibx-card] input')!;
const enter = async () => {
  await act(async () => void field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle();
};
async function openCard(): Promise<void> {
  await act(async () => host.querySelector<HTMLElement>('.ib-ibx-one')!.click());
  await settle();
}
async function rename(to: string): Promise<void> {
  await openCard();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), to);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
  await enter();
}

test.skipIf(!hasDom)('a name given while there were several stays when the others go, and an emptied one is the wordmark again', async () => {
  act(() => takeInboxes([first('Work'), home]));
  act(() => takeInboxes([first('Work')]));
  expect(heading()).toBe('Work');
  await rename('');
  expect(sent.at(-1)).toEqual({ url: `/api/inbox/inboxes/${INBOX_FIRST_ID}`, name: 'Inbox' });
  expect(heading()).toBe('PlannotatorInbox');
  await rename('Ramos HQ');
  expect(heading()).toBe('Ramos HQ');

  const before = sent.length;
  await openCard();
  act(() => takeInboxes([first('Named on the laptop')]));
  await enter();
  expect(sent).toHaveLength(before);
  expect(heading()).toBe('Named on the laptop');
});

test.skipIf(!hasDom)('with several Inboxes off the wordmark is no button', () => {
  expect(heading()).toBe('PlannotatorInbox');
  expect(host.querySelector('button')).toBeNull();
});
