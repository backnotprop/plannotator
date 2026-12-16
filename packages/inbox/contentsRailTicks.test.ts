/**
 * A document's contents rail in the Inbox sits in the thread rail's band (contentsRailFit.ts, ui's `fit`; the owner,
 * 2026-11-30, "Same band as the thread rail") and, closed, draws its ticks at the thread rail's lengths
 * (thread/tickEntries.ts; "slim those ... to the shorter ticks ... We should use the same length"): the document's
 * top headings rest at TICK_REST, each level below a pixel shorter (so it still reads as an outline); focus on a
 * tick grows it and its neighbours to the thread rail's grown lengths, toward the text, from one end 18 px into the
 * band, as a thread's ticks do. Open, the panel's lines keep their own lengths by level, ending at the same place
 * and growing toward the text too (the owner: "They should be growing inward to the left").
 *
 * A host that passes no `fit` (Workspaces) draws the rail as before: none of this applies, its ticks are origin/main's.
 *
 * The sheet's lengths and places are worked out here from its rules (custom properties, the closed translate and
 * scale, the line's width, the tick's padding) and the variables the rail sets for a fit, as the browser resolves
 * them; the real browser check is tests/e2e/inbox-contents.spec.ts.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contentsRailFitStyle } from '../ui/components/contentsRailFit';
import { INBOX_CONTENTS_RAIL_FIT } from './contentsRailFit';
import { TICK_BAND, TICK_TEXT_GAP, tickEndIn } from './thread/tickBand';
import { TICK_REST, tickLength } from './thread/tickEntries';

const css = readFileSync(join(import.meta.dir, '../ui/contents-rail.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The sheet's top-level rules (at-rule blocks skipped): each selector of a rule, with its declarations. */
function rules(): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  let at = 0;
  while (at < css.length) {
    const open = css.indexOf('{', at);
    if (open < 0) break;
    const head = css.slice(at, open).trim();
    let depth = 1;
    let close = open + 1;
    for (; close < css.length && depth > 0; close++) {
      if (css[close] === '{') depth++;
      else if (css[close] === '}') depth--;
    }
    const body = css.slice(open + 1, close - 1);
    at = close;
    if (head.startsWith('@')) continue;
    const decls = new Map<string, string>();
    for (const part of body.split(';')) {
      const colon = part.indexOf(':');
      if (colon > 0) decls.set(part.slice(0, colon).trim(), part.slice(colon + 1).trim().replace(/\s+/g, ' '));
    }
    for (const selector of head.split(/,(?![^(]*\))/)) {
      const key = selector.trim().replace(/\s+/g, ' ');
      out.set(key, new Map([...(out.get(key) ?? []), ...decls]));
    }
  }
  return out;
}

const sheet = rules();
const of = (selector: string) => sheet.get(selector) ?? new Map<string, string>();
const MARKER = '.pn-contents-rail-marker';
const LINE = '.pn-contents-rail-line';

/** The lens rules a tick `distance` from the focused one gets, on its side `after` (or before) the focused tick. */
function lensSelector(distance: number, after: boolean): string {
  if (distance === 0) return `${MARKER}:focus-visible ${LINE}`;
  if (after) return `${MARKER}:focus-visible${` + ${MARKER}`.repeat(distance)} ${LINE}`;
  return `${MARKER}:has(${`+ ${MARKER} `.repeat(distance - 1)}+ ${MARKER}:focus-visible) ${LINE}`;
}

/** A number (lengths in px, their unit dropped) from a `calc()` of numbers, `max()`, `min()` and `var()`s (each resolved from `vars`). */
function evaluate(expression: string, vars: Map<string, string>): number {
  let text = expression;
  for (let i = 0; i < 5 && text.includes('var('); i++) {
    text = text.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
      const value = vars.get(name);
      if (value === undefined) throw new Error(`${name} is not set`);
      return value;
    });
  }
  const js = text.replace(/(\d)px/g, '$1').replace(/calc\(/g, '(').replace(/max\(/g, 'Math.max(').replace(/min\(/g, 'Math.min(');
  if (!/^[\d\s.+\-*/(),]*$/.test(js.replace(/Math\.(max|min)/g, ''))) throw new Error(`cannot evaluate ${expression}`);
  return Function(`return (${js});`)() as number;
}

const RAIL = '.pn-contents-rail';
const FIT = `${RAIL}[data-fit]`;
const round = (n: number) => Math.round(n * 100) / 100;
/** The variables the rail sets on itself for the Inbox's fit (its inline style, over the sheet's `.pn-contents-rail`). */
const FIT_VARS = new Map(Object.entries(contentsRailFitStyle(INBOX_CONTENTS_RAIL_FIT)));

/** A tick's line as drawn in the dock (px from the dock's left edge, its length): heading `level`, `depth` below the
 * document's top headings, `lens` the focus lens rule it gets (if any), `fit` with the Inbox's fit (else a host
 * without one). The tick starts the line at its own padding; the transform moves it, then scales it about its
 * `transform-origin` (its left end without a fit, its right end with one). */
function drawn(state: 'closed' | 'open', level: number, depth: number, lens?: string, fit = true): { start: number; length: number } {
  const vars = new Map<string, string>();
  const line = fit ? `${FIT} ${LINE}` : LINE;
  const closedLine = fit ? `${FIT}:not([data-revealed]) ${LINE}` : `${RAIL}:not([data-revealed]) ${LINE}`;
  const sources = [RAIL, MARKER, `${MARKER}[data-level="${level}"]`, `${MARKER}[data-depth="${depth}"]`, LINE, line, ...(state === 'closed' ? [closedLine] : []), ...(lens ? [lens] : [])];
  for (const selector of sources) {
    for (const [name, value] of of(selector)) if (name.startsWith('--')) vars.set(name, value);
    if (selector === RAIL && fit) for (const [name, value] of FIT_VARS) vars.set(name, value);
  }
  const rule = (selector: string, property: string) => of(selector).get(property);
  const transform = (state === 'closed' ? rule(closedLine, 'transform') : undefined) ?? rule(line, 'transform') ?? rule(LINE, 'transform') ?? '';
  const parts = /^(?:translateX\((.*)\) )?scaleX\((.*)\)$/.exec(transform);
  if (!parts) throw new Error(`no [translateX()] scaleX() for the ${state} line: ${transform}`);
  const width = evaluate(rule(line, 'width') ?? rule(LINE, 'width') ?? '', vars);
  const padding = evaluate((fit ? rule(`${FIT} .pn-contents-rail-tick`, 'padding-inline-start') : undefined) ?? rule('.pn-contents-rail-tick', 'padding-inline-start') ?? '', vars);
  const origin = rule(line, 'transform-origin') ?? rule(LINE, 'transform-origin') ?? '';
  if (!/^(left|right) center$/.test(origin)) throw new Error(`unknown transform-origin ${origin}`);
  const scale = evaluate(parts[2]!, vars);
  const shift = parts[1] === undefined ? 0 : evaluate(parts[1], vars);
  return {
    start: round(padding + shift + (origin.startsWith('right') ? width * (1 - scale) : 0)),
    length: round(width * scale),
  };
}
const lineLength = (state: 'closed' | 'open', level: number, depth: number, lens?: string) => drawn(state, level, depth, lens).length;
const DOCK = evaluate(FIT_VARS.get('--pn-contents-dock-width') ?? '', new Map());
/** The band the dock starts at: its left edge is the text's (the column stops this far short of the page's edge). */
const BAND = INBOX_CONTENTS_RAIL_FIT.band;

// A host without `fit` (Workspaces): the values are origin/main's before `fit` came (2026-11-30), read from its
// sheet: closed as open, an H1's line 16 px at rest (26 px x 0.6154), 26 when focused, 4 px into the 36 px dock.
test('without a fit the closed ticks are as before: the open lengths and places, no short ticks', () => {
  const plain = (state: 'closed' | 'open', level: number, lens?: string) => drawn(state, level, level - 1, lens, false);
  expect([1, 2, 3, 4].map((level) => plain('closed', level))).toEqual([
    { start: 4, length: 16 },
    { start: 4, length: 13.54 },
    { start: 4, length: 11.08 },
    { start: 4, length: 8.62 },
  ]);
  expect([1, 2, 3, 4].map((level) => plain('closed', level, lensSelector(0, true)).length)).toEqual([26, 22, 18, 14]);
  expect(plain('closed', 2, lensSelector(1, true))).toEqual({ start: 4, length: 19.46 });
  for (const lens of [undefined, lensSelector(0, true), lensSelector(2, false)]) {
    for (const level of [1, 2, 3, 4]) expect(plain('closed', level, lens)).toEqual(plain('open', level, lens));
  }
  expect(evaluate(of(RAIL).get('--pn-contents-dock-width') ?? '', new Map())).toBe(36);
  // No closed-only rule for the line outside a fit's.
  expect([...sheet.keys()].filter((selector) => selector.includes(':not([data-revealed])') && selector.endsWith(LINE) && !selector.startsWith(FIT))).toEqual([]);
});

test("closed, the document's top headings rest at the thread rail's length, whatever their level", () => {
  for (const level of [1, 2, 3, 4]) expect(lineLength('closed', level, 0)).toBe(TICK_REST);
});

test('closed, each level below the top is a pixel shorter, so the short ticks still read as an outline', () => {
  expect([0, 1, 2, 3].map((depth) => lineLength('closed', depth + 1, depth))).toEqual([6, 5, 4, 3]);
  // A document whose top headings are H2: its H3s are one level below them.
  expect(lineLength('closed', 3, 1)).toBe(5);
});

test('closed, focus grows the tick and its neighbours to the thread rail\'s grown lengths, on both sides, at every depth', () => {
  for (const after of [true, false]) {
    for (const depth of [0, 1, 2, 3]) {
      const grown = [0, 1, 2, 3].map((distance) => lineLength('closed', depth + 1, depth, lensSelector(distance, after)));
      expect(grown).toEqual([0, 1, 2, 3].map((distance) => tickLength(distance, Number.POSITIVE_INFINITY)));
    }
  }
});

test("the open panel's lines keep their own lengths: longer by level, not the closed rail's, the longest a grown tick's", () => {
  expect([1, 2, 3, 4].map((level) => Math.round(lineLength('open', level, level - 1)))).toEqual([10, 8, 7, 5]);
  expect(lineLength('open', 1, 0, lensSelector(0, true))).toBe(16);
});

// The owner, 2026-11-30: "it should be a little bit more to the right ... it shouldn't be so close to the content",
// then "Same band as the thread rail": the thread's 30 px band, its ticks ending 18 px into it.
test('closed, every tick ends where a thread\'s does: 12 px from the text and 12 px from the page\'s edge at rest', () => {
  expect(BAND).toBe(TICK_BAND);
  for (const depth of [0, 1, 2, 3]) {
    const line = drawn('closed', depth + 1, depth);
    expect(line.start + line.length).toBe(tickEndIn(TICK_BAND));
  }
  const top = drawn('closed', 1, 0);
  expect(top.start).toBe(12);
  expect(BAND - (top.start + top.length)).toBe(12);
});

test('closed, a focused tick and its neighbours grow toward the text from that end, the longest 2 px short of it', () => {
  for (const after of [true, false]) {
    for (const depth of [0, 1, 2, 3]) {
      for (const distance of [0, 1, 2, 3]) {
        const line = drawn('closed', depth + 1, depth, lensSelector(distance, after));
        expect(line.start + line.length).toBe(tickEndIn(TICK_BAND));
        expect(line.start).toBeGreaterThanOrEqual(TICK_TEXT_GAP);
      }
    }
  }
  expect(drawn('closed', 1, 0, lensSelector(0, true)).start).toBe(TICK_TEXT_GAP);
});

// The owner, on the open rail full screen: "Why are they growing outward to the right? They should be growing inward
// to the left when hovering."
test("open, the panel's lines end where the closed ticks do and grow toward the text, the longest 2 px short of it", () => {
  expect(DOCK).toBe(22);
  for (const lens of [undefined, lensSelector(0, true), lensSelector(1, false), lensSelector(2, true), lensSelector(3, false)]) {
    for (const level of [1, 2, 3, 4]) {
      const line = drawn('open', level, level - 1, lens);
      expect(line.start + line.length).toBe(tickEndIn(TICK_BAND));
      expect(line.start).toBeGreaterThanOrEqual(TICK_TEXT_GAP);
    }
  }
  expect(drawn('open', 1, 0, lensSelector(0, true)).start).toBe(TICK_TEXT_GAP);
});

test('closed, the pointer takes the dock from 6 px past the text, so resting just past a line opens nothing', () => {
  expect(evaluate(FIT_VARS.get('--pn-contents-hit-start') ?? '', new Map())).toBe(6);
  const hit = of(`${FIT}:not([data-revealed]) ${MARKER}::before`);
  expect(hit.get('inset-inline')).toBe('var(--pn-contents-hit-start) 0');
  expect(hit.get('pointer-events')).toBe('auto');
  expect(of(`${FIT}:not([data-revealed]) ${MARKER}`).get('pointer-events')).toBe('none');
  // Every resting tick is inside it: it starts 12 px in.
  expect(drawn('closed', 1, 0).start).toBeGreaterThanOrEqual(6);
});
