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
import { currentInbox, learnInboxes, switchInbox } from './current';

const OTHER = 'box_01M8PV5Z31XYPWTBAVWNMJYG2W';
const saved = globalThis.fetch;
beforeEach(() => {
  resetListReads();
  learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: [] } });
});
afterEach(() => {
  globalThis.fetch = saved;
  learnInboxes({ inboxes: { current: INBOX_FIRST_ID, list: [] } });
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
