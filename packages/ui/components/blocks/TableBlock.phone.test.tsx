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

/** A file-path table as an agent writes it: four columns, one a long path in inline code. */
const PATHS = [
  '| File | Change | Commit | Link |',
  '| --- | --- | --- | --- |',
  '| `packages/server/inbox-routes/thread-attachments-upload-handler.ts` | **Adds** the 50 MB cap | `9f2c1e7a4b3d5e6f7081a2b3c4d5e6f708192a3b` | [PR 812](https://example.com/harbor/pull/812) |',
  '| `apps/hook/server/config/defaults.ts` | Reads `HARBOR_UPLOAD_PART_BYTES` | `1a2b3c4` | [PR 813](https://example.com/harbor/pull/813) |',
].join('\n');

const block = (content: string): Block => ({ id: 'tbl-1', type: 'table', content, order: 1, startLine: 1 } as Block);

// The window, and its media queries: widths, heights and the pointer, as a browser reads them.
interface Win { width: number; height: number; coarse: boolean }
const PHONE_WIN: Win = { width: 390, height: 844, coarse: true };
const WIDE_WIN: Win = { width: 1440, height: 900, coarse: false };
const TABLET_WIN: Win = { width: 768, height: 1024, coarse: true };
function mediaMatches(query: string, w: Win): boolean {
  return query.split(',').some((part) =>
    [...part.matchAll(/\(([^)]+)\)/g)].every(([, cond]) => {
      const [name, value] = cond!.split(':').map((x) => x.trim());
      const px = parseFloat(value ?? '');
      if (name === 'max-width') return w.width <= px;
      if (name === 'min-width') return w.width >= px;
      if (name === 'max-height') return w.height <= px;
      if (name === 'pointer') return (value === 'coarse') === w.coarse;
      if (name === 'prefers-color-scheme') return value === 'light';
      return false;
    }),
  );
}

// The layout happy-dom does not have: the column's width, and the grid's narrowest width while it is measured.
let phone = true;
/** A window other than the phone (390) or the wide one (1440) `phone` stands for: a tablet. */
let win: Win | null = null;
let column = 358;
let narrowest = 500;
const mqListeners = new Set<() => void>();
const roCallbacks = new Set<() => void>();
const saved: { matchMedia?: typeof window.matchMedia; RO?: typeof ResizeObserver; cw?: PropertyDescriptor; rect?: typeof Element.prototype.getBoundingClientRect } = {};

beforeEach(() => {
  if (!hasDom) return;
  phone = true;
  win = null;
  column = 358;
  narrowest = 500;
  saved.matchMedia = window.matchMedia;
  saved.RO = globalThis.ResizeObserver;
  saved.cw = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  saved.rect = Element.prototype.getBoundingClientRect;
  window.matchMedia = ((query: string) => ({
    get matches() { return mediaMatches(query, win ?? (phone ? PHONE_WIN : WIDE_WIN)); },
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

async function mount(content: string, onExpand?: () => void, parent: HTMLElement = document.body) {
  host = document.createElement('div');
  parent.appendChild(host);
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

  test('a grid wider than its column (a path column kept whole) scrolls in its scroller with the fade; one that fits has none', async () => {
    phone = false;
    const fits = await mount(PATHS);
    expect(frame(fits).className).toBe('relative my-4');
    await act(async () => root!.unmount());
    host!.remove();
    // The scroller's content 900 px wide in a scroller happy-dom reads as 0 px wide: it overflows.
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get(this: HTMLElement) { return this.classList.contains('overflow-x-auto') ? 900 : 0; },
    });
    try {
      const wide = await mount(PATHS);
      expect(frame(wide).className).toContain('after:bg-gradient-to-l');
      expect(frame(wide).className).toContain('after:opacity-100');
      expect(frame(wide).hasAttribute('data-table-view')).toBe(false);
      expect(wide.querySelector('[role], [style]')).toBeNull();
    } finally {
      delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth;
    }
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
    // A dash cell is not drawn but stays in the table a screen reader reads, so the cells after it keep their
    // column: a cell removed from that tree would put every later value under the previous header.
    const dash = second!.children[2] as HTMLElement;
    expect(dash.className.split(' ')).toContain('sr-only');
    for (const tr of [first!, second!]) {
      expect(tr.children.length).toBe(3);
      for (const td of [...tr.children] as HTMLElement[]) {
        expect(td.className.split(' ')).not.toContain('hidden');
        expect(td.getAttribute('aria-hidden')).toBeNull();
      }
    }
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
    expect(cls(row[3]!)).toContain('text-start');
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

describe.skipIf(!hasDom)('a tablet (768 px)', () => {
  test('a four-column table with a long path that does not fit is never left overflowing: it scrolls or becomes blocks', async () => {
    win = TABLET_WIN;
    column = 704;
    narrowest = 1100;
    const el = await mount(PATHS, () => {});
    expect(['scroll', 'blocks']).toContain(frame(el).getAttribute('data-table-view'));
    if (frame(el).getAttribute('data-table-view') === 'scroll') {
      expect(el.querySelector('[data-table-open]')).not.toBeNull();
      expect((el.querySelector('tbody td') as HTMLElement).className.split(' ')).toContain('sticky');
    }
  });

  test('the same table that fits the tablet stays the plain grid; at 1024 px it is the grid whatever it needs', async () => {
    win = TABLET_WIN;
    column = 704;
    narrowest = 650;
    expect(frame(await mount(PATHS, () => {})).hasAttribute('data-table-view')).toBe(false);
    await act(async () => root!.unmount());
    host!.remove();
    win = { width: 1024, height: 768, coarse: true };
    narrowest = 1100;
    const el = await mount(PATHS, () => {});
    expect(frame(el).hasAttribute('data-table-view')).toBe(false);
    expect(el.querySelector('[data-table-open]')).toBeNull();
  });
});

describe.skipIf(!hasDom)('a grid that grows after it was judged', () => {
  test('a picture in a cell that loads late and widens the grid past its column turns it to the scrolled view', async () => {
    narrowest = 300;
    const el = await mount(NUMBERS(4), () => {});
    expect(frame(el).hasAttribute('data-table-view')).toBe(false);
    // The picture loads: the grid's narrowest width grows past the column, the column itself does not change.
    narrowest = 500;
    await act(async () => { for (const fn of [...roCallbacks]) fn(); });
    expect(frame(el).getAttribute('data-table-view')).toBe('scroll');
  });
});

describe.skipIf(!hasDom)('the pinned column’s fill', () => {
  const surface = (outerBg: string, innerBg: string) => {
    const outer = document.createElement('div');
    outer.style.backgroundColor = outerBg;
    const inner = document.createElement('div');
    inner.style.backgroundColor = innerBg;
    outer.appendChild(inner);
    document.body.appendChild(outer);
    return { outer, inner };
  };

  test('a tinted, see-through surface is laid over the opaque one under it: the pinned cells are never see-through', async () => {
    const { outer, inner } = surface('rgb(255, 255, 255)', 'rgba(255, 0, 0, 0.4)');
    const el = await mount(NUMBERS(4), () => {}, inner);
    expect(frame(el).getAttribute('data-table-view')).toBe('scroll');
    expect(frame(el).style.getPropertyValue('--pn-table-bg')).toBe('rgb(255, 153, 153)');
    await act(async () => root!.unmount());
    root = null;
    outer.remove();
  });

  test('switching the theme with the table on screen paints the pinned cells in the new theme', async () => {
    const { outer, inner } = surface('rgb(255, 255, 255)', 'rgba(255, 0, 0, 0.4)');
    const el = await mount(NUMBERS(4), () => {}, inner);
    const html = document.documentElement;
    const hadDark = html.classList.contains('dark');
    try {
      outer.style.backgroundColor = 'rgb(0, 0, 0)';
      await act(async () => {
        html.classList.add('dark');
        await Promise.resolve();
      });
      expect(frame(el).style.getPropertyValue('--pn-table-bg')).toBe('rgb(102, 0, 0)');
    } finally {
      if (!hadDark) html.classList.remove('dark');
      await act(async () => root!.unmount());
      root = null;
      outer.remove();
    }
  });
});

describe.skipIf(!hasDom)('a long document with many tables on a phone', () => {
  const KINDS = [NUMBERS(4), SENTENCES, PATHS, NUMBERS(2)];
  const docOf = (n: number) => Array.from({ length: n }, (_, i) => ({ ...block(KINDS[i % KINDS.length]!), id: `tbl-${i}` }));

  /**
   * Mounts every table in one render, as the Viewer draws a document, and counts the layouts a browser would run:
   * a read of a box or a style after the tables' widths, views or elements changed. Each table measuring itself
   * on its own (shrink, read, put back, then the next table) costs one whole-document layout per table.
   */
  async function mountCounting(n: number) {
    const layoutKey = () => [...document.querySelectorAll('[data-block-id]')]
      .map((f) => `${f.getAttribute('data-table-view')}|${(f.querySelector('table') as HTMLElement | null)?.style.cssText}`)
      .join(';');
    let last: string | null = null;
    let layouts = 0;
    const read = () => {
      const now = layoutKey();
      if (now !== last) layouts++;
      last = now;
    };
    const cw = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')!;
    const rect = Element.prototype.getBoundingClientRect;
    const style = window.getComputedStyle;
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) { read(); return cw.get!.call(this); },
    });
    Element.prototype.getBoundingClientRect = function (this: Element) { read(); return rect.call(this); };
    window.getComputedStyle = ((el: Element, pseudo?: string | null) => { read(); return style.call(window, el, pseudo); }) as typeof window.getComputedStyle;
    try {
      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
      const blocks = docOf(n);
      await act(async () => root!.render(<>{blocks.map((b) => <TableBlock key={b.id} block={b} onExpand={() => {}} />)}</>));
      const views = [...host.querySelectorAll('[data-block-id]')].map((f) => f.getAttribute('data-table-view'));
      return { layouts, views };
    } finally {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', cw);
      Element.prototype.getBoundingClientRect = rect;
      window.getComputedStyle = style;
    }
  }

  test('every table is measured in the same layouts: thirty tables cost no more layouts than two', async () => {
    narrowest = 500;
    const two = await mountCounting(2);
    await act(async () => root!.unmount());
    host!.remove();
    const thirty = await mountCounting(30);
    expect(thirty.layouts).toBe(two.layouts);
    expect(thirty.layouts).toBeLessThanOrEqual(4);
    // Measured together, each table still takes the view it takes alone.
    const alone: (string | null)[] = [];
    for (const kind of KINDS) {
      await act(async () => root!.unmount());
      host!.remove();
      alone.push(frame(await mount(kind, () => {})).getAttribute('data-table-view'));
    }
    expect(alone).toEqual(['scroll', 'blocks', 'blocks', 'scroll']);
    expect(thirty.views).toEqual(Array.from({ length: 30 }, (_, i) => alone[i % KINDS.length]!));
  });
});
