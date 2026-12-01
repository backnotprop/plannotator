/**
 * The PR pane's Reply and Escape (app/reviewsEscape.ts over pulls/paneWords.ts). What regresses: words in the open Reply
 * box lost to an Escape; or, once Cancel has shut the box (its words kept for as long as the pane is open), Escape
 * doing nothing with nothing on screen to say why, when a shut box should hold it back no more (the words then go with
 * the pane, as they do by its ×).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxPullLink } from '@plannotator/core/inbox-types';
import { pullsStateOf } from './reviewsTestState';
import { LAST, link, model, STACK_ID, stack } from './pullReviewFixtures';

const hasDom = typeof document !== 'undefined';
const { PullsPage } = (hasDom ? await import('./PullsPage') : {}) as typeof import('./PullsPage');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { paneWordsUnsent } = (hasDom ? await import('./paneWords') : {}) as typeof import('./paneWords');

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
});

const el = <T extends Element = HTMLElement>(selector: string): T => {
  const found = document.querySelector<T>(selector as never);
  if (!found) throw new Error(`${selector} did not render`);
  return found as unknown as T;
};

test.skipIf(!hasDom)('words in the open Reply box keep Escape from closing the pane; Cancelled, the shut box holds Escape back no more', async () => {
  const owned: InboxPullLink = { ...link, via: 'owner', ask: 'guide', agent: { host: 'claude-code', session: 'ses_1', name: null }, guide: null, last: { message_id: LAST, preview: 'Done.', at: '2026-11-03T09:00:00.000Z' } };
  host = document.body.appendChild(document.createElement('div'));
  host.className = 'pn-inbox';
  act(() => {
    root = createRoot(host!);
    root.render(
      <SidebarProvider>
        <PullsPage
          state={pullsStateOf({ ...model, links: { [stack[0]!.key]: owned } })}
          stackId={STACK_ID}
          project={null}
          projects={[]}
          projectNames={new Map()}
          phone={false}
          onNew={() => {}}
          onOpenStack={() => {}}
          filter="all"
          onScope={() => {}}
          onReview={() => {}}
          onOpenThread={() => {}}
          onNewReview={() => {}}
        />
      </SidebarProvider>,
    );
  });
  await act(async () => el('[data-pulls-reply-open]').click());
  const box = el<HTMLTextAreaElement>('[data-pulls-reply] textarea');
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    setValue.call(box, 'Try the retry with 5 tries');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(paneWordsUnsent()).toBe(true);
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[data-pulls-reply] button')].find((b) => b.textContent === 'Cancel')!.click());
  expect(paneWordsUnsent()).toBe(false);
  // Opened again before the pane closes: the words are still there, and hold Escape back again.
  await act(async () => el('[data-pulls-reply-open]').click());
  expect(el<HTMLTextAreaElement>('[data-pulls-reply] textarea').value).toBe('Try the retry with 5 tries');
  expect(paneWordsUnsent()).toBe(true);
});
