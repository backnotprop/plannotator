/**
 * A Composio app's mark is its own logo (AppLogo.tsx, through `SuperMark`), never a globe (owner: "Why is there a globe
 * on these?"). What this catches: an app drawing a generic glyph instead of its logo; the logo asked from anywhere but
 * the server's cached route; an app the list says has no logo still asking for one; a failed logo leaving an empty box
 * or a globe instead of the app's letter tile; a tile whose colour changes from place to place; a row, a message's
 * mark or a quiet entry of an app's super thread falling back to the neutral globe; a failed logo never asked for again
 * when the app list is read again; Connect opening an address that is not https.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { SuperMark, SuperTile, SuperMessageMark, superLook } = (hasDom ? await import('./rowLook') : {}) as typeof import('./rowLook');
const { appHue, forgetMissingLogos } = (hasDom ? await import('./AppLogo') : {}) as typeof import('./AppLogo');
const { AppLine } = (hasDom ? await import('./AppParts') : {}) as typeof import('./AppParts');
const { adoptSuperOn } = (hasDom ? await import('./superOn') : {}) as typeof import('./superOn');

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  // A page URL, so an image's relative src parses (happy-dom loads no image: load and error are dispatched by hand).
  if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://127.0.0.1:4000/');
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  adoptSuperOn(false);
});

const draw = (node: ReactNode): HTMLElement => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
};

const LOGO_ROUTE = '/api/inbox/super/sources/composio/toolkits/';

test.skipIf(!hasDom)('an app with a logo draws an image from the server’s logo route, over its letter tile until it loads', () => {
  const el = draw(<SuperMark toolkit="stripe" name="Stripe" logo size={20} />);
  const img = el.querySelector('img')!;
  expect(img).not.toBeNull();
  expect(new URL(img.src, 'http://x').pathname).toBe(`${LOGO_ROUTE}stripe/logo`);
  // Until the image is ready the box shows the tile: same size, so nothing moves when the logo lands.
  const box = el.querySelector<HTMLElement>('[data-super-app-mark="stripe"]')!;
  expect(box.style.width).toBe('20px');
  expect(box.style.height).toBe('20px');
  expect(box.textContent).toBe('S');
  act(() => void img.dispatchEvent(new Event('load')));
  expect(box.textContent).toBe('');
  expect(box.querySelector('img')).not.toBeNull();
  expect(el.querySelector('[data-icon="globe"]')).toBeNull();
});

test.skipIf(!hasDom)('an app with no logo draws its letter tile and asks for nothing; a failed logo falls back to the tile', () => {
  const none = draw(<SuperMark toolkit="zendesk" name="Zendesk" logo={false} size={16} />);
  expect(none.querySelector('img')).toBeNull();
  expect(none.querySelector('[data-super-letter]')?.getAttribute('data-super-letter')).toBe('Z');
  act(() => root!.unmount());

  const el = draw(<SuperMark toolkit="googlecalendar" name="Google Calendar" size={16} />);
  const img = el.querySelector('img')!;
  act(() => void img.dispatchEvent(new Event('error')));
  expect(el.querySelector('img')).toBeNull();
  expect(el.textContent).toBe('G');
  expect(el.querySelector('[data-icon="globe"]')).toBeNull();
});

test.skipIf(!hasDom)('a logo that failed is not asked for again until the app list is read again', () => {
  const first = draw(<SuperMark toolkit="hubspot" name="HubSpot" size={16} />);
  act(() => void first.querySelector('img')!.dispatchEvent(new Event('error')));
  act(() => root!.unmount());
  expect(draw(<SuperMark toolkit="hubspot" name="HubSpot" size={16} />).querySelector('img')).toBeNull();
  act(() => root!.unmount());
  forgetMissingLogos();
  expect(draw(<SuperMark toolkit="hubspot" name="HubSpot" size={16} />).querySelector('img')).not.toBeNull();
});

test.skipIf(!hasDom)('Connect opens the sign-in only when the server answers an https address', async () => {
  const savedFetch = globalThis.fetch;
  const savedOpen = window.open;
  const opened: string[] = [];
  let url = 'javascript:alert(1)';
  globalThis.fetch = (async () => Response.json({ url })) as unknown as typeof fetch;
  window.open = ((target: string) => (opened.push(target), null)) as typeof window.open;
  try {
    const el = draw(<AppLine app={{ slug: 'linear', name: 'Linear' }} connected={false} />);
    await act(async () => el.querySelector<HTMLElement>('[data-super-app-connect]')!.click());
    expect(opened).toEqual([]);
    url = 'https://connect.example.com/linear';
    await act(async () => el.querySelector<HTMLElement>('[data-super-app-connect]')!.click());
    expect(opened).toEqual([url]);
  } finally {
    globalThis.fetch = savedFetch;
    window.open = savedOpen;
  }
});

test.skipIf(!hasDom)('the tile keeps one colour per app, different apps mostly differ', () => {
  expect(appHue('stripe')).toBe(appHue('stripe'));
  const hues = new Set(['stripe', 'zendesk', 'googlecalendar', 'hubspot', 'notion', 'asana'].map(appHue));
  expect(hues.size).toBeGreaterThan(4);
});

test.skipIf(!hasDom)('an app’s super thread row and its message mark draw the app’s logo, never the globe', () => {
  adoptSuperOn(true);
  const row = { id: 'msg_1', super: { id: 'sch_1', name: 'Payments', source: 'composio', toolkit: 'stripe', toolkit_name: 'Stripe', event_count: 2 } } as unknown as InboxListRow;
  const event = { super_id: 'sch_1', source: 'composio', toolkit: 'zendesk', toolkit_name: 'Zendesk', key: 'k' } as never;
  const el = draw(
    <>
      <SuperTile row={superLook(row, true)} />
      <SuperMessageMark event={event} otherwise={<span data-otherwise="" />} />
    </>,
  );
  const srcs = [...el.querySelectorAll('img')].map((img) => new URL(img.src, 'http://x').pathname);
  expect(srcs).toEqual([`${LOGO_ROUTE}stripe/logo`, `${LOGO_ROUTE}zendesk/logo`]);
  expect(el.querySelector('[data-icon="globe"]')).toBeNull();
  expect(el.querySelector('[data-otherwise]')).toBeNull();
});

test.skipIf(!hasDom)('a source with neither a mark nor an app draws a letter tile, not a generic glyph', () => {
  const el = draw(<SuperMark source="webhook" name="Deploys" size={16} />);
  expect(el.querySelector('svg')).toBeNull();
  expect(el.querySelector('img')).toBeNull();
  expect(el.textContent).toBe('D');
});
