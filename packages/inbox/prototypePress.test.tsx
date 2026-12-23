/**
 * "Try prototype" in a thread never ends in nothing (DOM_TESTS=1). The tab draws from the question the card parsed;
 * the window used to look the question up again by key in the stored records, so a record under another key (or
 * none) left the press doing nothing at all. The window now draws the question the tab drew; picking still needs
 * the stored question, so without one the window opens read-only.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import { parseInboxQuestionBlocks } from '@plannotator/core/inbox-questions';
import { INBOX_DEBUG_ON_HEADER, INBOX_DEBUG_PATH } from '../shared/inbox/debug-log';
import { learnDebugLog } from './debugLog';
import { chooseOption } from './thread/pictureChoices';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('./components/Thread') : {}) as typeof import('./components/Thread');
// The window is a part loaded on the press; loaded here so the press draws it within the test's wait.
if (hasDom) await import('./components/PrototypeWindow');

let root: Root | null = null;
let host: HTMLElement | null = null;
const restores: (() => void)[] = [];

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (const restore of restores.splice(0).reverse()) restore();
});

const PROJECT: InboxProject = { id: 'prj_01M4H6G73M9H3Z32T859E72DPZ', key: 'layout-abcdef', name: 'layout', root: '/work/layout', created_at: '2026-12-22T10:00:00.000Z' };
const ID = 'msg_01M4H6G73M9H3Z32T859E72DPY';
const BODY = [
  'Here is the layout choice.',
  '',
  ':::question',
  'Which layout for the page?',
  '',
  '- [ ] A · Wide — the wide layout',
  '  Prototype: https://example.com',
  '- [ ] B · Narrow — the narrow layout',
  '',
  'Recommended: A · Wide',
  ':::',
].join('\n');

const stored = (key: string) => ({
  key,
  position: 0,
  kind: 'single',
  prompt: 'Which layout for the page?',
  context: null,
  recommendation: 'A · Wide',
  suggested_text: null,
  stopped: null,
  holds_up: [],
  asked_by_agent_id: null,
  orphaned: false,
  state: 'open',
  answer: null,
  revision: 0,
  sent_revision: 0,
  picked_by: null,
  picked_at: null,
  sent_reply_id: null,
  message_id: ID,
  superseded_by: null,
  choices: [
    { label: 'A · Wide', description: 'the wide layout', recommended: true, settled: false, prototype: { target: 'https://example.com' } },
    { label: 'B · Narrow', description: 'the narrow layout', recommended: false, settled: false },
  ],
});

function thread(questions: unknown[] | undefined): InboxThread {
  const message = {
    id: ID,
    project_id: PROJECT.id,
    thread_id: ID,
    reply_to: null,
    author: { kind: 'agent', host: 'claude-code', session: 'ses_a', name: null },
    subject: 'Layout',
    body: BODY,
    created_at: '2026-12-22T10:41:00.000Z',
    resolved_at: null,
    idempotency_key: null,
    live_sites: [{ id: 'liv_00000000000000aa', url: 'https://example.com/', web: true, framed: false, opened_by: 'agent', opened_at: '2026-12-22T10:41:00.000Z' }],
    ...(questions ? { questions } : {}),
  } as unknown as InboxMessageWire;
  return { thread_id: ID, project: PROJECT, subject: 'Layout', thread_name: null, resolved_at: null, messages: [message] };
}

const picksSent: string[] = [];

function stubFetch(debug: boolean) {
  const saved = globalThis.fetch;
  picksSent.length = 0;
  // While recording, every answer carries the debug mark: a good answer without it ends the recording.
  const headers: Record<string, string> = debug ? { [INBOX_DEBUG_ON_HEADER]: '1' } : {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (path.includes('/picks') && init?.method === 'POST') picksSent.push(String(init.body));
    if (path.includes(INBOX_DEBUG_PATH)) return new Response('', { status: 503, headers });
    if (path.includes('/attachments') && !path.includes('/attachments/')) return Response.json({ serverSession: 's', attachments: [], annotations: [] }, { headers });
    if (path.includes('/sessions')) return Response.json({ serverSession: 's', home: '/home/me', project: PROJECT, sessions: [] }, { headers });
    return Response.json({}, { headers });
  }) as typeof fetch;
  restores.push(() => {
    globalThis.fetch = saved;
  });
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
};

const BUFFER = 'plannotator-inbox-debug-buffer';
const notes = () => (JSON.parse(window.localStorage.getItem(BUFFER) ?? '[]') as Record<string, unknown>[]).filter((r) => r.ev === 'prototype_unmatched');

async function pressTab(questions: unknown[] | undefined, debug = false) {
  stubFetch(debug);
  if (debug) {
    learnDebugLog(new Response('{}', { status: 200, headers: { [INBOX_DEBUG_ON_HEADER]: '1' } }));
    restores.push(() => {
      learnDebugLog(new Response('{}', { status: 200 }));
      window.localStorage.removeItem(BUFFER);
    });
  }
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<ThreadPane thread={thread(questions)} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} />));
  await settle();
  const tab = host.querySelector<HTMLButtonElement>('button[data-try-prototype]');
  expect(tab).not.toBeNull();
  await act(async () => tab!.click());
  for (let i = 0; i < 100 && !document.querySelector('[data-prototype-window]'); i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  return document.querySelector<HTMLElement>('[data-prototype-window]');
}

test.skipIf(!hasDom)('a question stored under another key than its text gives: the press opens the outside site with its name and Open in a new tab, read-only', async () => {
  const window = await pressTab([stored('q-b4f9543b')], true);
  expect(window).not.toBeNull();
  expect(window!.getAttribute('data-prototype-kind')).toBe('web');
  expect(window!.querySelector('[data-prototype-url]')!.textContent).toContain('example.com');
  expect(window!.querySelector('[data-prototype-open]')!.getAttribute('href')).toBe('https://example.com/');
  expect(window!.querySelector('[data-prototype-pick]')).toBeNull();
  // The mismatch is noted once, by keys alone: never the question's words.
  for (let i = 0; i < 20 && notes().length === 0; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  const [note, ...more] = notes();
  expect(more).toEqual([]);
  expect(note).toMatchObject({ key: parseInboxQuestionBlocks(BODY)[0]!.key, stored: ['q-b4f9543b'] });
  expect(JSON.stringify(note)).not.toContain('layout');
});

test.skipIf(!hasDom)('a message with no stored questions: the press still opens the window', async () => {
  const window = await pressTab(undefined);
  expect(window).not.toBeNull();
  expect(window!.getAttribute('data-prototype-kind')).toBe('web');
});

const withoutPages = (relabel: (label: string) => string = (label) => label) => {
  const bare = stored(parseInboxQuestionBlocks(BODY)[0]!.key);
  bare.choices = bare.choices.map(({ prototype: _prototype, ...choice }) => ({ ...choice, label: relabel(choice.label) }));
  return bare;
};
const settlePick = async () => {
  for (let i = 0; i < 25 && picksSent.length === 0; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
};

test.skipIf(!hasDom)('a stored question without the prototype lines: the window draws the tab\'s pages, and Pick saves the stored choice', async () => {
  const window = await pressTab([withoutPages()]);
  expect(window).not.toBeNull();
  expect(window!.getAttribute('data-prototype-kind')).toBe('web');
  const pick = window!.querySelector<HTMLButtonElement>('[data-prototype-pick]');
  expect(pick).not.toBeNull();
  await act(async () => pick!.click());
  await settlePick();
  expect(picksSent.join()).toContain('"selected":["A · Wide"]');
});

test.skipIf(!hasDom)('a stored question whose choice is worded differently: that option has no Pick, and nothing is saved', async () => {
  const window = await pressTab([withoutPages((label) => `${label} page`)]);
  expect(window).not.toBeNull();
  expect(window!.getAttribute('data-prototype-kind')).toBe('web');
  expect(window!.querySelector('[data-prototype-pick]')).toBeNull();
  await settlePick();
  expect(picksSent).toEqual([]);
  // The save itself refuses it too, for any other way in (Decide's window, a later control).
  const relabeled = withoutPages((label) => `${label} page`);
  expect(chooseOption(thread([relabeled]).messages[0]!, relabeled as never, undefined, 'A · Wide')).toBeNull();
  expect(chooseOption(thread([relabeled]).messages[0]!, relabeled as never, undefined, 'A · Wide page')?.selected).toEqual(['A · Wide page']);
});

test.skipIf(!hasDom)('a question stored under its own key: the window opens with Pick', async () => {
  const window = await pressTab([stored(parseInboxQuestionBlocks(BODY)[0]!.key)]);
  expect(window).not.toBeNull();
  expect(window!.querySelector('[data-prototype-pick]')).not.toBeNull();
});
