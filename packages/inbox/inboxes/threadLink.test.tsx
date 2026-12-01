/**
 * Multiple Inboxes: a link to a thread (`#thread=<id>`) that is in another Inbox switches the window to that Inbox,
 * every time it is opened, not only the first: the person may switch back in between (which closes the thread) and
 * follow the same link again.
 *
 * The failure this catches: the second time the link is followed, the window stays in the Inbox it shows and the
 * thread opens over a list it is not in.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useCallback } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_FIRST_ID } from '@plannotator/core/inbox-inboxes';

const hasDom = typeof document !== 'undefined';
const current = (hasDom ? await import('./current') : {}) as typeof import('./current');
const { useInboxWindow } = (hasDom ? await import('./useInboxWindow') : {}) as typeof import('./useInboxWindow');
const api = (hasDom ? await import('../api') : {}) as typeof import('../api');

const HOME = 'box_01M8PV5Z31XYPWTBAVWNMJYG2W';
const THREAD = 'msg_01M8PV5Z31H3K1Z5NW7696ZYG1';

let root: Root | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://inbox.test');
    if (url.pathname === '/api/inbox/inboxes' && url.searchParams.get('thread') === THREAD) return Response.json({ inboxes: [], thread_inbox: HOME });
    return Response.json({ ok: true });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  if (root) act(() => root!.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = savedFetch;
  current.setInboxesOn(false);
  api.resetListReads();
});

async function settle() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2));
    });
  }
}

function Window({ thread }: { thread: string | null }) {
  const refreshList = useCallback(() => undefined, []);
  useInboxWindow(refreshList, thread, true);
  return null;
}

test.skipIf(!hasDom)("a link to a thread in another Inbox switches there each time it is followed, after the person switched back between", async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Window thread={THREAD} />));
  await settle();
  expect(current.currentInbox()).toBe(HOME);

  // The person switches back to the first Inbox, which closes the thread (App's route loses it).
  act(() => current.switchInbox(INBOX_FIRST_ID));
  act(() => root!.render(<Window thread={null} />));
  await settle();
  expect(current.currentInbox()).toBe(INBOX_FIRST_ID);

  // The same link again.
  act(() => root!.render(<Window thread={THREAD} />));
  await settle();
  expect(current.currentInbox()).toBe(HOME);
});
