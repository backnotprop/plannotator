/**
 * Where a message's table keeps inline code whole, and when a wide window's grid says it has more to its right.
 *
 * What regresses if this fails:
 *  - The keep-whole rule (inbox.css, "Inline code in a table cell") reaches a raw HTML table in a message: that
 *    table has no scroller of its own, so a 200-character hash kept whole made the whole thread pane scroll
 *    sideways. Or it stops reaching the markdown table (TableBlock) or the opened table, and a column of paths
 *    shrinks to two or three characters a line again.
 *  - The grid's fade (useGridEdges) shows on a table that fits, or does not show on one with more to its right,
 *    or stays once it is scrolled to its end. (The fade's painting is checked in a browser:
 *    tests/e2e/inbox-table-desktop.spec.ts.)
 *
 * DOM-gated (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import React, { useRef } from 'react';
import { act } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import type { Block } from '@plannotator/ui/types';
import { TableBlock } from '@plannotator/ui/components/blocks/TableBlock';
import { useGridEdges } from '@plannotator/ui/components/blocks/TableScroll';
import type { TableEdges } from '@plannotator/ui/components/blocks/tableLook';

const hasDom = typeof document !== 'undefined';

/** The selectors of every top-level rule in inbox.css that keeps code's words whole (`word-break: normal`). */
const keepWhole = (() => {
  const css = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  // The `}` before a rule is looked behind, not taken: taking it hid every second rule of a run of rules.
  for (const m of css.matchAll(/(?:^|(?<=\}))\s*([^{}@]+)\{([^{}]*)\}/g)) {
    if (!/word-break:\s*normal/.test(m[2]!)) continue;
    for (const sel of m[1]!.split(/,(?![^(]*\))/)) if (/\bcode\s*$/.test(sel.trim())) out.push(sel.trim());
  }
  return out;
})();

const TABLE = [
  '| File | Commit |',
  '| --- | --- |',
  '| `packages/server/inbox-routes/upload-handler.ts` | `9f2c1e7a4b3d5e6f7081a2b3c4d5e6f708192a3b` |',
].join('\n');
const BLOCK = { id: 'block-2', type: 'table', content: TABLE, order: 2, startLine: 1 } as Block;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function render(node: React.ReactNode) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

const kept = (code: Element) => keepWhole.some((sel) => code.matches(sel));

describe.skipIf(!hasDom)('inline code kept whole in a message table', () => {
  test('a markdown table and the opened table keep it whole; a raw HTML table does not', async () => {
    expect(keepWhole.length).toBeGreaterThan(0);
    const el = await render(
      <div className="ib-body">
        <TableBlock block={BLOCK} />
        {/* What HtmlBlock draws for an author's raw <table>: no scroller of its own. */}
        <div data-block-id="block-3" data-block-type="html" className="html-block">
          <table><tbody><tr><td><code>9f2c1e7a4b3d5e6f7081a2b3c4d5e6f708192a3b9f2c1e7a4b3d5e6f7081a2b3c4d5e6f708192a3b</code></td></tr></tbody></table>
        </div>
        {/* The opened table (TablePopout), portaled into the message's Viewer. */}
        <div data-popout="true" data-block-id="block-2">
          <table><tbody><tr><td><a href="#x"><code>apps/hook/server/config/defaults.ts</code></a></td></tr></tbody></table>
        </div>
      </div>,
    );
    const markdown = [...el.querySelectorAll('[data-block-type="table"] td code')];
    expect(markdown.length).toBe(2);
    expect(markdown.map(kept)).toEqual([true, true]);
    expect(kept(el.querySelector('[data-popout] code')!)).toBe(true);
    expect(kept(el.querySelector('[data-block-type="html"] code')!)).toBe(false);
  });
});

describe.skipIf(!hasDom)('the wide grid\'s edges', () => {
  /** A scroller of `content` px inside `box` px, scrolled to `left`. */
  function geometry(el: HTMLElement, content: number, box: number, left: number) {
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: content });
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: box });
    Object.defineProperty(el, 'scrollLeft', { configurable: true, writable: true, value: left });
  }

  let edges: (TableEdges & { read: () => void }) | null = null;
  let scroller: HTMLDivElement | null = null;
  function Grid({ on }: { on: boolean }) {
    const scrollerRef = useRef<HTMLDivElement | null>(null);
    const tableRef = useRef<HTMLTableElement | null>(null);
    edges = useGridEdges(on, scrollerRef, tableRef);
    return <div ref={(n) => { scrollerRef.current = n; scroller = n; if (n && !n.dataset.sized) { n.dataset.sized = '1'; geometry(n, 1400, 900, 0); } }}><table ref={tableRef} /></div>;
  }

  test('more to the right: the end has more; scrolled to its end: none; a grid that fits: nothing at all', async () => {
    await render(<Grid on />);
    expect({ start: edges!.start, end: edges!.end }).toEqual({ start: false, end: true });
    geometry(scroller!, 1400, 900, 500);
    await act(async () => edges!.read());
    expect({ start: edges!.start, end: edges!.end }).toEqual({ start: true, end: false });
    geometry(scroller!, 900, 900, 0);
    await act(async () => edges!.read());
    expect({ start: edges!.start, end: edges!.end }).toEqual({ start: false, end: false });
  });

  test('off (a narrow window, another view): nothing, however wide the table', async () => {
    await render(<Grid on={false} />);
    expect({ start: edges!.start, end: edges!.end }).toEqual({ start: false, end: false });
  });
});
