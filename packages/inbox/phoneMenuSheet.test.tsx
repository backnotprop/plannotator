/**
 * The list's ⋮ menu on a phone is a sheet with a way out (the owner, 2026-12-08: "I don't have a way to exit filters on
 * mobile and it always leads me to refresh"): its rows outgrew the screen, the sheet filled it from 8 px under the top
 * to 8 px over the bottom, and no press closed it but Refresh.
 *
 * What this catches: a phone sheet with no X, an X or a backdrop press or a drag down on its head that leaves it open,
 * focus left nowhere when it closes, a one-off action (Refresh) that leaves it open or a checkbox that closes it, its
 * head scrolling away with its rows, the sheet growing back over the backdrop, and a desktop menu that gains the
 * phone's head.
 * What the sheet looks like at 390x664, 390x844 and on its side is in the PR's pictures; a real iPhone is not run.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { TidyController } from './components/Tidy';
import { expectFocusOn } from '../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { TidyMenu } = (hasDom ? await import('./components/Tidy') : {}) as typeof import('./components/Tidy');

const TIDY: TidyController = { surface: 'list', scope: null, plan: null, run: null, start: async () => null, refresh: () => {} };

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
});

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

async function render(phone: boolean, calls: string[] = []) {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  let archived = false;
  const tree = () => (
    <TidyMenu
      tidy={TIDY}
      phone={phone}
      className=""
      onRefresh={() => calls.push('refresh')}
      onSelect={() => calls.push('select')}
      showArchived={{
        on: archived,
        onChange: (on) => {
          archived = on;
          calls.push(`archived:${on}`);
          act(() => root!.render(tree()));
        },
      }}
      view={{ value: 'grouped', onChange: () => {} }}
    />
  );
  act(() => root!.render(tree()));
  await settle();
}

const trigger = () => host!.querySelector<HTMLButtonElement>('[data-tidy-menu]')!;
const popup = () => document.querySelector<HTMLElement>('[data-tidy-menu-popup]');
async function open() {
  act(() => trigger().click());
  await settle();
  expect(popup()).not.toBeNull();
}

describe.skipIf(!hasDom)('the list’s ⋮ menu on a phone', () => {
  test('a head that stays (its name and an X named Close) over the rows, which scroll in a box of their own', async () => {
    await render(true);
    await open();
    const head = popup()!.querySelector<HTMLElement>('[data-phone-menu-head]')!;
    const body = popup()!.querySelector<HTMLElement>('[data-phone-menu-body]')!;
    expect(head.textContent).toBe('Inbox');
    expect(head.querySelector('button')!.getAttribute('aria-label')).toBe('Close');
    // The head is not inside what scrolls, and every row is.
    expect(body.contains(head)).toBe(false);
    const rows = [...popup()!.querySelectorAll('[role^="menuitem"]')];
    expect(rows.length).toBeGreaterThan(4);
    expect(rows.every((row) => body.contains(row))).toBe(true);
  });

  test('the X closes it and focus goes back to ⋮', async () => {
    await render(true);
    await open();
    act(() => popup()!.querySelector<HTMLButtonElement>('[data-phone-menu-close]')!.click());
    await settle();
    expect(popup()).toBeNull();
    expectFocusOn(trigger(), 'the ⋮ button');
  });

  test('a press on the backdrop closes it', async () => {
    await render(true);
    await open();
    const scrim = document.querySelector<HTMLElement>('.ib-pm-scrim')!;
    expect(scrim).not.toBeNull();
    act(() => {
      scrim.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }));
      scrim.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      scrim.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch' }));
      scrim.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await settle();
    expect(popup()).toBeNull();
  });

  test('a drag down on its head closes it; a short one does not', async () => {
    await render(true);
    await open();
    const drag = (dy: number) => {
      const head = popup()!.querySelector<HTMLElement>('[data-phone-menu-head]')!;
      act(() => {
        head.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientY: 100, pointerId: 1 }));
        head.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientY: 100 + dy, pointerId: 1 }));
        head.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientY: 100 + dy, pointerId: 1 }));
      });
    };
    drag(10);
    await settle();
    expect(popup()).not.toBeNull();
    drag(260);
    await settle();
    expect(popup()).toBeNull();
  });

  test('Escape closes it and focus goes back to ⋮', async () => {
    await render(true);
    await open();
    act(() => {
      popup()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(popup()).toBeNull();
    expectFocusOn(trigger(), 'the ⋮ button');
  });

  test('Refresh does its work and closes it; a checkbox ticks and leaves it open', async () => {
    const calls: string[] = [];
    await render(true, calls);
    await open();
    act(() => popup()!.querySelector<HTMLElement>('[data-show-archived-option]')!.click());
    await settle();
    expect(calls).toEqual(['archived:true']);
    expect(popup()).not.toBeNull();
    act(() => popup()!.querySelector<HTMLElement>('[data-tidy-refresh]')!.click());
    await settle();
    expect(calls).toEqual(['archived:true', 'refresh']);
    expect(popup()).toBeNull();
  });
});

describe.skipIf(!hasDom)('the list’s ⋮ menu on a desktop', () => {
  test('keeps its plain rows: no head, no X, no box of its own', async () => {
    await render(false);
    await open();
    expect(popup()!.querySelector('[data-phone-menu-head], [data-phone-menu-close], [data-phone-menu-body]')).toBeNull();
    expect(popup()!.querySelector(':scope > [data-tidy-refresh]')).not.toBeNull();
  });
});

describe('the phone sheet’s room (inbox.css)', () => {
  const css = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8');
  const rule = (selector: string) => {
    const line = css.split('\n').find((l) => l.trim().startsWith(`${selector} {`));
    expect(line).toBeDefined();
    return line!.slice(line!.indexOf('{') + 1);
  };
  test('every phone sheet stops a tappable band below the top, never a sliver', () => {
    const sheet = rule('.ib-pm-pos[data-phone] .ib-pm, .ib-tidy-pos[data-phone] .ib-tidy');
    const heights = [...sheet.matchAll(/max-height:\s*([^;]+);/g)].map((m) => m[1]!);
    expect(heights.length).toBeGreaterThan(0);
    for (const h of heights) expect(h).toMatch(/- max\(15d?vh, 56px\)/);
  });
  test('the sheet itself never scrolls (its head stays); its rows scroll and never hand the scroll to the page', () => {
    expect(rule('.ib-pm-pos[data-phone] .ib-pm:has(> .ib-pm-head)')).toMatch(/overflow: hidden/);
    const body = rule('.ib-pm-body');
    expect(body).toMatch(/overflow-y: auto/);
    expect(body).toMatch(/overscroll-behavior: contain/);
  });
});
