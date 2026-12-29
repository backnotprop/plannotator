/**
 * Every field of a list row, unreadable in every way, in one list: the window stays, in each view and in the Archived
 * group. `FULL` holds every field there is (a new one is a type error here until it is added), and each is broken on
 * rows of its own, the fields inside it too. DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { NO_BROWSER } from '../../tests/helpers/no-browser';
import { SERVER_SCRIPT } from '../../tests/helpers/inbox-dom-server-script';
import { readableRow } from './listReadable';

const hasDom = typeof document !== 'undefined';
const load = async () => ({
  ...(await import('react-dom/client')),
  ...(await import('@plannotator/ui/components/RegionBoundary')),
  ...(await import('./App')),
  ...(await import('./api')),
  ...(await import('./listFilter')),
  ...(await import('./listView')),
  ...(await import('./showArchived')),
});
const ui = (hasDom ? await load() : {}) as Awaited<ReturnType<typeof load>>;

type Said = Record<string, unknown>;
const AT = new Date(Date.now() - 3_600_000).toISOString();
const agent = { host: 'claude-code', session: 'ses_a', name: 'Ann' };
const FULL = {
  thread_id: 'msg_full', project_id: 'prj_a', subject: 'Quay plan', thread_name: 'Quay', latest_preview: 'The quay plan is ready', latest_command: 0, subject_line: 'Quay plan for spring',
  author: { kind: 'agent', ...agent }, project: { id: 'prj_a', name: 'harbour' }, created_at: AT, last_at: AT, last_author: 'agent', message_count: 2, resolved_at: null,
  questions: { open: 1, picked: 0, stopped: false, holds_up: ['the release'], prompt: 'Which berth?', actions: 0, approvals: 0, staged: 0 },
  waiting_on_person: true, waiting_since: AT, section: 'waiting', unread: true, unseen: 1, answered_not_sent: false, machine: undefined,
  plan_limit: { state: 'near', plan: 'claude', login: null, window: 'week', used_percent: 80, back_at: AT, at: AT }, ship_it: null, session_ended: false,
  unsent: { reply_at: null, picks: 0, comments: 0 }, pinned_at: null, acted_at: AT, last_sent: { at: AT, text: 'Berth 4' }, tags: ['ini_a'],
  snoozed: null, priority: { person: true, at: AT, ask: null }, ranked: true, snooze_back: null, steps_waiting: true, steps_count: { done: 1, total: 2 },
  pulls: { count: 1, headline: { key: 'github:a/b#1', state: 'open' }, items: [] }, grid_seen: { through: 1, at: 1 }, grid_hidden: true,
  steps_progress: { done: 1, total: 2, doing: 'Paint', at: AT }, grid_nudge: { to: 'ses_a', seq: 1, agent, taken: 0, last: null }, hide_pulls: [],
  done: { at: AT, how: { kind: 'steps', done: 2, total: 2 } }, sent: { at: AT, checked_at: null, recipients: [{ ...agent, owner: true, wakes: true, delivered_at: null }] },
  participants: [agent, { host: 'pi', session: 'ses_b', name: 'Bo' }], last_agent_at: AT, last_agent: { host: 'pi', name: null }, guide: false, guide_walkthrough: false, guide_unanswered: true,
  plan_waiting: true, addressee: { host: 'claude-code', session: 'ses_a' }, run: null, waiting_on: { what: 'the build', since: AT, more: 0 }, scheduled_running: true,
  super: { id: 'sup_a' }, swarm: true, combining: true, read_at: null, ack: { label: 'Looks good', at: AT }, agent_after_archive: false, back_from_archive: false, reask_pending: false,
  delivery: { kind: 'reply', state: 'queued', reason: 'busy', send_now: false, message_id: 'msg_full', at: null, host: 'pi', name: null },
  waits: [{ message_id: 'msg_full', key: 'q', position: 0, prompt: 'Which berth?', stopped: null, holds_up: [] }], later: { id: 'lat_a', send_at: AT, state: 'waiting' },
} as unknown as { [K in keyof Required<InboxListRow>]: unknown };
/** A plain row: what one broken field is put on, so no other field decides where the row goes. */
const PLAIN = Object.fromEntries(['subject', 'thread_name', 'latest_preview', 'project_id', 'author', 'project', 'created_at', 'last_at', 'last_agent_at', 'last_author', 'message_count', 'resolved_at', 'questions', 'waiting_on_person', 'waiting_since', 'section', 'unread', 'unseen', 'answered_not_sent', 'guide', 'participants', 'addressee'].map((field) => [field, FULL[field as keyof typeof FULL]])) as Said;
const good = { ...PLAIN, thread_id: 'msg_good', sent: null };
/** The emptiest first: a look for the first row that has something must meet one it cannot read. */
const UNREADABLE: unknown[] = [{}, [null], 5, null, undefined];

const inside = (value: unknown): string[] => (value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : []);
function broken(): Said[] {
  return UNREADABLE.flatMap(brokenBy).map((row, at) => ({ sent: null, ...row, thread_id: `msg_bad${at}` }));
}
function brokenBy(value: unknown): Said[] {
  const rows: Said[] = [];
  for (const field of Object.keys(FULL) as (keyof typeof FULL)[]) {
    if (field === 'thread_id') continue;
    const whole = FULL[field];
    rows.push({ ...PLAIN, [field]: value });
    for (const part of inside(whole)) rows.push({ ...PLAIN, [field]: { ...(whole as Said), [part]: value } });
    if (Array.isArray(whole)) for (const part of inside(whole[0])) rows.push({ ...PLAIN, [field]: [{ ...whole[0], [part]: value }] });
  }
  return rows;
}

let dir: string, server: ReturnType<typeof Bun.spawn>, port: number;
let rows: unknown[] = [], archived: unknown[] = [];
const saved = { fetch: globalThis.fetch, events: (globalThis as { EventSource?: unknown }).EventSource, media: hasDom ? window.matchMedia : undefined };

function call(path: string, method: string, body?: string) {
  return new Promise<{ status: number; text: string }>((done, fail) => {
    const asked = request({ host: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json', Host: `127.0.0.1:${port}` } }, (answer) => {
      const parts: Buffer[] = [];
      answer.on('data', (part: Buffer) => parts.push(part)).on('end', () => done({ status: answer.statusCode ?? 0, text: Buffer.concat(parts).toString() }));
    });
    asked.on('error', fail).end(body);
  });
}

beforeAll(async () => {
  if (!hasDom) return;
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:4000/');
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'pn-list-row-fields-')));
  mkdirSync(join(dir, 'projects'), { recursive: true });
  server = Bun.spawn(['bun', SERVER_SCRIPT, join(dir, 'data'), join(dir, 'projects'), '1', 'bro-offer'], { env: { ...process.env, DOM_TESTS: '0', PLANNOTATOR_DATA_DIR: join(dir, 'data'), HOME: dir, PLANNOTATOR_BROWSER: NO_BROWSER }, stdout: 'pipe', stderr: 'ignore' });
  let line = '';
  for await (const part of server.stdout as ReadableStream<Uint8Array>) if ((line += new TextDecoder().decode(part)).includes('\n')) break;
  port = JSON.parse(line.split('\n')[0]!).port;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const list = url.pathname === '/api/inbox/threads' && (init?.method ?? 'GET') === 'GET';
    if (list) url.searchParams.delete('since');
    const answer = await call(url.pathname + url.search, init?.method ?? 'GET', init?.body ? String(init.body) : undefined);
    const model = list || url.pathname.endsWith('/threads/archived') ? JSON.parse(answer.text) : null;
    if (list) {
      model.sections = [{ id: 'waiting', label: 'Waiting on you', threads: rows }];
      model.ranking = rows.map((row) => ({ thread_id: (row as Said).thread_id, name: '', project: '', since: AT, why: null, urgency: 'high', blocks: [], blocked_by: [] }));
    }
    else if (model) Object.assign(model, { threads: archived, total: archived.length });
    return new Response(model ? JSON.stringify(model) : answer.text, { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  (globalThis as { EventSource?: unknown }).EventSource = class { addEventListener() {} close() {} };
  window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
}, 30_000);

afterAll(async () => {
  if (!hasDom) return;
  globalThis.fetch = saved.fetch;
  (globalThis as { EventSource?: unknown }).EventSource = saved.events;
  window.matchMedia = saved.media!;
  server?.kill();
  await server?.exited;
  rmSync(dir, { recursive: true, force: true });
});

/** The window over these rows: whether it stands with the good row in it, and what any part of it threw. */
async function drawn(find = '.ib-lbody [data-thread-id="msg_good"]', open?: (page: HTMLElement) => boolean) {
  ui.resetPageSessionForTests();
  window.location.hash = '';
  const threw: string[] = [], error = console.error, restore = ui.catchRenderErrorsInTests();
  console.error = () => {};
  const page = document.body.appendChild(document.createElement('div'));
  const root = ui.createRoot(page, { onCaughtError: (one) => void threw.push(String(one)), onUncaughtError: (one) => void threw.push(String(one)) });
  try {
    act(() => root.render(<ui.RegionBoundary name="Inbox" page><ui.InboxApp /></ui.RegionBoundary>));
    let opened = !open;
    for (let i = 0; i < 80 && threw.length === 0 && !(opened && page.querySelector(find)); i += 1) {
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
      if (!opened && open) act(() => void (opened = open(page)));
    }
    return { stands: page.querySelector('.ib-listcol') !== null, good: page.querySelector(find) !== null, threw };
  } finally {
    act(() => root.unmount());
    page.remove();
    console.error = error;
    restore();
  }
}

test('a whole row, with every field there is, stays the same object', () => {
  expect(readableRow(FULL as unknown as InboxListRow)).toBe(FULL as unknown as InboxListRow);
});

for (const view of ['list', 'priority', 'agents'] as const)
  test.skipIf(!hasDom)(`${view}: no unreadable field takes the window down, or a row on screen`, async () => {
    ui.writeListFilter({ ...ui.NO_LIST_FILTER, priority: view === 'priority' });
    ui.writeListView(view === 'agents' ? 'agents' : 'list');
    rows = [good, ...broken()];
    expect(await drawn(view === 'agents' ? '[data-agent-head]' : undefined)).toEqual({ stands: true, good: true, threw: [] });
  }, 30_000);

test.skipIf(!hasDom)('the Archived group, opened, too', async () => {
  ui.writeListFilter(ui.NO_LIST_FILTER);
  ui.writeListView('list');
  ui.adoptShowArchived({ on: true, rev: 999 });
  rows = [good];
  archived = [{ ...good, thread_id: 'msg_old', resolved_at: AT, section: 'quiet' }, ...broken().map((row) => ({ resolved_at: AT, ...row }))];
  const open = (page: HTMLElement) => {
    const band = [...page.querySelectorAll<HTMLElement>('button.ib-band')].find((one) => one.textContent?.includes('Archived'));
    if (band && band.getAttribute('aria-expanded') !== 'true') band.click();
    return !!band;
  };
  expect(await drawn('.ib-lbody [data-thread-id="msg_old"]', open)).toEqual({ stands: true, good: true, threw: [] });
}, 30_000);
