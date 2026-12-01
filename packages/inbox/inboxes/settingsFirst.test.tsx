/**
 * Multiple Inboxes: the settings decide, never what a browser kept. A browser that had the feature on keeps the Inbox it
 * showed (storage, the address), but until the settings answer says `inboxes: { on: true }` the page is as main: no
 * `inbox=` in the list read, no `inbox` field in a write, nothing learned from a list. When the settings say on, the
 * reads ask for the Inbox kept; a list read still out from before is read again, asked the new way.
 *
 * The failures this catches: a browser once on sending `inbox=` (and showing the switcher) after the feature was turned
 * off in config.json, before or without a settings answer; and the first list read of an on page landing unscoped.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Its own module state: run with --isolate.
 */
import { afterEach, expect, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const KEPT = 'box_01M8PV5Z31XYPWTBAVWNMJYG2W';
if (hasDom) {
  // A browser that had the feature on, showing another Inbox, before this page loaded (as an earlier build kept it).
  (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(`http://127.0.0.1:4000/?inbox=${KEPT}`);
  window.localStorage.setItem('plannotator-inbox-inboxes-on', '1');
  window.localStorage.setItem('plannotator-inbox-current', KEPT);
}
const current = (hasDom ? await import('./current') : {}) as typeof import('./current');
const api = (hasDom ? await import('../api') : {}) as typeof import('../api');

const savedFetch = globalThis.fetch;
afterEach(() => {
  if (!hasDom) return;
  globalThis.fetch = savedFetch;
  api.resetListReads();
});

const listModel = (inbox: string | null) => ({ sections: [], projects: [], cursor: 1, serverSession: 'sess', list_version: `v-${inbox ?? 'all'}`, ...(inbox ? { inboxes: { current: inbox, list: [] } } : {}) });

test.skipIf(!hasDom)('before the settings answer: a browser once on sends what main sends and shows nothing; on, the reads ask for the Inbox it kept', async () => {
  const urls: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (init?.body) bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    if (url.includes('/threads?')) return Response.json(listModel(new URL(url, 'http://127.0.0.1').searchParams.get('inbox')));
    return Response.json({ ok: true });
  }) as typeof fetch;

  await api.inboxApi.list();
  await api.inboxApi.markProjectRead('prj_01M8PV5Z31XYPWTBAVWNMJYG2W', 'batch-0001');
  // A list answer that names Inboxes (the Inbox has it on) is not learned either.
  current.learnInboxes({ inboxes: { current: KEPT, list: [] } });
  expect(urls).toHaveLength(2);
  for (const url of urls) expect(url).not.toContain('inbox=');
  expect(Object.keys(bodies[0]!)).not.toContain('inbox');
  expect(current.inboxesSnapshot()).toMatchObject({ on: false, wire: null });

  // The settings say on: the list read asks for the Inbox this browser kept.
  current.setInboxesOn(true);
  urls.length = 0;
  api.resetListReads();
  await api.inboxApi.list();
  expect(urls).toHaveLength(1);
  expect(new URL(urls[0]!, 'http://127.0.0.1').searchParams.get('inbox')).toBe(KEPT);
});

test.skipIf(!hasDom)('a list read out when the settings turn it on is read again for the Inbox kept: its caller never gets the unscoped list', async () => {
  current.setInboxesOn(false);
  current.switchInbox(KEPT);
  const asked: (string | null)[] = [];
  const held: (() => void)[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const inbox = new URL(String(input), 'http://127.0.0.1').searchParams.get('inbox');
    asked.push(inbox);
    const answer = Response.json(listModel(inbox));
    // The read asked before the settings answer (no Inbox named) is held until the test lets it land.
    if (inbox !== null) return answer;
    return new Promise<Response>((resolve) => held.push(() => resolve(answer)));
  }) as typeof fetch;

  const early = api.inboxApi.list();
  while (held.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  current.setInboxesOn(true);
  api.resetListReads();
  held.shift()!();
  const model = await early;
  expect(asked).toEqual([null, KEPT]);
  expect((model as { inboxes?: { current: string } }).inboxes?.current).toBe(KEPT);
  expect(current.currentInbox()).toBe(KEPT);
});
