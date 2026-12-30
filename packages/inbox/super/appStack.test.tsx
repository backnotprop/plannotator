/**
 * A super thread's app stack (AppStack.tsx, the owner's "Even tiles"): the source's mark first, then its focus apps, each
 * on a tile; more than fit end in "+N", which names the apps it stands for. What this catches: the source not leading;
 * a stack that grows past its cap or drops apps from "+N"'s name; a logo with no name for a screen reader, a native
 * tooltip, or a logo that takes a tab stop of its own; one app drawn other than its own logo on a tile.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no browser.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { AppStack, stackMarks } = (hasDom ? await import('./AppStack') : {}) as typeof import('./AppStack');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const draw = (node: ReactNode): HTMLElement => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
};

const SOURCE = { key: 'source', source: 'sentry', name: 'Sentry' };
const APPS = [
  { toolkit: 'sentry', toolkit_name: 'Sentry' },
  { toolkit: 'posthog', toolkit_name: 'PostHog' },
  { toolkit: 'linear', toolkit_name: 'Linear' },
  { toolkit: 'slack', toolkit_name: 'Slack' },
  { toolkit: 'vercel', toolkit_name: 'Vercel' },
  { toolkit: 'github', toolkit_name: 'GitHub' },
  { toolkit: 'notion', toolkit_name: 'Notion' },
];
const named = (el: HTMLElement) => [...el.querySelectorAll('[role="img"]')].map((i) => i.getAttribute('aria-label'));

test.skipIf(!hasDom)('the source leads, the line caps at four slots and the sidebar at three, "+N" names the rest', () => {
  const marks = stackMarks({ ...SOURCE, toolkit: 'sentry' }, APPS);
  // The source's own app is not drawn twice.
  expect(marks.map((m) => m.name)).toEqual(['Sentry', 'PostHog', 'Linear', 'Slack', 'Vercel', 'GitHub', 'Notion']);

  const line = draw(<AppStack marks={marks} kind="line" />);
  expect(named(line)).toEqual(['Sentry', 'PostHog', 'Linear', '4 more: Slack, Vercel, GitHub, and Notion']);
  expect(line.querySelector('[aria-label^="4 more"]')!.textContent).toBe('+4');
  act(() => root!.unmount());

  expect(named(draw(<AppStack marks={marks} kind="tile" />))).toEqual(['Sentry', 'PostHog', '5 more: Linear, Slack, Vercel, GitHub, and Notion']);
  act(() => root!.unmount());

  // Exactly at the cap: every app, no "+N".
  expect(named(draw(<AppStack marks={marks.slice(0, 4)} kind="line" />))).toEqual(['Sentry', 'PostHog', 'Linear', 'Slack']);
  act(() => root!.unmount());
  expect(named(draw(<AppStack marks={marks.slice(0, 3)} kind="tile" />))).toEqual(['Sentry', 'PostHog', 'Linear']);
});

test.skipIf(!hasDom)('inside the top line button the stack adds no tab stop and no native tooltip', () => {
  const marks = stackMarks({ ...SOURCE, toolkit: 'sentry' }, APPS);
  const el = draw(
    <button type="button" className="sp-top">
      <AppStack marks={marks} kind="line" />
    </button>,
  );
  expect(el.querySelectorAll('.sp-top [tabindex], .sp-top button, .sp-top a, .sp-top input, [title]').length).toBe(0);
});

test.skipIf(!hasDom)('one app is its own logo on one tile', () => {
  const el = draw(<AppStack marks={stackMarks({ key: 'source', toolkit: 'posthog', name: 'PostHog', logo: false }, [])} kind="line" />);
  const tiles = el.querySelectorAll('.sp-stk-t');
  expect(tiles.length).toBe(1);
  expect(tiles[0]!.getAttribute('aria-label')).toBe('PostHog');
  expect(tiles[0]!.querySelector('[data-super-app-mark="posthog"]')).not.toBeNull();
  expect(el.querySelector('.sp-stk-more')).toBeNull();
});
