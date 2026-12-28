/**
 * New message holds the threads its words mention, by its draft's id (a reply holds them by its thread's). What
 * regresses: a reopened draft's Send gives the agent the bare title, so it can't find the thread; an autosave after an
 * edit drops the mention, or keeps it at its old place (then it no longer stands in the words, and is dropped by the
 * Inbox); and an agent on another computer is told to read a thread that computer cannot reach.
 *
 * The real ComposeDialog over its `transport` seam (no Inbox server), the window's draft saves answered by a stubbed
 * fetch. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { INBOX_THREAD_MENTION_WORDS } from '@plannotator/core/inbox-thread-mention';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { DraftView, StartThreadInput } from './api';
import type { ComposeRequest } from './compose/ComposeDialog';
import { aroundMentions, suggestThreadName, topicWords } from './compose/model';

const hasDom = typeof document !== 'undefined';
const { ComposeDialog } = (hasDom ? await import('./compose/ComposeDialog') : {}) as typeof import('./compose/ComposeDialog');
const { resetReplyMentionsForTests, mentionTarget } = (hasDom ? await import('./threadMentions') : {}) as typeof import('./threadMentions');
const { resetMachineRoutes, setSelfMachine } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');
const { createInboxQueryClient } = (hasDom ? await import('./data/client') : {}) as typeof import('./data/client');
const { inboxKeys } = (hasDom ? await import('./data/keys') : {}) as typeof import('./data/keys');
const catalog = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');

const ROOT = '/Users/me/work/ledger';
const DRAFT = 'drf_01JD5DRAFT0000000000000000';
const THREAD = 'msg_01JD5RATE00000000000000000';
const SELF = 'ibx_01JD5SE1F00000000000000000';
const FAR = 'ibx_01JD5FAR000000000000000000';
const OTHER = 'msg_01JD5CARD00000000000000000';
const MENTION = { thread_id: THREAD, title: 'Rate limit', label: 'Rate limit', at: 5 };

const row = (id: string, name: string, project: string): InboxListRow =>
  ({ thread_id: id, thread_name: name, subject: null, resolved_at: null, project: { id: project === 'ledger' ? 'p1' : `p_${project}`, name: project }, participants: [], author: { kind: 'agent', host: 'claude-code', session: 'ses_1' }, last_at: '2026-12-27T09:00:00.000Z' }) as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let saves: Record<string, unknown>[];
let sent: StartThreadInput[];
let closed: number;
let client: QueryClient;

beforeEach(() => {
  if (!hasDom) return;
  saves = [];
  sent = [];
  closed = 0;
  client = createInboxQueryClient();
  client.setQueryData(inboxKeys.list(), { sections: [{ threads: [row(OTHER, 'Rate card', 'api'), row(THREAD, 'Rate limit', 'ledger')] }] });
  setSelfMachine(SELF);
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (/\/drafts\/[^/?]+$/.test(url) && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      saves.push(body);
      return Response.json({ draft: { ...draftOf(String(body.body)), ...body, updated_at: new Date(Date.UTC(2026, 11, 28, 3, 0, saves.length)).toISOString() } });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  catalog.resetSkillCatalogCache();
  catalog.setSkillCatalogTransport(async () => []);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = savedFetch;
  catalog.resetSkillCatalogTransport();
  catalog.resetSkillCatalogCache();
  resetReplyMentionsForTests();
  resetMachineRoutes();
});

const draftOf = (body: string, over: Partial<DraftView> = {}): DraftView =>
  ({
    v: 1,
    id: DRAFT,
    created_at: '2026-12-28T02:00:00.000Z',
    updated_at: '2026-12-28T02:00:00.000Z',
    body,
    to: { host: 'claude-code', session: 'ses_1', project_root: ROOT, project_name: 'ledger', started_at: null },
    project: { id: 'p1', root: ROOT, name: 'ledger' },
    files: [],
    status: 'live',
    ...over,
  }) as DraftView;

const dialog = () => document.querySelector('dialog[data-compose]') as HTMLDialogElement | null;
const field = () => dialog()!.querySelector<HTMLTextAreaElement>('[data-compose-text] textarea')!;

async function until(check: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

async function open(draft: DraftView | null, request: ComposeRequest = draft ? { draft } : {}) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(
      <QueryClientProvider client={client}>
      <ComposeDialog
        request={request}
        phone={false}
        current={{ id: 'p1', root: ROOT, name: 'ledger' }}
        lastSent={null}
        home="/Users/me"
        onSent={() => {}}
        onSaved={() => {}}
        onDeleted={() => {}}
        onClose={() => (closed += 1)}
        transport={{
          sessions: async () => ({
            serverSession: 's',
            home: '/Users/me',
            projects: [
              {
                project: { id: 'p1', name: 'ledger', root: ROOT },
                sessions: [{ session: 'ses_1', host: 'claude-code', started_at: new Date(Date.now() - 60_000).toISOString(), last_seen_at: new Date().toISOString(), busy: false, idle_since: null, last_thread: null }],
              },
            ],
          }),
          startThread: async (input: StartThreadInput) => {
            sent.push(input);
            return { thread_id: 't1' };
          },
          drafts: true,
          uploads: false,
        }}
      />
      </QueryClientProvider>,
    );
  });
  await until(() => dialog()?.querySelector('button[data-compose-to]:not([data-loading])') != null, 'To');
}

async function type(value: string) {
  const el = field();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  await act(async () => {
    el.focus();
    setter.call(el, value);
    el.selectionStart = el.selectionEnd = value.length;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const key = (name: string) =>
  act(async () => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  });
const threadRows = () => [...document.querySelectorAll<HTMLElement>('[data-thread-picker] [role="option"]')].map((el) => el.textContent ?? '');

const pressSend = () =>
  act(async () => {
    dialog()!.querySelector<HTMLButtonElement>('[data-compose-send]')!.click();
  });

test.skipIf(!hasDom)("a reopened draft's Send tells the agent which thread its words mean", async () => {
  await open(draftOf('Read Rate limit, then start.', { mentions: [MENTION] }));
  await pressSend();
  await until(() => sent.length === 1, 'the Send');
  expect(sent[0]!.body).toContain(`Read ${INBOX_THREAD_MENTION_WORDS.inline(1, THREAD)}, then start.`);
  expect(sent[0]!.body).toContain(INBOX_THREAD_MENTION_WORDS.read(THREAD));
});

test.skipIf(!hasDom)('/ship at the head of the words leaves the mention standing', async () => {
  await open(draftOf('/ship Read Rate limit, then start. ', { mentions: [{ ...MENTION, at: 11 }] }));
  await pressSend();
  await until(() => sent.length === 1, 'the Send');
  expect(sent[0]).toMatchObject({ ship_it: true });
  expect(sent[0]!.body.startsWith(`Read ${INBOX_THREAD_MENTION_WORDS.inline(1, THREAD)}`)).toBe(true);
});

test.skipIf(!hasDom)('typed on, the draft keeps the mention where its words stand now; its words taken out, it keeps none', async () => {
  await open(draftOf('Read Rate limit', { mentions: [MENTION] }));
  await type('First read Rate limit');
  await until(() => saves.length === 1, 'the save', 2500);
  expect(saves[0]).toMatchObject({ body: 'First read Rate limit', mentions: [{ ...MENTION, at: 11 }] });
  await type('First read the code');
  await until(() => saves.length === 2, 'the second save', 2500);
  expect(saves[1]!.mentions).toEqual([]);
});

test.skipIf(!hasDom)('a thread on a computer this one is not linked to: the agent is told it has the title only', async () => {
  await open(draftOf('Read Rate limit', { mentions: [{ ...MENTION, machine: FAR }] }));
  await pressSend();
  await until(() => sent.length === 1, 'the Send');
  expect(sent[0]!.body).toContain(INBOX_THREAD_MENTION_WORDS.unreadable);
});

test.skipIf(!hasDom)('[[ lists the threads that match, those of the project of the agent in To first; a pick is a mention, and Escape closes only the list', async () => {
  await open(draftOf('Look at '));
  await type('Look at [[rate');
  await until(() => threadRows().length === 2, 'the thread list');
  expect(threadRows()[0]).toContain('Rate limit');
  await key('Escape');
  expect(threadRows()).toHaveLength(0);
  expect(closed).toBe(0);
  await type('Look at ');
  await type('Look at [[rate l');
  await until(() => threadRows().length === 1, 'the list again');
  await key('ArrowDown');
  await key('Enter');
  expect(field().value.trimEnd()).toBe('Look at Rate limit');
  expect(dialog()!.querySelector(`[data-skill-ref-token="ib-mention:${THREAD}"]`)).not.toBeNull();
  await pressSend();
  await until(() => sent.length === 1, 'the Send');
  expect(sent[0]!.body).toContain(INBOX_THREAD_MENTION_WORDS.inline(1, THREAD));
});

test.skipIf(!hasDom)('a mentioned thread the agent in To cannot open is said under the words', async () => {
  await open(draftOf('Read Rate limit', { mentions: [{ ...MENTION, machine: FAR }] }));
  expect(dialog()!.querySelector('[data-mention-unreadable]')?.textContent).toContain('Rate limit');
});

test.skipIf(!hasDom)("writing in New message never becomes the reply a phone's Mention in reply goes to", async () => {
  await open(draftOf('Read Rate limit', { mentions: [MENTION] }));
  await type('Read Rate limit now');
  expect(mentionTarget(true, () => true)).toBeNull();
});

test.skipIf(!hasDom)('opened from the row menu, the message starts with the threads mentioned, each named with its project when that is another one', async () => {
  await open(null, { session: 'ses_1', mentions: [{ id: THREAD, title: 'Rate limit', project: 'ledger' }, { id: OTHER, title: 'Rate card', project: 'api' }] });
  expect(field().value.trimEnd()).toBe('Rate limit, Rate card · api');
  await type(`${field().value}say the same thing twice`);
  await pressSend();
  await until(() => sent.length === 1, 'the Send');
  expect(sent[0]!.body.startsWith(`${INBOX_THREAD_MENTION_WORDS.inline(1, THREAD)}, ${INBOX_THREAD_MENTION_WORDS.inline(2, OTHER)} say the same thing twice`)).toBe(true);
});

test.skipIf(!hasDom)('a new thread is never named after a thread its words mention', async () => {
  await open(draftOf('Do for billing what Rate limit did', { mentions: [{ ...MENTION, at: 20 }] }));
  await pressSend();
  await until(() => sent.length === 1, 'the Send');
  expect(sent[0]).toMatchObject({ thread_name: 'Billing', thread_name_auto: true });
  expect(suggestThreadName(topicWords('Continue Rate limit', [{ ...MENTION, at: 9 }]))).toBe('Continue');
  // A title's `'s` goes with it.
  expect(topicWords("Fix Rate limit’s retry loop", [{ ...MENTION, at: 4 }])).toBe('Fix , retry loop');
});

test.skipIf(!hasDom)('opened from the row menu and closed again, nothing is kept until something is written', async () => {
  const mentions = [{ id: THREAD, title: 'Rate limit', project: 'ledger' }];
  await open(null, { mentions });
  expect(field().value).toBe('Rate limit ');
  await act(async () => void window.dispatchEvent(new Event('pagehide')));
  expect(saves).toEqual([]);
  await type('Rate limit applies here too');
  await act(async () => void window.dispatchEvent(new Event('pagehide')));
  await until(() => saves.length > 0, 'the draft save');
  expect(saves.at(-1)).toMatchObject({ body: 'Rate limit applies here too', mentions: [{ thread_id: THREAD, at: 0 }] });
});

test.skipIf(!hasDom)('/ship picked from the list leaves the mention standing', async () => {
  await open(draftOf('Read Rate limit, then start.', { mentions: [MENTION] }));
  await type('Read Rate limit, then start. /shi');
  await until(() => [...document.querySelectorAll('[role="option"]')].some((el) => el.textContent?.includes('ship')), 'the / list');
  for (const key of ['ArrowDown', 'Enter']) await act(async () => void field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  await until(() => field().value.startsWith('/ship Read'), '/ship at the head');
  await pressSend();
  await until(() => sent.length === 1, 'the Send');
  expect(sent[0]!.body).toContain(INBOX_THREAD_MENTION_WORDS.inline(1, THREAD));
});

test('the Swarm badge pressed off takes /swarm out of the words, never out of a mentioned title', () => {
  const title = 'Polish the /swarm badge';
  const cut = (words: string) => words.replaceAll(' /swarm', '');
  expect(aroundMentions(`Read ${title} first /swarm`, [{ thread_id: THREAD, title, label: title, at: 5 }], cut)).toBe(`Read ${title} first`);
});
