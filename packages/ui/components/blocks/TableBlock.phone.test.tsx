/**
 * A markdown table on a phone takes the view its shape calls for (tableShape.ts), decided before the first paint;
 * off a phone it is the grid it always was.
 *
 * What regresses if this fails: a wide window or a table that fits a phone stops drawing the plain grid; a table
 * of sentences stops becoming blocks (title, then "Header: value"), or the block view loses its table roles; a
 * scrolled table loses its pinned first column, its right-aligned numbers, its header kept in view or its "Open
 * table"; a rotation leaves the old view's roles, styles or colours behind; or a view writes different text or
 * elements into the table, so a comment's highlight (stored by element and text offset) lands on other words.
 *
 * DOM-gated (DOM_TESTS=1). happy-dom has no layout: the column's width and the grid's narrowest width are given
 * here, and the ResizeObserver is driven by hand.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Block } from '../../types';
import { TableBlock } from './TableBlock';
import { LONG_ROWS } from './tableShape';

const hasDom = typeof document !== 'undefined';

const SENTENCES = [
  '| What | Today | With the change |',
  '| --- | --- | --- |',
  '| Retry on 429 | The client retries at once, so a burst of requests is rejected again and again. | The client waits for the Retry-After header, then retries once. |',
  '| Error words | `Request failed (500)` and [the log](https://example.com/harbor/log) | — |',
].join('\n');

const NUMBERS = (rows: number) => [
  '| Step | p50 cold | p95 cold | Owner |',
  '| --- | ---: | ---: | --- |',
  ...Array.from({ length: rows }, (_, i) => `| Step ${i + 1} | ${100 + i} ms | ${400 + i} ms | Bob Tully |`),
].join('\n');

const block = (content: string): Block => ({ id: 'tbl-1', type: 'table', content, order: 1, startLine: 1 } as Block);

// The layout happy-dom does not have: the column's width, and the grid's narrowest width while it is measured.
let phone = true;
let column = 358;
let narrowest = 500;
const mqListeners = new Set<() => void>();
const roCallbacks = new Set<() => void>();
const saved: { matchMedia?: typeof window.matchMedia; RO?: typeof ResizeObserver; cw?: PropertyDescriptor; rect?: typeof Element.prototype.getBoundingClientRect } = {};

beforeEach(() => {
  if (!hasDom) return;
  phone = true;
  column = 358;
  narrowest = 500;
  saved.matchMedia = window.matchMedia;
  saved.RO = globalThis.ResizeObserver;
  saved.cw = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  saved.rect = Element.prototype.getBoundingClientRect;
  window.matchMedia = ((query: string) => ({
    get matches() { return phone; },
    media: query,
    addEventListener: (_: string, fn: () => void) => mqListeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => mqListeners.delete(fn),
  })) as unknown as typeof window.matchMedia;
  globalThis.ResizeObserver = class {
    private fn: () => void;
    constructor(fn: () => void) { this.fn = () => fn(); }
    observe() { roCallbacks.add(this.fn); }
    unobserve() {}
    disconnect() { roCallbacks.delete(this.fn); }
  } as unknown as typeof ResizeObserver;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) { return this.hasAttribute('data-block-id') ? column : 0; },
  });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const w = this instanceof HTMLTableElement && (this as HTMLElement).style.width === '0px' ? narrowest : 400;
    return { x: 0, y: 0, top: 0, left: 0, right: w, bottom: 20, width: w, height: 20, toJSON() {} } as DOMRect;
  };
});

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (!hasDom) return;
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  mqListeners.clear();
  roCallbacks.clear();
  window.matchMedia = saved.matchMedia!;
  globalThis.ResizeObserver = saved.RO!;
  if (saved.cw) Object.defineProperty(HTMLElement.prototype, 'clientWidth', saved.cw);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  Element.prototype.getBoundingClientRect = saved.rect!;
});

async function mount(content: string, onExpand?: () => void) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(<TableBlock block={block(content)} onExpand={onExpand} />));
  return host;
}

const frame = (el: Element) => el.querySelector('[data-block-id]') as HTMLElement;
/** Every text node in the table, with its parent's tag: what a stored highlight is anchored to. */
const anchors = (el: Element) => {
  const out: string[] = [];
  const walk = document.createTreeWalker(el.querySelector('table')!, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) out.push(`${n.parentElement!.tagName}:${n.nodeValue}`);
  return out;
};
const resize = async (width: number) => {
  column = width;
  await act(async () => { for (const fn of [...roCallbacks]) fn(); });
};

describe.skipIf(!hasDom)('a table on a wide window', () => {
  test('is the grid: no view, no roles, no inline styles, no Open table', async () => {
    phone = false;
    const el = await mount(NUMBERS(4), () => {});
    expect(frame(el).hasAttribute('data-table-view')).toBe(false);
    expect(el.querySelector('[role]')).toBeNull();
    expect(el.querySelector('[style]')).toBeNull();
    expect(el.querySelector('[data-table-open]')).toBeNull();
  });

  test('a table that fits a phone draws exactly what a wide window draws', async () => {
    phone = false;
    const wide = (await mount(SENTENCES)).innerHTML;
    await act(async () => root!.unmount());
    host!.remove();
    phone = true;
    narrowest = 300;
    const el = await mount(SENTENCES);
    // Sentence columns measured at 400 px each (past 15em): nothing lacking, so 300 px fits 358.
    expect(frame(el).hasAttribute('data-table-view')).toBe(false);
    expect(el.innerHTML).toBe(wide);
  });
});

describe.skipIf(!hasDom)('a table of sentences on a phone that does not fit', () => {
  test('becomes blocks: the first cell titles its row, every other cell is "Header: value", empty and dash cells hide', async () => {
    const el = await mount(SENTENCES);
    expect(frame(el).getAttribute('data-table-view')).toBe('blocks');
    const table = el.querySelector('table')!;
    expect(table.getAttribute('role')).toBe('table');
    expect(table.getAttribute('aria-label')).toBe('Table: What, Today, With the change');
    expect([...table.querySelectorAll('thead th')].map((th) => th.getAttribute('role'))).toEqual(['columnheader', 'columnheader', 'columnheader']);
    const [first, second] = [...table.querySelectorAll('tbody tr')];
    expect(first!.getAttribute('role')).toBe('row');
    const cells = [...first!.children] as HTMLElement[];
    expect(cells[0]!.getAttribute('role')).toBe('rowheader');
    expect(cells[0]!.textContent).toBe('Retry on 429');
    expect(cells.slice(1).map((c) => c.getAttribute('data-label'))).toEqual(['Today: ', 'With the change: ']);
    // The header's words are drawn, not written into the cell: the cell holds only what the author wrote.
    expect(cells[1]!.textContent!.startsWith('The client retries')).toBe(true);
    const dash = second!.children[2] as HTMLElement;
    expect(dash.className.split(' ')).toContain('hidden');
    // Links and inline code in a cell are still a link and code.
    expect(second!.querySelector('a')?.getAttribute('href')).toBe('https://example.com/harbor/log');
    expect(second!.querySelector('code')?.textContent).toBe('Request failed (500)');
  });

  test('keeps every text node under the same element as the grid, so highlights land on the same words', async () => {
    phone = false;
    const grid = anchors(await mount(SENTENCES));
    await act(async () => root!.unmount());
    host!.remove();
    phone = true;
    const el = await mount(SENTENCES);
    expect(frame(el).getAttribute('data-table-view')).toBe('blocks');
    expect(anchors(el)).toEqual(grid);
  });
});

describe.skipIf(!hasDom)('a table of short cells and numbers on a phone that does not fit', () => {
  test('scrolls: a named region, the first column pinned, number columns right-aligned in tabular figures', async () => {
    const el = await mount(NUMBERS(4));
    expect(frame(el).getAttribute('data-table-view')).toBe('scroll');
    const region = el.querySelector('[role="region"]') as HTMLElement;
    expect(region.getAttribute('aria-label')).toBe('Table: Step, p50 cold, p95 cold, …');
    expect(region.tabIndex).toBe(0);
    const row = [...el.querySelector('tbody tr')!.children] as HTMLElement[];
    const cls = (c: HTMLElement) => c.className.split(' ');
    expect(cls(row[0]!)).toContain('sticky');
    expect(cls(row[0]!)).toContain('left-0');
    expect(cls(row[1]!)).toEqual(expect.arrayContaining(['text-right', 'tabular-nums']));
    expect(cls(row[2]!)).toEqual(expect.arrayContaining(['text-right', 'tabular-nums']));
    expect(cls(row[3]!)).toContain('text-left');
    expect(cls(row[3]!)).not.toContain('text-right');
    expect(anchors(el).length).toBeGreaterThan(0);
  });

  test('"Open table" sits under it and opens the table; without a full-screen host there is none', async () => {
    let opened = 0;
    const el = await mount(NUMBERS(4), () => { opened += 1; });
    const open = el.querySelector('[data-table-open]') as HTMLButtonElement;
    expect(open.getAttribute('aria-label')).toBe('Open table');
    await act(async () => open.click());
    expect(opened).toBe(1);
    await act(async () => root!.unmount());
    host!.remove();
    expect((await mount(NUMBERS(4))).querySelector('[data-table-open]')).toBeNull();
  });

  test(`past ${LONG_ROWS} rows the header stays in view; at ${LONG_ROWS} it does not`, async () => {
    const headerSticks = (el: Element) => [...el.querySelectorAll('thead th')].every((th) => th.className.split(' ').includes('top-0'));
    const long = await mount(NUMBERS(LONG_ROWS + 1));
    expect(headerSticks(long)).toBe(true);
    await act(async () => root!.unmount());
    host!.remove();
    expect(headerSticks(await mount(NUMBERS(LONG_ROWS)))).toBe(false);
  });
});

describe.skipIf(!hasDom)('turning the phone', () => {
  test('a wider column turns a scrolled table back into the plain grid, nothing of the old view left; narrower scrolls again', async () => {
    phone = false;
    const plain = (await mount(NUMBERS(4), () => {})).innerHTML;
    await act(async () => root!.unmount());
    host!.remove();
    phone = true;
    const el = await mount(NUMBERS(4), () => {});
    expect(frame(el).getAttribute('data-table-view')).toBe('scroll');
    await resize(800);
    expect(frame(el).hasAttribute('data-table-view')).toBe(false);
    expect(frame(el).style.getPropertyValue('--pn-table-bg')).toBe('');
    expect(el.innerHTML).toBe(plain);
    await resize(358);
    expect(frame(el).getAttribute('data-table-view')).toBe('scroll');
  });

  test('a window that stops being a phone draws the grid; becoming one again picks the view anew', async () => {
    const el = await mount(SENTENCES);
    expect(frame(el).getAttribute('data-table-view')).toBe('blocks');
    phone = false;
    await act(async () => { for (const fn of [...mqListeners]) fn(); });
    expect(frame(el).hasAttribute('data-table-view')).toBe(false);
    expect(el.querySelector('[role]')).toBeNull();
    phone = true;
    await act(async () => { for (const fn of [...mqListeners]) fn(); });
    expect(frame(el).getAttribute('data-table-view')).toBe('blocks');
  });
});
