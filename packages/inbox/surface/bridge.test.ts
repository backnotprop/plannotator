/**
 * The surface's channel to its shell (adr/implementation/inbox-mobile.md,
 * sections 5 and 10): `window.plannotatorShell` first, which takes strings
 * (Android's listener, the React Native app); else the iPhone WKWebView's
 * `window.webkit` handler; with neither (a desktop browser opening the file), nothing.
 */
import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import { listenToShell, postToShell } from './bridge';

// The bridge needs only a global `window`, not a DOM: the default run has no
// happy-dom, so globalThis stands in for it here (this file runs in every sweep).
const borrowed = typeof window === 'undefined';
if (borrowed) (globalThis as { window?: unknown }).window = globalThis;
afterAll(() => {
  if (borrowed) delete (globalThis as { window?: unknown }).window;
});

type Channels = { webkit?: unknown; plannotatorShell?: unknown };
const win = window as unknown as Channels;

function webkitChannel(): unknown[] {
  const got: unknown[] = [];
  win.webkit = { messageHandlers: { plannotatorSurface: { postMessage: (m: unknown) => got.push(m) } } };
  return got;
}

function androidChannel(): unknown[] {
  const got: unknown[] = [];
  win.plannotatorShell = { postMessage: (m: unknown) => got.push(m) };
  return got;
}

afterEach(() => {
  delete win.webkit;
  delete win.plannotatorShell;
});

describe('postToShell', () => {
  test('iOS: the message object goes to the WebKit handler with its version', () => {
    const got = webkitChannel();
    postToShell({ type: 'ready', bridge: 1, build: 'test' });
    expect(got).toEqual([{ v: 1, type: 'ready', bridge: 1, build: 'test' }]);
  });

  test('Android: with no window.webkit, the message goes to plannotatorShell as a JSON string', () => {
    const got = androidChannel();
    postToShell({ type: 'selection', quote: 'retries on 409', draft: null });
    expect(got).toHaveLength(1);
    expect(typeof got[0]).toBe('string');
    expect(JSON.parse(got[0] as string)).toEqual({ v: 1, type: 'selection', quote: 'retries on 409', draft: null });
  });

  test('both present: plannotatorShell wins and the WebKit handler hears nothing', () => {
    const ios = webkitChannel();
    const shell = androidChannel();
    postToShell({ type: 'link', href: 'https://docs.stripe.com/' });
    expect(shell).toEqual([JSON.stringify({ v: 1, type: 'link', href: 'https://docs.stripe.com/' })]);
    expect(ios).toEqual([]);
  });

  test('React Native: window.webkit without the surface handler, plus plannotatorShell: ready reaches the shell', () => {
    win.webkit = { messageHandlers: {} };
    const shell = androidChannel();
    postToShell({ type: 'ready', bridge: 1, build: 'test' });
    expect(shell).toEqual([JSON.stringify({ v: 1, type: 'ready', bridge: 1, build: 'test' })]);
  });

  test('window.webkit without the surface handler and no plannotatorShell: nothing throws', () => {
    win.webkit = { messageHandlers: {} };
    expect(() => postToShell({ type: 'ready', bridge: 1, build: 'test' })).not.toThrow();
    win.webkit = {};
    expect(() => postToShell({ type: 'ready', bridge: 1, build: 'test' })).not.toThrow();
  });

  test('neither present: nothing is posted and nothing throws', () => {
    expect(() => postToShell({ type: 'ready', bridge: 1, build: 'test' })).not.toThrow();
  });
});

describe('listenToShell on Android', () => {
  test('a message in another bridge version is answered with error over plannotatorShell', () => {
    const got = androidChannel();
    const seen: unknown[] = [];
    const stop = listenToShell((m) => seen.push(m));
    try {
      (window as unknown as { plannotatorSurface: { receive: (m: unknown) => void } }).plannotatorSurface.receive({ v: 2, type: 'set_mode', mode: 'interact' });
    } finally {
      stop();
    }
    expect(seen).toEqual([]);
    expect(got).toHaveLength(1);
    expect(JSON.parse(got[0] as string)).toMatchObject({ v: 1, type: 'error', code: 'bridge_version' });
  });
});
