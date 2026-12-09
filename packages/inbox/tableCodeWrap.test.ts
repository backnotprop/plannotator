/**
 * Inline code in a message's table cell, and where a table that does not fit changes its view (the
 * "mobile-tables" study, 2026-12-08).
 *
 * What regresses if this fails: a column of file paths in a message's table shrinks to two or three characters a
 * line (it did at 768 px, and at 1440 px beside wider columns), or a table whose paths are kept whole runs off the
 * side with no hint. Wherever the code is kept whole the table that no longer fits must say so: below 1024 px it
 * takes the narrow-window views (TableBlock: scrolled with its first column pinned and "Open table", or blocks);
 * on a wider window the grid scrolls in its own scroller with the fade on the side that has more, while a grid
 * that fits draws exactly the plain grid it drew before.
 *
 * The cascade for the two selectors that style that code is read from inbox.css itself, at each width, and set
 * against the table's own query.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TABLE_QUERY } from '@plannotator/ui/components/blocks/useTableView';
import { tableLook } from '@plannotator/ui/components/blocks/tableLook';
import { tableShape } from '@plannotator/ui/components/blocks/tableShape';

const css = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

interface Rule { media: string | null; selectors: string[]; body: string }

/** Top-level rules and the rules one level inside @media, in source order. */
function rules(text: string): Rule[] {
  const out: Rule[] = [];
  let i = 0;
  const block = (from: number): number => {
    let depth = 0;
    for (let k = from; k < text.length; k++) {
      if (text[k] === '{') depth++;
      else if (text[k] === '}' && --depth === 0) return k;
    }
    return text.length;
  };
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    const prelude = text.slice(i, open).trim();
    const close = block(open);
    const inner = text.slice(open + 1, close);
    if (prelude.startsWith('@media')) {
      for (const r of rules(inner)) out.push({ ...r, media: prelude.slice(6).trim() });
    } else if (!prelude.startsWith('@')) {
      out.push({ media: null, selectors: prelude.split(/,(?![^(]*\))/).map((s) => s.trim().replace(/\s+/g, ' ')), body: inner });
    }
    i = close + 1;
  }
  return out;
}

interface Screen { width: number; height: number; coarse: boolean }

function matches(media: string, s: Screen): boolean {
  return media.split(/,(?![^(]*\))/).some((part) =>
    [...part.matchAll(/\(([^)]+)\)/g)].every(([, cond]) => {
      const [name, value] = cond!.split(':').map((x) => x.trim());
      const px = parseFloat(value ?? '');
      if (name === 'max-width') return s.width <= px;
      if (name === 'min-width') return s.width >= px;
      if (name === 'max-height') return s.height <= px;
      if (name === 'pointer') return (value === 'coarse') === s.coarse;
      if (name === 'hover') return (value === 'none') === s.coarse;
      return false;
    }),
  );
}

// The selectors that style a table cell's inline code in a message, least specific first: code inside a link or a
// path's wrapper in the cell (`nested`), and code straight in the cell (a sha, a name in backticks).
const SELECTORS = {
  nested: ['.ib-body :not(pre) > code', '.ib-body :is(th, td) :not(pre) > code'],
  direct: ['.ib-body :not(pre) > code', '.ib-body :is(th, td) > code'],
};

function wordBreak(s: Screen, where: keyof typeof SELECTORS = 'nested'): string | undefined {
  let value: string | undefined;
  let rank = -1;
  for (const r of rules(css)) {
    if (r.media && !matches(r.media, s)) continue;
    for (const sel of r.selectors) {
      const specificity = SELECTORS[where].indexOf(sel);
      const m = /word-break:\s*([^;]+)/.exec(r.body);
      if (specificity < 0 || !m || specificity < rank) continue;
      rank = specificity;
      value = m[1]!.trim();
    }
  }
  return value;
}

const SCREENS: Screen[] = [
  { width: 390, height: 844, coarse: true },
  { width: 844, height: 390, coarse: true },
  { width: 768, height: 1024, coarse: true },
  { width: 768, height: 1024, coarse: false },
  { width: 1000, height: 1300, coarse: true },
  { width: 1023, height: 768, coarse: false },
  { width: 1024, height: 768, coarse: true },
  { width: 1440, height: 900, coarse: false },
];

const PATHS = tableShape(['File', 'Change'], [['`packages/server/inbox-routes/upload-handler.ts`', 'Adds the cap']]);
const NONE = { start: false, end: false, bottom: false };

test('every width keeps a path whole in a table cell (no column two letters wide), the desktop included', () => {
  for (const s of SCREENS) {
    expect({ ...s, path: wordBreak(s, 'nested'), sha: wordBreak(s, 'direct') }).toEqual({ ...s, path: 'normal', sha: 'normal' });
  }
});

test('a table whose paths are kept whole and that does not fit says so: another view below 1024 px, the fade above', () => {
  for (const s of SCREENS) {
    if (matches(TABLE_QUERY, s)) continue;
    // A wide window: the plain grid, in its own sideways scroller, with the fade while more is to its right.
    const look = tableLook('grid', ['File', 'Change'], PATHS, false, { start: false, end: true, bottom: false });
    expect(look.scroller.className).toContain('overflow-x-auto');
    expect(look.frame).toContain('after:bg-gradient-to-l');
    expect(look.frame).toContain('after:opacity-100');
    // Scrolled to its end: the fade goes, the frame keeps its place for it.
    expect(tableLook('grid', ['File', 'Change'], PATHS, false, { start: true, end: false, bottom: false }).frame).toContain('after:opacity-0');
  }
  expect(matches(TABLE_QUERY, { width: 1023, height: 768, coarse: false })).toBe(true);
});

/** The z-index a top-level rule gives `selector`, read from inbox.css. */
function zIndex(selector: string): number {
  const rule = rules(css).find((r) => !r.media && r.selectors.includes(selector) && /z-index:/.test(r.body));
  return Number(/z-index:\s*(\d+)/.exec(rule?.body ?? '')?.[1] ?? NaN);
}

test('an opened table is drawn above the docked sidebar and the peek\'s edge, in the thread and beside a file', () => {
  // The dialog is centred in the window, so on a wide one it reaches over the sidebar's column; the layer that
  // holds it (the thread's scroll area, or the file area beside it) shares the shell's layer with the sidebar.
  const sidebar = Math.max(zIndex('.ib-sb-panel'), zIndex('.ib-peek-strip'));
  expect(sidebar).toBeGreaterThan(0);
  expect(zIndex('.ib-pbody:has([data-popout])')).toBeGreaterThan(sidebar);
  expect(zIndex('.ib-view .ib-docarea:has([data-popout])')).toBeGreaterThan(sidebar);
});

test('a wide window\'s grid that fits is the plain grid it always was: no fade, the same classes', () => {
  expect(matches(TABLE_QUERY, { width: 1024, height: 768, coarse: true })).toBe(false);
  const look = tableLook('grid', ['File', 'Change'], PATHS, false, NONE);
  expect(look.frame).toBe('relative my-4');
  expect(look.scroller).toEqual({ className: 'overflow-x-auto' });
});
