/**
 * An agent's link to another thread, drawn as that thread (threadRefs/ThreadRef.tsx): a chip in a sentence, a card on a
 * line of its own, in a real MessageBody over the window's own list data.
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

/** Record any reads the message starts, even for threads missing from the list. */
async function render(body: string, client: QueryClient, lookup?: (url: string) => Response) {
  happy().setURL('http://localhost:4000/');
  globalThis.fetch = ((input: RequestInfo | URL) => {
    asked.push(String(input instanceof Request ? input.url : input));
    if (lookup) return Promise.resolve(lookup(asked.at(-1)!));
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
  // Allow any accidental background requests to start.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  return host;
}

/** The window's own origin while a message is drawn (`render` sets the address). */
const origin = () => 'http://localhost:4000';

test.skipIf(!hasDom)('a label survives a rename, while an id picks up the new name and both show live state', async () => {
  const client = createInboxQueryClient();
  putList(client, listOf([waitingRow('Rate limiter rollout'), doneRow]));
  const body = await render(`What I need is in [the plan](${origin()}/#thread=${WAITING}), also ${WAITING}.`, client);
  const chip = body.querySelector<HTMLAnchorElement>(`a[data-tref-chip="${WAITING}"]`);
  expect(chip).not.toBeNull();
  expect(chip!.querySelector('.ib-tref-n')?.textContent).toBe('the plan');
  // A clean thread link: Copy link address gives the thread, nothing of the window's own.
  expect(chip!.getAttribute('href')).toBe(`#thread=${WAITING}`);
  expect(chip!.getAttribute('data-tref-state')).toBe('wait');
  expect(chip!.textContent).toContain('1 question waiting on you');
  expect(body.querySelector('[data-tref-card]')).toBeNull();
  // Nothing was read: the list had it.
  expect(asked).toEqual([]);

  await act(async () => putList(client, listOf([waitingRow('Rate limiter, phase 2'), doneRow])));
  expect([...body.querySelectorAll('.ib-tref-n')].map((el) => el.textContent)).toEqual(['the plan', 'Rate limiter, phase 2']);
});

test.skipIf(!hasDom)('clicking a label or a bare URL in an ordinary message opens that thread with a way back', async () => {
  const { useInboxLinkClicks } = await import('../app/useInboxLinkClicks');
  const { inboxLinkHash } = await import('../links');
  const { routeOf } = await import('../app/route');
  const { writeRoute } = await import('../app/writeRoute');
  function Navigation() {
    useInboxLinkClicks((href) => {
      const hash = inboxLinkHash(href, { origin: location.origin, addresses: [] });
      return hash ? () => writeRoute(routeOf(hash)) : null;
    });
    return null;
  }
  const client = createInboxQueryClient();
  putList(client, listOf([doneRow]));
  const url = `${origin()}/#thread=${DONE}`;
  const body = await render(`[the results](${url})\n\nAlso ${url} here.`, client);
  const previous = window.history.state;
  const listener = createRoot(document.createElement('div'));
  try {
    await act(async () => listener.render(<Navigation />));
    const labels = body.querySelectorAll<HTMLElement>('a .ib-tref-n');
    expect([...labels].map((label) => label.textContent)).toEqual(['the results', 'Fern nightly checks']);
    window.history.replaceState(null, '', `#thread=${MSG}`);
    for (const label of labels) {
      await act(async () => label.click());
      expect(location.hash).toBe(`#thread=${DONE}`);
      await act(async () => window.history.back());
      expect(location.hash).toBe(`#thread=${MSG}`);
    }
  } finally {
    await act(async () => listener.unmount());
    window.history.replaceState(previous, '', origin());
  }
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

test.skipIf(!hasDom)('an unknown id, a message id and a deleted thread stay text without lookups', async () => {
  const client = createInboxQueryClient();
  putList(client, listOf([doneRow]));
  const body = await render(`See ${DONE}, ${GONE}, #thread=${GONE} and ${MSG}. Elsewhere: [Laptop](https://laptop.example.test/#thread=${ELSEWHERE}).`, client);
  expect(body.querySelectorAll('[data-tref-chip]')).toHaveLength(1);
  expect(body.querySelector(`a[href="https://laptop.example.test/#thread=${ELSEWHERE}"]`)?.textContent).toBe('Laptop');
  await act(async () => putList(client, listOf([])));
  expect(body.querySelectorAll('[data-tref-chip]')).toHaveLength(0);
  expect(body.textContent).toContain(`See ${DONE}, ${GONE}, #thread=${GONE} and ${MSG}.`);
  expect(asked).toEqual([]);
});

test.skipIf(!hasDom)('a linked archived worker and a cached archive row resolve without a thread read', async () => {
  const client = createInboxQueryClient();
  const resolved_at = '2026-12-05T12:00:00.000Z';
  putList(client, { ...listOf([]), coordinator_rows: [{ ...doneRow, resolved_at, machine: 'laptop' }] });
  const { inboxKeys } = await import('../data/keys');
  const body = await render(`See ${DONE} and #thread=${WAITING}.`, client);
  expect(body.textContent).toContain(`#thread=${WAITING}`);
  await act(async () => {
    client.setQueryData(inboxKeys.archived(null, true, 20), { threads: [row(WAITING, { resolved_at, thread_name: 'Old rollout' })] });
  });
  expect([...body.querySelectorAll('[data-tref-state="archived"] .ib-tref-n')].map((el) => el.textContent)).toEqual(['Fern nightly checks', 'Old rollout']);
  expect(asked).toEqual([]);
});

test.skipIf(!hasDom)('tailnet and hash links keep labels and message targets, including a cold archive link', async () => {
  const tailnet = 'https://studio.tailnet-0000.ts.net';
  adoptInboxAddresses({ url: 'http://localhost:4000', tailscale: { url: tailnet } });
  try {
    const client = createInboxQueryClient();
    putList(client, listOf([doneRow]));
    const body = await render(`See [the result](${tailnet}/#thread=${DONE}&msg=${MSG}) or [earlier work](#thread=${GONE}).`, client);
    expect(body.querySelector(`a[href="#thread=${DONE}&msg=${MSG}"] .ib-tref-n`)?.textContent).toBe('the result');
    expect(body.querySelector(`a[href="#thread=${GONE}"]`)?.textContent).toBe('earlier work');
    expect(asked).toEqual([]);
  } finally {
    await act(async () => { adoptInboxAddresses(null); });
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

test.skipIf(!hasDom)('message links share the lookup and only found messages become clickable', async () => {
  const { resetMachineRoutes } = await import('../inboxUrl');
  const client = createInboxQueryClient();
  putList(client, listOf([doneRow]));
  try {
    const body = await render(
      `[the decision](#msg=${ELSEWHERE}) and #msg=${ELSEWHERE}, but [gone](#msg=${GONE})`,
      client,
      url => Response.json({ thread_id: url.includes(ELSEWHERE) ? DONE : null, machine: null }),
    );
    expect(asked).toHaveLength(2);
    expect(body.querySelectorAll(`a[href="#thread=${DONE}&msg=${ELSEWHERE}"]`)).toHaveLength(2);
    expect(body.textContent).toContain('the decision');
    expect(body.textContent).toContain('gone');
    expect(body.querySelectorAll('a')).toHaveLength(2);
  } finally {
    act(() => resetMachineRoutes());
  }
});
