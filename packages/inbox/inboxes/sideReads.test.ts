/**
 * Multiple Inboxes: the window's reads beside the list (Archived, Decide's decisions, Activity, search) name the Inbox
 * shown, as the list's read does, and only while the feature is on; a read out across a switch gives its caller the
 * Inbox now shown's answer, never the last one's (api.ts through `readsInView`).
 *
 * The failures this catches: a read off that is not main's (the feature leaking to a person who never turned it on);
 * a read on that asks every Inbox's, so another Inbox's threads show beside this one's list; a slow answer for the
 * Inbox left landing after a switch.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { INBOX_FIRST_ID } from '@plannotator/core/inbox-inboxes';
import { inboxApi, resetListReads, searchInbox } from '../api';
import { learnInboxes, setInboxesOn, switchInbox } from './current';

const HOME = 'box_01M8PV5Z31XYPWTBAVWNMJYG2W';
const saved = globalThis.fetch;
/** Each request's URL as sent. */
let asked: string[] = [];
/** A request whose Inbox is the first's waits until the test lets it go (`held`); others answer at once. */
let holdFirst = false;
let held: (() => void)[] = [];

/** The answer of each read, naming the Inbox it was asked for (none named: every Inbox's). */
const answerFor = (url: URL) => {
  const inbox = url.searchParams.get('inbox') ?? 'all';
  const row = { thread_id: `msg_${inbox}`, project: { id: 'prj_1', name: 'harbor' } };
  if (url.pathname.endsWith('/threads/archived')) return { serverSession: 's', cursor: 1, project: null, projects: [], total: 1, offset: 0, limit: 50, threads: [row] };
  if (url.pathname.endsWith('/decisions')) return { serverSession: 's', cursor: 1, decisions: [{ id: `dec_${inbox}`, thread: { id: `msg_${inbox}` } }] };
  if (url.pathname.endsWith('/activity')) return { from: '', to: '', hour_count: 1, project_id: null, threads: [{ thread_id: `msg_${inbox}` }] };
  return { serverSession: 's', q: 'renewal', terms: [], took_ms: 1, indexing: false, threads: 1, totals: { threads: 1 }, groups: { threads: [{ type: 'thread', id: `msg_${inbox}`, project: row.project }] }, recent: null };
};

beforeEach(() => {
  asked = [];
  held = [];
  holdFirst = false;
  resetListReads();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost');
    asked.push(String(input));
    const answer = () => new Response(JSON.stringify(answerFor(url)), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (holdFirst && url.searchParams.get('inbox') === INBOX_FIRST_ID) return new Promise<Response>((resolve) => held.push(() => resolve(answer())));
    return answer();
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = saved;
  learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: [] } });
  setInboxesOn(false);
});

const FROM = new Date('2026-11-30T00:00:00.000Z');
const TO = new Date('2026-12-01T00:00:00.000Z');
/** The four reads, each answering the thread id it was given. */
const reads: Record<string, () => Promise<string>> = {
  archived: async () => (await inboxApi.archived({ limit: 1 })).threads[0]!.thread_id,
  decisions: async () => (await inboxApi.decisions()).decisions[0]!.thread.id,
  activity: async () => (await inboxApi.activity(FROM, TO, null)).threads[0]!.thread_id,
  search: async () => {
    const row = (await searchInbox({ q: 'renewal' })).groups!.threads![0]!;
    return row.type === 'thread' ? row.id : '';
  },
};

test('off, the four reads ask exactly what main asks (no Inbox named); on, each names the Inbox shown', async () => {
  for (const read of Object.values(reads)) expect(await read()).toBe('msg_all');
  const span = `from=${encodeURIComponent(FROM.toISOString())}&to=${encodeURIComponent(TO.toISOString())}`;
  expect(asked).toEqual(['/api/inbox/threads/archived?limit=1', '/api/inbox/decisions?machines=1', `/api/inbox/activity?${span}`, '/api/inbox/search?q=renewal']);
  asked = [];
  setInboxesOn(true);
  for (const read of Object.values(reads)) expect(await read()).toBe(`msg_${INBOX_FIRST_ID}`);
  switchInbox(HOME);
  for (const read of Object.values(reads)) expect(await read()).toBe(`msg_${HOME}`);
  expect(asked.map((url) => new URL(url, 'http://localhost').searchParams.get('inbox'))).toEqual([...Object.keys(reads).map(() => INBOX_FIRST_ID), ...Object.keys(reads).map(() => HOME)]);
});

test("a read out when the person switches gives its caller the Inbox now shown's answer; the last Inbox's, landing late, is dropped", async () => {
  setInboxesOn(true);
  for (const [name, read] of Object.entries(reads)) {
    holdFirst = true;
    held = [];
    const slow = read();
    while (held.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    switchInbox(HOME);
    held.shift()!();
    expect({ name, thread: await slow }).toEqual({ name, thread: `msg_${HOME}` });
    switchInbox(INBOX_FIRST_ID);
    holdFirst = false;
  }
});
