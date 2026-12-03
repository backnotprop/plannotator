/**
 * Profile hover cards in an Inbox message (ui profileLinkCards, through the ref card providers seam): a link to a
 * person or an organisation on GitHub opens their card once the pointer rests on it, drawing the message asks
 * nothing, and a link whose answer is no card (a name nobody has) shows nothing at all: no loading card, no failure
 * card, the link as it was. The transport is a stub (the window's is the Inbox's `/api/inbox/ref`).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ForgeRefCardResult } from '@plannotator/core/forge-ref-card';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
// Viewer pulls in web-highlighter, which reads `window` at module-eval time.
const { MessageBody } = (hasDom ? await import('./components/Thread') : { MessageBody: null }) as typeof import('./components/Thread');
const { setRefCardTransport } = (hasDom ? await import('@plannotator/ui/utils/refCard') : {}) as typeof import('@plannotator/ui/utils/refCard');
const { registerRefCardProvider } = (hasDom ? await import('@plannotator/ui/utils/refCardProviders') : {}) as typeof import('@plannotator/ui/utils/refCardProviders');
const { profileLinkCardProvider } = (hasDom ? await import('@plannotator/ui/utils/profileLinkCards') : {}) as typeof import('@plannotator/ui/utils/profileLinkCards');
const { xProfileCardProvider } = (hasDom ? await import('@plannotator/ui/utils/xProfileCards') : {}) as typeof import('@plannotator/ui/utils/xProfileCards');

const PERSON = 'https://github.com/charlie-dunn';
const ORG = 'https://github.com/harbor-labs';
const NOBODY = 'https://github.com/nobody-here';

const card = (data: Record<string, unknown>): ForgeRefCardResult =>
  ({ ok: true, fetchedAt: 0, data: { platform: 'profile', forge: 'github', avatarUrl: null, bio: '', company: '', location: '', followers: null, ...data } }) as unknown as ForgeRefCardResult;
const ANSWERS: Record<string, ForgeRefCardResult> = {
  [PERSON]: card({ kind: 'user', login: 'charlie-dunn', name: 'Charlie Dunn', title: 'Charlie Dunn', url: PERSON, bio: 'Builds harbors.', location: 'Lisbon', followers: 1204 }),
  [ORG]: card({ kind: 'org', login: 'harbor-labs', name: 'Harbor Labs', title: 'Harbor Labs', url: ORG, bio: 'Docks for docs.' }),
  [NOBODY]: { ok: false, error: 'not_found', fetchedAt: 0 },
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let asked: string[] = [];
let fetched: string[] = [];
let undo: (() => void)[] = [];

beforeEach(() => {
  if (!hasDom) return;
  asked = [];
  fetched = [];
  setRefCardTransport(async (href) => {
    asked.push(href);
    return ANSWERS[href] ?? null;
  });
  // Any request the page makes at all (an X card must make none).
  const savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    fetched.push(String(input));
    return Response.json({});
  }) as typeof fetch;
  undo = [registerRefCardProvider(profileLinkCardProvider), registerRefCardProvider(xProfileCardProvider), () => setRefCardTransport(null), () => (globalThis.fetch = savedFetch)];
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (const step of undo.splice(0)) step();
});

async function settle(ms = 0) {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, ms));
    });
  }
}

async function render(body: string, agentHost = 'claude-code') {
  host = document.createElement('div');
  document.body.appendChild(host);
  const message = { id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ', thread_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ', project_id: 'prj_01K7ZZZZZZZZZZZZZZZZZZZZZZ', author: { kind: 'agent', host: agentHost, session: 'ses_1', name: 'Claude Code' }, body, attachments: [], questions: [] } as unknown as InboxMessageWire;
  await act(async () => {
    root = createRoot(host!);
    root.render(<MessageBody message={message} projectRoot="/work/harbor" repo={{ display: 'harbor-labs/harbor', host: 'github.com' }} onOpenAttachment={() => {}} readOnly answers={new Map()} onPick={() => {}} footerFor={() => null} />);
  });
  await settle();
}

async function hover(href: string) {
  const link = host!.querySelector<HTMLAnchorElement>(`a[href="${href}"]`);
  if (!link) throw new Error(`the message has no link to ${href}`);
  await act(async () => {
    link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
  });
  await settle(100);
}

const BODY = `Ask [Charlie](${PERSON}) or the ${ORG} folks; ${NOBODY} never answered.`;

test.skipIf(!hasDom)('drawing a message with profile links asks nothing', async () => {
  await render(BODY);
  expect(host!.querySelector(`a[href="${PERSON}"]`)).not.toBeNull();
  await settle(100);
  expect(asked).toEqual([]);
  expect(document.querySelector('[data-ref-card]')).toBeNull();
});

test.skipIf(!hasDom)("resting on a person's link opens their card with Open on GitHub", async () => {
  await render(BODY);
  await hover(PERSON);
  expect(asked).toEqual([PERSON]);
  const shown = document.querySelector<HTMLElement>('[data-ref-card]');
  expect(shown?.getAttribute('aria-label')).toBe('GitHub profile @charlie-dunn: Charlie Dunn');
  expect(shown?.textContent).toContain('Builds harbors.');
  expect(shown?.textContent).toContain('1,204 followers');
  expect(shown?.querySelector<HTMLAnchorElement>('[data-ref-card-open]')?.getAttribute('href')).toBe(PERSON);
});

test.skipIf(!hasDom)("an organisation's card says so", async () => {
  await render(BODY);
  await hover(ORG);
  expect(document.querySelector('[data-ref-card-profile="org"]')?.textContent).toContain('Organization');
});

test.skipIf(!hasDom)('a name nobody has opens nothing, not even a loading card', async () => {
  await render(BODY);
  const link = host!.querySelector<HTMLAnchorElement>(`a[href="${NOBODY}"]`)!;
  await act(async () => {
    link.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
  });
  // Past the open delay, before and after the answer: never a card.
  for (let i = 0; i < 8; i += 1) {
    await settle(60);
    expect(document.querySelector('[data-ref-card]')).toBeNull();
  }
  expect(asked).toEqual([NOBODY]);
});

test.skipIf(!hasDom)("resting on an X profile link opens X's small card and asks nothing at all", async () => {
  const X = 'https://x.com/harbor_pete';
  await render(`Posted by ${X} and https://x.com/harbor_pete/status/2093419561077154287 today.`);
  fetched = [];
  await hover(X);
  const shown = document.querySelector<HTMLElement>('[data-ref-card]');
  expect(shown?.querySelector('[data-ref-card-x]')).not.toBeNull();
  expect(shown?.getAttribute('aria-label')).toBe('X profile: @harbor_pete');
  expect(shown?.querySelector('[data-ref-card-title]')?.textContent).toBe('@harbor_pete');
  expect(shown?.querySelector('svg')).not.toBeNull();
  const open = shown?.querySelector<HTMLAnchorElement>('[data-ref-card-open]');
  expect(open?.textContent).toContain('Open on X');
  expect(open?.getAttribute('href')).toBe(X);
  // One row: the button sits beside the handle, with no footer band holding it alone.
  expect(open?.parentElement).toBe(shown!.querySelector('[data-ref-card-title]')!.parentElement);
  expect(shown?.querySelector('[data-ref-card-foot]')).toBeNull();
  // No transport read and no request of any kind.
  expect(asked).toEqual([]);
  expect(fetched).toEqual([]);
});

test.skipIf(!hasDom)('an X post link gets no card', async () => {
  const POST = 'https://x.com/harbor_pete/status/2093419561077154287';
  await render(`See ${POST} today.`);
  await hover(POST);
  expect(document.querySelector('[data-ref-card]')).toBeNull();
  expect(asked).toEqual([]);
});

test.skipIf(!hasDom)("Grok Bot's bare @name links to X and gets the X card", async () => {
  await render('Worth a look: @quill_jo posted it.', 'cloud-grok');
  await hover('https://x.com/quill_jo');
  expect(document.querySelector('[data-ref-card] [data-ref-card-title]')?.textContent).toBe('@quill_jo');
  expect(asked).toEqual([]);
});
