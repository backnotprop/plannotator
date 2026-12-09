/**
 * The `ui` usage facts' rules where two controls share an attribute, the tour, and a window left open for days
 * (usageMarks.ts). Each case here was a wrong number before: a phone's "Back to the thread" on the Artifacts view read
 * as the thread's Back, the "Open in" menu's Download as the open file's Download button, a message menu's "Copy
 * thread" as a message's copy, the picked rows' menu Snooze as nothing, the tour's real buttons as use, and a window
 * open across midnight said it was open (on a phone, with the sidebar folded) only on its first day.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. happy-dom has no `isTrusted`, so the
 * tests pass their own `trusted` (usageMarks.test.tsx checks the page's own).
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { UsageWindowFact } from '@plannotator/core/usage-metrics';

const hasDom = typeof document !== 'undefined';
const marks = (hasDom ? await import('./usageMarks') : {}) as typeof import('./usageMarks');
const { setStorageBackend, resetStorageBackend } = (hasDom ? await import('@plannotator/ui/utils/storage') : {}) as typeof import('@plannotator/ui/utils/storage');

let stop: (() => void) | null = null;
let counted: UsageWindowFact[] = [];

beforeEach(() => {
  if (!hasDom) return;
  marks.resetUsageMarksForTests();
  counted = [];
});

afterEach(() => {
  stop?.();
  stop = null;
  if (hasDom) document.body.innerHTML = '';
});

/** How many facts had been counted each time the listener said a new day began. */
let newDays: number[] = [];
const listen = (now?: () => number) => {
  newDays = [];
  stop = marks.installUsageMarks(document, (f) => counted.push(f), { trusted: () => true, now, newDay: () => newDays.push(counted.length) });
};
const press = (id: string) => document.getElementById(id)!.click();

test.skipIf(!hasDom)('controls sharing an attribute count as what they are', () => {
  listen();
  counted = [];
  document.body.innerHTML = `
    <header>
      <button data-artifacts-phone-back="" data-thread-back="" id="art-back">Back to the thread</button>
      <button data-phone-back="" data-thread-back="" id="back">Back to Inbox</button>
    </header>
    <a data-attachment-download="" id="dl">Download</a>
    <div role="menu"><a role="menuitem" data-attachment-download="" id="dl-item">Download</a></div>
    <div data-message-menu="">
      <div role="menuitem" data-copy-item="thread" id="msg-copy-thread">Copy thread</div>
      <div role="menuitem" data-copy-item="message-link" id="msg-copy-link">Copy link to message</div>
    </div>
    <div role="menu"><div role="menuitem" data-bulk-action="snooze" id="picked-snooze">Snooze</div></div>
    <div data-open-questions-list=""><div role="menuitem" data-reask="" id="reask">Re-ask</div></div>
    <div role="menu" data-tag-menu="tag_1">
      <div role="menuitem" data-tag-action="open" id="tag-open">Show threads</div>
      <div role="menuitem" data-tag-action="rename" id="tag-rename">Rename</div>
    </div>`;
  press('art-back');
  press('dl-item');
  expect(counted).toEqual([]);
  for (const id of ['back', 'dl', 'msg-copy-thread', 'msg-copy-link', 'picked-snooze', 'reask', 'tag-open', 'tag-rename']) press(id);
  // The tag menu's Show threads opens the tag (as a press on its row does), not the menu; its other items are the menu.
  expect(counted).toEqual(['ui.head.back', 'ui.msg.download', 'ui.tmenu.copy_thread', 'ui.msg.copy', 'ui.picks.snooze', 'ui.ask.reask', 'ui.nav.tag', 'ui.nav.tag_menu']);
});

test.skipIf(!hasDom)("the foot's and a message's reaction trays: the 👍, the tray's cells and a hold count apart", () => {
  listen();
  counted = [];
  document.body.innerHTML = `
    <button data-ack="" data-held="" id="held">Looks good</button>
    <div data-reaction-tray="" data-tray-for="message"><div role="menuitem" data-reaction="looks-good" id="msg-thumb">👍</div></div>
    <div data-reaction-tray="" data-tray-for="foot">
      <div role="menuitem" data-reaction="saved-0" id="foot-saved">🎉</div>
      <div role="menuitem" data-reaction="looks-good" id="foot-thumb">👍</div>
    </div>
    <button data-ack="" id="ack">Looks good</button>
    <button data-reply-button="" data-held="" id="reply-held">Reply</button>`;
  // The click that ends a hold opens the tray: it is not Looks good, nor (a phone's hold on Reply) a reply.
  press('held');
  press('reply-held');
  expect(counted).toEqual([]);
  press('msg-thumb');
  press('foot-saved');
  press('foot-thumb');
  expect(counted).toEqual(['ui.msg.react', 'ui.foot.tray', 'ui.foot.looks_good']);
  marks.resetUsageMarksForTests();
  counted = [];
  press('ack');
  expect(counted).toEqual(['ui.foot.looks_good']);
});

test.skipIf(!hasDom)("nothing under the tour counts (the window's root carries data-tour while it runs)", () => {
  listen();
  counted = [];
  document.body.innerHTML = `
    <div class="pn-inbox" data-tour="4">
      <button data-artifacts-button="" id="tour-art">Artifacts</button>
      <button data-question-skip="" id="tour-skip">Skip</button>
    </div>
    <div class="pn-inbox"><button data-artifacts-button="" id="art">Artifacts</button></div>`;
  press('tour-art');
  press('tour-skip');
  expect(counted).toEqual([]);
  press('art');
  expect(counted).toEqual(['ui.head.artifacts']);
});

test.skipIf(!hasDom)('usage turned on again mid-day: what was used while it was off counts at its next use', () => {
  listen();
  counted = [];
  document.body.innerHTML = '<button data-thread-close="" id="close">Close</button>';
  // Used while off: the page's count dropped it, but the day remembers it was used.
  press('close');
  counted = [];
  press('close');
  expect(counted).toEqual([]);
  // On again (usageApi.ts `learn`): the window's facts and the press count again today.
  marks.forgetUsedToday();
  press('close');
  expect(counted).toEqual(['inbox.window.opened', 'ui.head.close']);
});

test.skipIf(!hasDom)('a window left open for days says so each day: when it is shown again, or on its first press of the day', () => {
  const realMatch = window.matchMedia;
  const kept = new Map<string, string>([['plannotator-inbox-sidebar-open', 'false']]);
  const noop = () => {};
  try {
    window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px'), media: query, addEventListener: noop, removeEventListener: noop })) as unknown as typeof window.matchMedia;
    setStorageBackend({ getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) });
    const clock = { t: Date.parse('2026-12-07T22:00:00Z') };
    listen(() => clock.t);
    const WINDOW: UsageWindowFact[] = ['inbox.window.opened', 'inbox.window.phone', 'inbox.look.sidebar_collapsed'];
    expect(counted).toEqual(WINDOW);
    // Shown again the same day: nothing new.
    document.dispatchEvent(new Event('visibilitychange'));
    expect(counted).toEqual(WINDOW);
    // Past midnight (UTC), shown again: the window's facts again.
    clock.t = Date.parse('2026-12-08T09:00:00Z');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(counted).toEqual([...WINDOW, ...WINDOW]);
    // The next day, a press before any showing: the window's facts, then the press.
    clock.t = Date.parse('2026-12-09T08:00:00Z');
    document.body.innerHTML = '<button data-thread-close="" id="close">Close</button>';
    press('close');
    expect(counted).toEqual([...WINDOW, ...WINDOW, ...WINDOW, 'ui.head.close']);
    // Each new day first sent what waited (the page's flush), before that day's first fact; the first day had none.
    expect(newDays).toEqual([3, 6]);
  } finally {
    window.matchMedia = realMatch;
    resetStorageBackend();
  }
});
