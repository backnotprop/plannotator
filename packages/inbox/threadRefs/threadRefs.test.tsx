/**
 * An agent's link to another thread, drawn as that thread (threadRefs/ThreadRef.tsx): a chip in a sentence, a card on a
 * line of its own, in a real MessageBody over the window's own list data.
 *
 * What regresses if this fails: a thread link shows as a raw URL or the agent's stale words instead of the thread's
 * current name and state; a rename does not reach the chip; a link that is not a thread's changes; a link alone on its
 * line is not a card; a card grows when the thread arrives late; a thread that is not there breaks the message (or
 * another Inbox's link turns into a dead chip).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { InboxListRow, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { ListModel } from '../api';

const hasDom = typeof document !== 'undefined';
const { MessageBody } = (hasDom ? await import('../parts/MessageBody/MessageBody') : { MessageBody: null }) as typeof import('../parts/MessageBody/MessageBody');
const { createInboxQueryClient } = (hasDom ? await import('../data/client') : { createInboxQueryClient: null }) as typeof import('../data/client');
const { putList } = (hasDom ? await import('../data/queries/list') : { putList: null }) as typeof import('../data/queries/list');
const { adoptInboxAddresses } = (hasDom ? await import('../links') : { adoptInboxAddresses: null }) as typeof import('../links');

const MSG = 'msg_01K7MMMMMMMMMMMMMMMMMMMMMM';
const WAITING = 'msg_01K7AAAAAAAAAAAAAAAAAAAAAA';
const DONE = 'msg_01K7BBBBBBBBBBBBBBBBBBBBBB';
const GONE = 'msg_01K7CCCCCCCCCCCCCCCCCCCCCC';
const ELSEWHERE = 'msg_01K7DDDDDDDDDDDDDDDDDDDDDD';

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
const before = hasDom ? window.location.href : '';
let asked: string[] = [];

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  asked = [];
  if (hasDom) happy().setURL(before);
});

const happy = () => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;

function row(id: string, over: Partial<InboxListRow>): InboxListRow {
  return {
    thread_id: id,
    project_id: 'prj_01K7PPPPPPPPPPPPPPPPPPPPPP',
    project: { id: 'prj_01K7PPPPPPPPPPPPPPPPPPPPPP', name: 'harbor' },
    subject: 'Subject line',
    thread_name: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_1', name: null },
    created_at: '2026-12-05T09:00:00.000Z',
    last_at: '2026-12-05T09:30:00.000Z',
    last_author: 'agent',
    message_count: 2,
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    waiting_on_person: false,
    section: 'quiet',
    unread: false,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
    latest_preview: null,
    ...over,
  } as InboxListRow;
}

function listOf(rows: InboxListRow[]): ListModel {
  return { serverSession: 's', version: 'test', cursor: 1, update: null, notice: null, projects: [], project: null, sections: [{ id: 'waiting', label: 'Waiting on you', threads: rows }] } as unknown as ListModel;
}

const waitingRow = (name: string) => row(WAITING, { thread_name: name, section: 'waiting', questions: { open: 1, picked: 0, stopped: false, holds_up: [], prompt: 'Which window?' }, waiting_on_person: true });
const doneRow = row(DONE, { thread_name: 'Fern nightly checks', project: { id: 'prj_01K7QQQQQQQQQQQQQQQQQQQQQQ', name: 'fern-api' }, latest_preview: 'All 212 routes answered.\nSecond line.' });

/** `answers: false`: a read of a thread never answers (the thread stays looked up). */
async function render(body: string, client: QueryClient, answers = true) {
  happy().setURL('http://localhost:4000/');
  globalThis.fetch = ((input: RequestInfo | URL) => {
    asked.push(String(input instanceof Request ? input.url : input));
    if (!answers) return new Promise<Response>(() => {});
    return Promise.resolve(new Response(JSON.stringify({ error: 'thread_not_found' }), { status: 404, headers: { 'Content-Type': 'application/json' } }));
  }) as typeof fetch;
  const message = { id: MSG, thread_id: MSG, project_id: 'prj_01K7PPPPPPPPPPPPPPPPPPPPPP', author: { kind: 'agent', host: 'claude-code', session: 'ses_2', name: null }, body, attachments: [], questions: [], created_at: '2026-12-05T10:00:00.000Z' } as unknown as InboxMessageWire;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <QueryClientProvider client={client}>
        <MessageBody message={message} projectRoot="/work/harbor" onOpenAttachment={() => {}} readOnly answers={new Map()} onPick={() => {}} footerFor={() => null} />
      </QueryClientProvider>,
    );
  });
  // The one read of a thread the list does not hold.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return host;
}

/** The window's own origin while a message is drawn (`render` sets the address). */
const origin = () => 'http://localhost:4000';

test.skipIf(!hasDom)('a thread link in a sentence is a chip with the thread’s current name and state, and a rename reaches it', async () => {
  const client = createInboxQueryClient();
  putList(client, listOf([waitingRow('Rate limiter rollout'), doneRow]));
  const body = await render(`What I need is in [the old name](${origin()}/#thread=${WAITING}), pick a window there.`, client);
  const chip = body.querySelector<HTMLAnchorElement>(`a[data-tref-chip="${WAITING}"]`);
  expect(chip).not.toBeNull();
  expect(chip!.querySelector('.ib-tref-n')?.textContent).toBe('Rate limiter rollout');
  expect(chip!.textContent).not.toContain('the old name');
  // A clean thread link: Copy link address gives the thread, nothing of the window's own.
  expect(chip!.getAttribute('href')).toBe(`#thread=${WAITING}`);
  expect(chip!.getAttribute('data-tref-state')).toBe('wait');
  expect(chip!.textContent).toContain('1 question waiting on you');
  expect(body.querySelector('[data-tref-card]')).toBeNull();
  // Nothing was read: the list had it.
  expect(asked).toEqual([]);

  await act(async () => putList(client, listOf([waitingRow('Rate limiter, phase 2'), doneRow])));
  expect(body.querySelector(`a[data-tref-chip="${WAITING}"] .ib-tref-n`)?.textContent).toBe('Rate limiter, phase 2');
});

test.skipIf(!hasDom)('a thread link alone on its line is a card: name, project, state and the latest message’s first line', async () => {
  const client = createInboxQueryClient();
  putList(client, listOf([waitingRow('Rate limiter rollout'), doneRow]));
  const body = await render(`The numbers are settled here:\n\n${origin()}/#thread=${DONE}\n\nThanks.`, client);
  const card = body.querySelector<HTMLAnchorElement>(`a[data-tref-card="${DONE}"]`);
  expect(card).not.toBeNull();
  expect(body.querySelector('[data-tref-chip]')).toBeNull();
  expect(card!.getAttribute('href')).toBe(`#thread=${DONE}`);
  expect(card!.querySelector('.ib-tref-cname')?.textContent).toBe('Fern nightly checks');
  expect(card!.querySelector('.ib-tref-cstate')?.textContent).toBe('Done');
  expect(card!.querySelector('.ib-tref-cwhere')?.textContent).toBe('fern-api');
  expect(card!.querySelector('[data-tref-preview]')?.textContent).toBe('All 212 routes answered.');
});

test.skipIf(!hasDom)('a card keeps its second line while its thread is looked up, so nothing moves when it arrives', async () => {
  const client = createInboxQueryClient();
  putList(client, listOf([doneRow]));
  const body = await render(`The plan:\n\n#thread=${WAITING}`, client, false);
  const card = body.querySelector<HTMLAnchorElement>(`a[data-tref-card="${WAITING}"]`);
  expect(card?.getAttribute('data-tref-state')).toBe('looking');
  expect(card!.querySelectorAll('.ib-tref-cl2').length).toBe(1);
});

test.skipIf(!hasDom)('links that are not thread links and code stay as they are', async () => {
  const client = createInboxQueryClient();
  putList(client, listOf([waitingRow('Rate limiter rollout'), doneRow]));
  const text = `Read [the docs](https://example.com/docs) and \`#thread=${WAITING}\` in code.\n\n\`\`\`\n${origin()}/#thread=${DONE}\n\`\`\``;
  const body = await render(text, client);
  const docs = body.querySelector<HTMLAnchorElement>('a[href="https://example.com/docs"]');
  expect(docs?.textContent).toBe('the docs');
  expect(body.querySelector('code')?.textContent).toBe(`#thread=${WAITING}`);
  // A fenced block stays code, the address in it as written.
  expect(body.textContent).toContain(`${origin()}/#thread=${DONE}`);
  expect(body.querySelector('[data-tref-chip], [data-tref-card]')).toBeNull();
});

test.skipIf(!hasDom)('a thread that is not there: one read, then a quiet chip on this Inbox, and another Inbox’s link as written', async () => {
  const client = createInboxQueryClient();
  putList(client, listOf([waitingRow('Rate limiter rollout'), doneRow]));
  const body = await render(`Gone: [the berth plan](#thread=${GONE}), twice: #thread=${GONE}. Elsewhere: [the Laptop thread](https://laptop.example.test/#thread=${ELSEWHERE}).`, client);
  const chips = body.querySelectorAll<HTMLAnchorElement>(`a[data-tref-chip="${GONE}"]`);
  expect(chips.length).toBe(2);
  expect([...chips].map((chip) => chip.getAttribute('data-tref-state'))).toEqual(['missing', 'missing']);
  expect(chips[0]!.textContent).toBe('the berth plan');
  expect(chips[1]!.textContent).toBe('Thread not found');
  // One read per thread, however many links name it.
  expect(asked.filter((url) => url.includes(GONE)).length).toBe(1);
  // Another Inbox's thread this window does not hold: the agent's link, untouched.
  expect(body.querySelector(`[data-tref-chip="${ELSEWHERE}"]`)).toBeNull();
  const elsewhere = body.querySelector<HTMLAnchorElement>(`a[href="https://laptop.example.test/#thread=${ELSEWHERE}"]`);
  expect(elsewhere?.textContent).toBe('the Laptop thread');

  // Drawn again later (another message, the thread opened again): the answer is kept, nothing is read again, and a
  // card for it says so.
  act(() => root?.unmount());
  host?.remove();
  const later = await render(`The plan was here:\n\n#thread=${GONE}`, client);
  const card = later.querySelector<HTMLAnchorElement>(`a[data-tref-card="${GONE}"]`);
  expect(card?.getAttribute('data-tref-state')).toBe('missing');
  expect(card?.querySelector('.ib-tref-cname')?.textContent).toBe('Thread not found');
  expect(asked.filter((url) => url.includes(GONE)).length).toBe(1);
});

test.skipIf(!hasDom)('a thread that leaves the list keeps its chip while it is read again: no grey flash, no width change', async () => {
  const client = createInboxQueryClient();
  putList(client, listOf([waitingRow('Rate limiter rollout'), doneRow]));
  // Reads never answer: the read the chip starts once its thread leaves the list stays pending.
  const body = await render(`See ${origin()}/#thread=${WAITING} first.`, client, false);
  await act(async () => putList(client, listOf([doneRow])));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  expect(asked.filter((url) => url.includes(WAITING)).length).toBe(1);
  const chip = body.querySelector<HTMLAnchorElement>(`a[data-tref-chip="${WAITING}"]`);
  expect(chip?.getAttribute('data-tref-state')).toBe('wait');
  expect(chip?.querySelector('.ib-tref-n')?.textContent).toBe('Rate limiter rollout');
});

test.skipIf(!hasDom)('a missing thread at an address this Inbox advertises is this Inbox’s: a card that says so, not a raw link', async () => {
  const tailnet = 'https://studio.tailnet-0000.ts.net';
  const publicUrl = 'https://inbox.example.test/';
  adoptInboxAddresses({ url: 'http://localhost:4000', tailscale: { url: tailnet }, public_url: publicUrl });
  try {
    const client = createInboxQueryClient();
    putList(client, listOf([doneRow]));
    const body = await render(`The plan was here:\n\n${tailnet}/#thread=${GONE}\n\nAnd: ${publicUrl}#thread=${GONE}.`, client);
    const card = body.querySelector<HTMLAnchorElement>(`a[data-tref-card="${GONE}"]`);
    expect(card?.getAttribute('data-tref-state')).toBe('missing');
    expect(card?.querySelector('.ib-tref-cname')?.textContent).toBe('Thread not found');
    expect(card?.querySelector('.ib-tref-cwhere')?.textContent).toBe('Not in this Inbox');
    expect(body.querySelector(`a[data-tref-chip="${GONE}"]`)?.getAttribute('data-tref-state')).toBe('missing');
  } finally {
    await act(async () => {
      adoptInboxAddresses(null);
      await Promise.resolve();
    });
  }
});

test.skipIf(!hasDom)('a thread link in a table stays the agent’s link, so the table copies what the agent wrote', async () => {
  const client = createInboxQueryClient();
  putList(client, listOf([doneRow]));
  const url = `${origin()}/#thread=${DONE}`;
  const body = await render(`| Thread | Why |\n| --- | --- |\n| ${url} | the checks |`, client);
  expect(body.querySelector('table')).not.toBeNull();
  expect(body.querySelector('[data-tref-chip], [data-tref-card]')).toBeNull();
  expect(body.textContent).not.toContain('threadref=');
  expect(body.querySelector('table')?.textContent).toContain(url);
});

test.skipIf(!hasDom)('a thread whose agent waits on background work says Waiting on its chip, and on what and how long on its card', async () => {
  const client = createInboxQueryClient();
  const building = row(DONE, { thread_name: 'Fern nightly checks', waiting_on: { what: 'Build the site', since: new Date(Date.now() - 8.5 * 60_000).toISOString(), more: 0 } });
  putList(client, listOf([building]));
  const body = await render(`See [it](${origin()}/#thread=${DONE}) first.\n\n${origin()}/#thread=${DONE}\n`, client);
  expect(body.querySelector(`a[data-tref-chip="${DONE}"] .ib-tref-st`)?.getAttribute('data-short')).toBe('Waiting');
  expect(body.querySelector(`a[data-tref-card="${DONE}"] .ib-tref-cstate`)?.textContent).toBe('Waiting on Build the site · 8 min');
});
