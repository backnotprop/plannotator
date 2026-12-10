/**
 * The hidden touch-select switch and the one seam it drives
 * (`utils/touchSelectionSwitch`, `hooks/pickAnnotationHighlighter`).
 *
 * The default for everyone is today's `useAnnotationHighlighter` itself, the
 * very function, so nothing changes for anyone who has not typed the switch.
 * A host that has not opted in (Workspaces, guides.show, VS Code) never reads
 * the address. In an opted-in host `?touch-select=new` turns the second way on
 * and is remembered for that browser, `?touch-select=today` turns it off and
 * forgets it, and the answer is kept for the page's life.
 *
 * The hooks load web-highlighter, which reads `window` when it loads, so the
 * seam's part is DOM-gated (DOM_TESTS=1); the switch's runs anywhere.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { resetStorageBackend, setStorageBackend } from '../utils/storage';
import {
  resetTouchSelectionAddressSwitch,
  setTouchSelectionAddressSwitch,
  touchSelectionAsked,
  touchSelectionOfferOn,
} from '../utils/touchSelectionSwitch';

const hasDom = typeof document !== 'undefined';
const seam = hasDom ? await import('./pickAnnotationHighlighter') : null;
const today = hasDom ? await import('./useAnnotationHighlighter') : null;
const second = hasDom ? await import('./useAnnotationHighlighterTouchOffer') : null;

const restorers: Array<() => void> = [];
afterEach(() => {
  while (restorers.length) restorers.pop()!();
  resetTouchSelectionAddressSwitch();
  resetStorageBackend();
});

/** This browser's memory, in a map (never the real cookies). */
function browser(initial: Record<string, string> = {}): Map<string, string> {
  const remembered = new Map(Object.entries(initial));
  setStorageBackend({
    getItem: (key) => remembered.get(key) ?? null,
    setItem: (key, value) => { remembered.set(key, value); },
    removeItem: (key) => { remembered.delete(key); },
  });
  return remembered;
}

/** The page's address query. */
function address(search: string) {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { search } });
  restorers.push(() => {
    if (own) Object.defineProperty(globalThis, 'location', own);
    else delete (globalThis as { location?: unknown }).location;
  });
}

/** A new page load in the same browser: the answer is read again. */
function nextPage(search: string) {
  while (restorers.length) restorers.pop()!();
  address(search);
  setTouchSelectionAddressSwitch(true);
}

describe('the touch-select switch', () => {
  test('reads only new and today from the address', () => {
    expect(touchSelectionAsked('?touch-select=new')).toBe('new');
    expect(touchSelectionAsked('?a=1&touch-select=today')).toBe('today');
    expect(touchSelectionAsked('?touch-select=on')).toBeNull();
    expect(touchSelectionAsked('?touch-select=')).toBeNull();
    expect(touchSelectionAsked('')).toBeNull();
  });

  test('a host that has not opted in never reads it, even with the switch in the address and in memory', () => {
    const remembered = browser({ 'plannotator-touch-select': 'new' });
    address('?touch-select=new');
    expect(touchSelectionOfferOn()).toBe(false);
    expect(remembered.get('plannotator-touch-select')).toBe('new');
  });

  test('opted in, with nothing typed and nothing remembered: off', () => {
    browser();
    address('?other=1');
    setTouchSelectionAddressSwitch(true);
    expect(touchSelectionOfferOn()).toBe(false);
  });

  test('new turns it on and sticks for the next page; today turns it off and forgets it', () => {
    const remembered = browser();
    nextPage('?touch-select=new');
    expect(touchSelectionOfferOn()).toBe(true);
    expect(remembered.get('plannotator-touch-select')).toBe('new');

    nextPage('');
    expect(touchSelectionOfferOn()).toBe(true);

    nextPage('?touch-select=today');
    expect(touchSelectionOfferOn()).toBe(false);
    expect(remembered.has('plannotator-touch-select')).toBe(false);

    nextPage('');
    expect(touchSelectionOfferOn()).toBe(false);
  });

  test('decided once per page: the hook a Viewer calls cannot change between renders', () => {
    const remembered = browser();
    address('');
    setTouchSelectionAddressSwitch(true);
    expect(touchSelectionOfferOn()).toBe(false);
    // Another tab turns it on meanwhile: this page keeps its answer.
    remembered.set('plannotator-touch-select', 'new');
    expect(touchSelectionOfferOn()).toBe(false);
  });
});

describe.if(hasDom)('the seam', () => {
  test('by default the Viewer calls today\'s useAnnotationHighlighter itself', () => {
    browser({ 'plannotator-touch-select': 'new' });
    address('?touch-select=new');
    // No host opted in: Workspaces, guides.show, VS Code.
    expect(seam!.pickAnnotationHighlighter()).toBe(today!.useAnnotationHighlighter);
  });

  test('an opted-in host with the switch off calls today\'s hook too', () => {
    browser();
    nextPage('');
    expect(seam!.pickAnnotationHighlighter()).toBe(today!.useAnnotationHighlighter);
  });

  test('the switch on picks the second way', () => {
    browser();
    nextPage('?touch-select=new');
    expect(seam!.pickAnnotationHighlighter()).toBe(second!.useAnnotationHighlighterTouchOffer);
  });
});
