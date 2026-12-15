/**
 * Ship it in the thread's foot (thread/ShipItFoot.tsx), drawn from the root's `ship_it` as the server writes it. What
 * regresses: the press not showing at once or not reaching the server; "Stuck" kept after the person answered (the
 * reminders run again); a shipped thread without its trace; a failed press that flips back with nothing a sighted
 * person can read.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxMessage, InboxShipIt } from '@plannotator/core/inbox-types';
import { expectFocusOn, expectFocusWithin } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ShipItFoot } = (hasDom ? await import('./ShipItFoot') : {}) as typeof import('./ShipItFoot');
const { ArchivedFoot } = (hasDom ? await import('../parts/ArchivedFoot') : {}) as typeof import('../parts/ArchivedFoot');
const { ShipItPill } = (hasDom ? await import('./ShipItPill') : {}) as typeof import('./ShipItPill');
const { BOTTOM_SHEET_MS } = (hasDom ? await import('../components/BottomSheet') : {}) as typeof import('../components/BottomSheet');

const THREAD = 'msg_harbor';
const AGENT = { kind: 'agent' as const, host: 'claude-code', session: 'ses_harbor', name: 'Claude Code' };
const PERSON = { kind: 'person' as const };
const message = (id: string, at: string, change: Partial<InboxMessage>) => ({ id, thread_id: THREAD, project_id: 'prj_harbor', author: AGENT, body: 'The retry fix is ready.', created_at: at, ...change }) as InboxMessage;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posted: { path: string; body: Record<string, unknown> }[] = [];
let answer: { status: number; body: Record<string, unknown> } = { status: 200, body: { ship_it: null } };

beforeEach(() => {
  if (!hasDom) return;
  savedFetch = globalThis.fetch;
  posted = [];
  answer = { status: 200, body: { ship_it: null } };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    posted.push({ path: String(input), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> });
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  globalThis.fetch = savedFetch;
});

function draw(shipIt: InboxShipIt | null | undefined, after: InboxMessage[] = [], resolved: string | null = null, offer = true) {
  const thread = { thread_id: THREAD, resolved_at: resolved, messages: [message(THREAD, '2026-12-13T09:00:00.000Z', { ship_it: shipIt }), ...after] };
  if (!host) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);
  }
  // Archived, it sits at the end of the archived foot, as Thread.tsx draws it.
  const foot = <ShipItFoot thread={thread} offer={offer} />;
  act(() => root!.render(resolved ? <ArchivedFoot movedTo={null} shipIt={shipIt} asker="Claude Code" onUnarchive={() => {}} end={foot} /> : foot));
  return host;
}
const state = () => host!.querySelector('[data-ship-it]')?.getAttribute('data-ship-it') ?? null;
const settle = () => act(async () => await new Promise((done) => setTimeout(done, 0)));

const ON: InboxShipIt = { at: '2026-12-13T09:01:00.000Z', agent: { host: 'claude-code', session: 'ses_harbor' }, instruction_id: 'msg_instr' };
const STUCK = { ...ON, stuck: { at: '2026-12-13T09:20:00.000Z', text: 'Needs the deploy key for harbor' } };

test.skipIf(!hasDom)('Ship it → Shipping · Stop at once → Stuck → shipping again once the person answers → Shipped', async () => {
  const el = draw(undefined);
  expect(state()).toBe('off');
  act(() => el.querySelector<HTMLButtonElement>('[data-ship-it="off"]')!.click());
  // The press shows at once, before the thread's next read.
  expect(state()).toBe('on');
  expect(el.querySelector('.ib-shipit-stop')).not.toBeNull();
  expect(posted).toHaveLength(1);
  expect(posted[0]!.path).toBe(`/api/inbox/threads/${THREAD}/ship-it`);
  expect(posted[0]!.body).toMatchObject({ on: true });
  await settle();

  draw(ON);
  expect(state()).toBe('on');
  draw(STUCK);
  expect(state()).toBe('stuck');
  expect(el.textContent).toContain('Needs the deploy key for harbor');
  // The person wrote in the thread after the stuck: reminders run again, and the foot says Shipping.
  draw(STUCK, [message('msg_reply', '2026-12-13T09:25:00.000Z', { author: PERSON, body: 'Added the key.' })]);
  expect(state()).toBe('on');
  expect(el.textContent).not.toContain('Needs the deploy key');

  draw({ ...ON, shipped: { at: '2026-12-13T10:00:00.000Z', text: 'Merged harbor#12' } }, [], '2026-12-13T10:00:00.000Z');
  expect(state()).toBe('shipped');
  expect(el.querySelector('.ib-shipit-stop')).toBeNull();
});

test.skipIf(!hasDom)('archived by hand while it ships: the foot says Shipping with Stop, not that the next message starts a new thread', () => {
  draw(ON, [], '2026-12-13T09:30:00.000Z');
  expect(state()).toBe('on');
  expect(host!.querySelector('.ib-shipit-stop')).not.toBeNull();
  expect(host!.textContent).not.toContain('starts a new thread');
  draw({ ...ON, shipped: { at: '2026-12-13T10:00:00.000Z', text: 'Merged harbor#12' } }, [], '2026-12-13T10:00:00.000Z');
  expect(host!.textContent).toContain('The next message from Claude Code starts a new thread.');
});

// A phone: Ship it is the third button of the foot's row (Thread.tsx), and its state opens a sheet with Stop.
function drawPhone(shipIt: InboxShipIt | null | undefined, offer = true) {
  const thread = { thread_id: THREAD, resolved_at: null, messages: [message(THREAD, '2026-12-13T09:00:00.000Z', { ship_it: shipIt })] };
  if (!host) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() =>
    root!.render(
      <div className="ib-footbtns" data-foot-buttons="">
        <button type="button" className="ib-btn" data-reply-button="">
          Reply
        </button>
        <ShipItPill thread={thread} offer={offer} />
      </div>,
    ),
  );
  return host.querySelector<HTMLButtonElement>('.ib-shippill');
}
const rowButtons = () => [...host!.querySelectorAll('[data-foot-buttons] > button')].map((b) => b.textContent);
const sheet = () => document.querySelector<HTMLElement>('[data-ship-it-sheet]');
const tap = (el: HTMLElement) => act(() => el.click());
const sheetGone = () => act(async () => await new Promise((done) => setTimeout(done, BOTTOM_SHEET_MS + 20)));

test.skipIf(!hasDom)('a phone: Ship it → Reply and Shipping; Shipping opens a sheet with Stop; stuck shows the reason whole; Stop → Ship it again', async () => {
  const pill = drawPhone(undefined)!;
  expect(rowButtons()).toEqual(['Reply', 'Ship it']);
  tap(pill);
  expect(posted[0]!.body).toMatchObject({ on: true });
  expect(rowButtons()).toEqual(['Reply', 'Shipping']);
  await settle();

  drawPhone(ON);
  tap(pill);
  expect(sheet()?.getAttribute('aria-label')).toBe('Shipping');
  expect(sheet()!.textContent).toContain('reminded every 5 minutes');
  expectFocusWithin(sheet(), 'the open sheet');
  act(() => sheet()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expectFocusOn(pill, 'Shipping, once its sheet closes');
  await sheetGone();

  const reason = 'Needs a maintainer to approve the schema migration in harbor#12; Bob Tully is out today, so it waits on you.';
  drawPhone({ ...ON, stuck: { at: '2026-12-13T09:20:00.000Z', text: reason } });
  expect(pill.getAttribute('data-ship-it')).toBe('stuck');
  expect(rowButtons()).toEqual(['Reply', 'Stuck']);
  tap(pill);
  expect(sheet()?.getAttribute('aria-label')).toBe('Stuck');
  expect(sheet()!.textContent).toContain(reason);
  tap(sheet()!.querySelector<HTMLElement>('[data-ship-stop]')!);
  expect(posted.at(-1)!.body).toEqual({ on: false });
  expect(rowButtons()).toEqual(['Reply', 'Ship it']);
  expectFocusOn(pill, 'the button, once Stop closed the sheet');
  await sheetGone();
  expect(sheet()).toBeNull();

  // A failed press shows why just above the row, and the button is Ship it again.
  answer = { status: 503, body: { error: 'The Inbox on Studio is not reachable.' } };
  drawPhone(undefined);
  tap(pill);
  await settle();
  expect(rowButtons()).toEqual(['Reply', 'Ship it']);
  expect(host!.querySelector('[data-foot-buttons] > .ib-shipit-failed')?.textContent).toContain("Didn't go through");
});

test.skipIf(!hasDom)('a failed press flips back and says why, where a sighted person sees it', async () => {
  answer = { status: 503, body: { error: 'The Inbox on Studio is not reachable.' } };
  const el = draw(undefined);
  act(() => el.querySelector<HTMLButtonElement>('[data-ship-it="off"]')!.click());
  await settle();
  expect(state()).toBe('off');
  const failed = el.querySelector('.ib-shipit-failed');
  expect(failed).not.toBeNull();
  expect(failed!.closest('.ib-sr')).toBeNull();
  expect(failed!.textContent).toContain('not reachable');
});

test.skipIf(!hasDom)('a busy foot (a draft, an open question, an ended session) offers no press, yet a thread that ships still shows it', () => {
  draw(undefined, [], null, false);
  expect(state()).toBeNull();
  draw(STUCK, [], null, false);
  expect(state()).toBe('stuck');
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  expect(drawPhone(undefined, false)).toBeNull();
  expect(drawPhone(ON, false)?.getAttribute('data-ship-it')).toBe('on');
});
