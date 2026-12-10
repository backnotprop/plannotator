/**
 * The "straight into the list" tip on the "N new · Show" line (heldTip.tsx, drawn by HeldNoticeLine.tsx). What
 * regresses: the tip shown twice on a page, shown while it is not due or something else is up, taking focus from what
 * the person is doing, Turn on not turning the setting on or not bringing the held rows in (the line's Show), Not now
 * turning anything on, or the tip outliving its line.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { HeldNoticeLine } from '../components/HeldNoticeLine';
import { HELD_TIP_TIMES, resetHeldTipForTests, type HeldTipHost } from './heldTip';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const LINE = { lead: 'New from Claude Code:', name: 'Crane rota', from: null, action: 'Show', full: 'New from Claude Code: “Crane rota” · Show' } as unknown as Parameters<typeof HeldNoticeLine>[0]['here'];

let root: Root | null = null;
let host: HTMLElement | null = null;
const savedAfter = HELD_TIP_TIMES.afterMs;

beforeEach(() => {
  HELD_TIP_TIMES.afterMs = 0;
  resetHeldTipForTests();
});

afterEach(() => {
  HELD_TIP_TIMES.afterMs = savedAfter;
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = '';
});

/** A fake App host that records what it was asked. */
function tipHost(over: Partial<HeldTipHost> & { show?: boolean } = {}) {
  const calls = { claim: 0, turnOn: 0 };
  const tip: HeldTipHost = {
    due: true,
    busy: () => false,
    claim: async () => (calls.claim++, over.show ?? true),
    turnOn: async () => calls.turnOn++,
    ...over,
  };
  return { tip, calls };
}

/** The line as InboxList draws it, with the tip's host; `shows` counts the line's Show. */
async function drawLine(tip: HeldTipHost | undefined, here = LINE) {
  const shows = { n: 0 };
  host ??= document.body.appendChild(document.createElement('div'));
  root ??= createRoot(host);
  await act(async () => {
    root!.render(<HeldNoticeLine here={here} elsewhere={null} onShow={() => shows.n++} tip={tip} />);
  });
  // The claim's wait (0 here) and its answer.
  await act(async () => {
    await new Promise((done) => setTimeout(done, 5));
  });
  return shows;
}

const card = () => document.querySelector<HTMLElement>('[data-held-tip]');
const press = async (selector: string) => {
  await act(async () => {
    document.querySelector<HTMLButtonElement>(selector)!.click();
  });
};

test.skipIf(!hasDom)('due: the tip hangs from the line, says its words, and takes no focus', async () => {
  const outside = document.body.appendChild(document.createElement('input'));
  outside.focus();
  const { tip, calls } = tipHost();
  await drawLine(tip);
  expect(card()?.textContent).toBe('Want new messages to just appear in the list?Not nowTurn on');
  expect(card()?.closest('[data-held-bar]')).not.toBeNull();
  expect(calls.claim).toBe(1);
  expectFocusOn(outside, 'the field the person was in');
});

test.skipIf(!hasDom)('Turn on turns the setting on and does what Show does; the tip goes', async () => {
  const { tip, calls } = tipHost();
  const shows = await drawLine(tip);
  await press('[data-held-tip-turn-on]');
  expect(calls.turnOn).toBe(1);
  expect(shows.n).toBe(1);
  expect(card()).toBeNull();
});

test.skipIf(!hasDom)('Not now closes it and turns nothing on, and brings nothing in', async () => {
  const { tip, calls } = tipHost();
  const shows = await drawLine(tip);
  await press('[data-held-tip-not-now]');
  expect(card()).toBeNull();
  expect(calls.turnOn).toBe(0);
  expect(shows.n).toBe(0);
});

test.skipIf(!hasDom)('once a page: the line going takes the tip, and the line coming back never claims or shows it again', async () => {
  const { tip, calls } = tipHost();
  await drawLine(tip);
  expect(card()).not.toBeNull();
  await drawLine(tip, null);
  expect(card()).toBeNull();
  await drawLine(tip);
  expect(card()).toBeNull();
  expect(calls.claim).toBe(1);
});

test.skipIf(!hasDom)('an answer that lands while something else is up is not spent: the line\'s next appearance shows it', async () => {
  let up = false;
  const { tip, calls } = tipHost({ busy: () => up });
  tip.claim = async () => {
    up = ++calls.claim === 1; // A menu opened during the first claim's round trip.
    return true;
  };
  await drawLine(tip);
  expect(card()).toBeNull();
  up = false;
  await drawLine(tip, null);
  await drawLine(tip);
  expect(card()).not.toBeNull();
  // Asked again with the page's same key: the Inbox shows it to that page again (held-tip.ts `heldTipClaim`).
  expect(calls.claim).toBe(2);
});

test.skipIf(!hasDom)('an answer that lands after the line went is not spent, and a claim on its way is never made twice', async () => {
  let answer: (show: boolean) => void = () => {};
  const { tip, calls } = tipHost();
  tip.claim = () => (calls.claim++, new Promise<boolean>((done) => (answer = done)));
  await drawLine(tip);
  await drawLine(tip, null);
  await act(async () => answer(true));
  expect(card()).toBeNull();
  // Back while a claim is on its way: it waits for that answer, it does not ask again.
  tip.claim = () => (calls.claim++, new Promise<boolean>((done) => (answer = done)));
  await drawLine(tip);
  expect(calls.claim).toBe(2);
  await drawLine(tip, null);
  await drawLine(tip);
  expect(calls.claim).toBe(2);
  await act(async () => answer(true));
  expect(card()).not.toBeNull();
});

test.skipIf(!hasDom)('Turn on whose save fails leaves the tip up and brings nothing in; pressed again, it works', async () => {
  const { tip, calls } = tipHost();
  tip.turnOn = async () => {
    calls.turnOn++;
    throw new Error('offline');
  };
  const shows = await drawLine(tip);
  await press('[data-held-tip-turn-on]');
  expect([calls.turnOn, shows.n, card() !== null]).toEqual([1, 0, true]);
  tip.turnOn = async () => calls.turnOn++;
  await press('[data-held-tip-turn-on]');
  expect([calls.turnOn, shows.n, card()]).toEqual([2, 1, null]);
});

test.skipIf(!hasDom)('not due, something else up, or the Inbox says no: nothing shows', async () => {
  const notDue = tipHost({ due: false });
  await drawLine(notDue.tip);
  expect([card(), notDue.calls.claim]).toEqual([null, 0]);
  const busy = tipHost({ busy: () => true });
  await drawLine(busy.tip);
  expect([card(), busy.calls.claim]).toEqual([null, 0]);
  // Not spent by a busy moment: the Inbox is asked once nothing is up, and its no shows nothing.
  const no = tipHost({ show: false });
  await drawLine(undefined, null);
  await drawLine(no.tip);
  expect([card(), no.calls.claim]).toEqual([null, 1]);
});
