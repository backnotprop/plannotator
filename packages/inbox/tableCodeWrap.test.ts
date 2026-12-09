/**
 * Inline code in a message's table cell, and where a table that does not fit changes its view (the
 * "mobile-tables" study, 2026-12-08).
 *
 * What regresses if this fails: a table on a tablet runs off the side with no hint. Where the Inbox keeps a table
 * cell's code whole (a path no longer breaks anywhere, so its column cannot shrink to fit), the table must also
 * take the narrow-window views (TableBlock: scrolled with its first column pinned and "Open table", or blocks);
 * at 768 px a four-column table with a long path once overflowed its plain scroller, its last two columns off
 * screen. And a wide window keeps the code's "break anywhere" and the plain grid it drew before.
 *
 * The cascade for the two selectors that style that code is read from inbox.css itself, at each width, and set
 * against the table's own query.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TABLE_QUERY } from '@plannotator/ui/components/blocks/useTableView';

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

// The two selectors that style a table cell's inline code in a message, least specific first.
const SELECTORS = ['.ib-body :not(pre) > code', '.ib-body :is(th, td) :not(pre) > code'];

function wordBreak(s: Screen): string | undefined {
  let value: string | undefined;
  let rank = -1;
  for (const r of rules(css)) {
    if (r.media && !matches(r.media, s)) continue;
    for (const sel of r.selectors) {
      const specificity = SELECTORS.indexOf(sel);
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

test('wherever a table cell keeps its code whole, a table that does not fit scrolls or becomes blocks', () => {
  for (const s of SCREENS) {
    if (wordBreak(s) === 'normal') expect({ ...s, tableViews: matches(TABLE_QUERY, s) }).toEqual({ ...s, tableViews: true });
  }
});

test('a phone and a tablet keep a path whole in a table cell (no column two letters wide)', () => {
  expect(wordBreak({ width: 390, height: 844, coarse: true })).toBe('normal');
  expect(wordBreak({ width: 768, height: 1024, coarse: true })).toBe('normal');
  expect(wordBreak({ width: 1000, height: 1300, coarse: false })).toBe('normal');
});

test('a wide window is unchanged: code breaks anywhere and every table is the plain grid', () => {
  expect(wordBreak({ width: 1024, height: 768, coarse: true })).toBe('break-word');
  expect(wordBreak({ width: 1440, height: 900, coarse: false })).toBe('break-word');
  expect(matches(TABLE_QUERY, { width: 1024, height: 768, coarse: true })).toBe(false);
});
