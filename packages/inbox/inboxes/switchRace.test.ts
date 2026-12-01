/**
 * Multiple Inboxes: a list read for the Inbox in view, still out when the window switches to another Inbox, lands
 * after the new Inbox's read. It must not switch the window back (its answer names the old Inbox as the one listed)
 * nor hand the old Inbox's rows to the window: its caller gets the list of the Inbox now in view.
 *
 * The failure this catches: a slow answer for the old Inbox snapping the window, its address and its rows back.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { INBOX_FIRST_ID } from '@plannotator/core/inbox-inboxes';
import { inboxApi, resetListReads } from '../api';
import { currentInbox, learnInboxes, setInboxesOn, switchInbox } from './current';

const OTHER = 'box_01M8PV5Z31XYPWTBAVWNMJYG2W';
const saved = globalThis.fetch;
beforeEach(() => {
  resetListReads();
  // The feature on (config.json `inboxMultipleInboxes`, said by the settings answer).
  setInboxesOn(true);
  learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: [] } });
});
afterEach(() => {
  globalThis.fetch = saved;
  learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: [] } });
  setInboxesOn(false);
});

/** The Inbox a list model says it listed (its additive `inboxes`). */
const listed = (model: object) => (model as { inboxes?: { current: string } }).inboxes?.current;
const listOf = (inbox: string, title: string) => ({
  sections: [{ id: 'new', label: 'New', threads: [{ thread_id: `msg_${title}`, subject: title, author: { kind: 'person' } }] }],
  projects: [],
  cursor: 7,
  serverSession: 'sess',
  list_version: `v-${inbox}`,
  inboxes: { current: inbox, list: [] },
});

test("a slow read for the old Inbox, landing after a switch, neither switches back nor brings the old Inbox's rows", async () => {
  const held: ((response: Response) => void)[] = [];
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    const inbox = new URL(url, 'http://localhost').searchParams.get('inbox')!;
    const body = JSON.stringify(inbox === OTHER ? listOf(OTHER, 'other') : listOf(INBOX_FIRST_ID, 'first'));
    const answer = new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
    // The first Inbox's read is held until the test lets it land; the other Inbox's answers at once.
    if (inbox === OTHER) return answer;
    return new Promise<Response>((resolve) => held.push(() => resolve(answer)));
  }) as typeof fetch;

  const slow = inboxApi.list();
  while (held.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  // The switch (useInboxWindow's reader): forget the lists held and read the new Inbox's.
  switchInbox(OTHER);
  resetListReads();
  const fresh = await inboxApi.list();
  expect(listed(fresh)).toBe(OTHER);
  held.shift()!(new Response());
  const late = await slow;
  expect(currentInbox()).toBe(OTHER);
  expect(listed(late)).toBe(OTHER);
  expect(late.sections[0]!.threads.map((row) => row.thread_id)).toEqual(['msg_other']);
});

test("a change to the old Inbox's list, landing after a switch, is dropped quietly: its caller gets the new Inbox's list, no error", async () => {
  const held: (() => void)[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const params = new URL(String(input), 'http://localhost').searchParams;
    const inbox = params.get('inbox')!;
    if (inbox === OTHER) return new Response(JSON.stringify(listOf(OTHER, 'other')), { status: 200 });
    // The first Inbox: its whole list first; the next read names it and gets only a change, held until the test lets it land.
    if (!params.get('since')) return new Response(JSON.stringify(listOf(INBOX_FIRST_ID, 'first')), { status: 200 });
    const change = { ...listOf(INBOX_FIRST_ID, 'first'), sections: undefined, delta: { since: params.get('since'), rows: [], sections: [], lists: {} } };
    return new Promise<Response>((resolve) => held.push(() => resolve(new Response(JSON.stringify(change), { status: 200 }))));
  }) as typeof fetch;

  await inboxApi.list();
  const slow = inboxApi.list();
  while (held.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  // The switch forgets the lists held, so the change cannot be put together with the list it names.
  switchInbox(OTHER);
  resetListReads();
  held.shift()!();
  const late = await slow;
  expect(currentInbox()).toBe(OTHER);
  expect(late.sections[0]!.threads.map((row) => row.thread_id)).toEqual(['msg_other']);
});

test('A → B → A: the read for A from before both switches is not learned; its caller gets a read made after them', async () => {
  const held: (() => void)[] = [];
  let firstReads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const inbox = new URL(String(input), 'http://localhost').searchParams.get('inbox')!;
    if (inbox === OTHER) return new Response(JSON.stringify(listOf(OTHER, 'other')), { status: 200 });
    firstReads += 1;
    // The first read for A answers late with what A held then (a thread since moved out); later ones at once.
    const body = JSON.stringify(listOf(INBOX_FIRST_ID, firstReads === 1 ? 'moved-out' : 'first'));
    const answer = new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (firstReads > 1) return answer;
    return new Promise<Response>((resolve) => held.push(() => resolve(answer)));
  }) as typeof fetch;

  const slow = inboxApi.list();
  while (held.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  switchInbox(OTHER);
  resetListReads();
  await inboxApi.list();
  switchInbox(INBOX_FIRST_ID);
  resetListReads();
  held.shift()!();
  const late = await slow;
  expect(currentInbox()).toBe(INBOX_FIRST_ID);
  expect(late.sections[0]!.threads.map((row) => row.thread_id)).toEqual(['msg_first']);
});
