/**
 * A document's closed contents rail (ui's contents-rail.css) draws its ticks at the Inbox thread rail's lengths
 * (thread/tickEntries.ts): the owner, 2026-11-30, "slim those, even on all documents, to the shorter ticks ...
 * We should use the same length." The document's top headings rest at TICK_REST, each level below a pixel shorter
 * (so it still reads as an outline); focus on a tick grows it and its neighbours to the thread rail's grown lengths.
 * The open panel's lines keep their own, longer lengths. Closed, the ticks sit in the dock's middle (the 6 px one
 * centred, the rest on its left edge); open, the lines start 4 px into the dock as before. The sheet's lengths and
 * places are worked out here from its rules (custom properties, the closed translate and scale, the line's width,
 * the tick's padding), as the browser resolves them; the real browser check is tests/e2e/inbox-contents.spec.ts.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** A number (lengths in px, their unit dropped) from a `calc()` of numbers, `max()` and `var()`s (each resolved from `vars`). */
function evaluate(expression: string, vars: Map<string, string>): number {
  let text = expression;
  for (let i = 0; i < 5 && text.includes('var('); i++) {
    text = text.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
      const value = vars.get(name);
      if (value === undefined) throw new Error(`${name} is not set`);
      return value;
    });
  }
  const js = text.replace(/(\d)px/g, '$1').replace(/calc\(/g, '(').replace(/max\(/g, 'Math.max(');
  if (!/^[\d\s.+\-*/(),]*$/.test(js.replace(/Math\.max/g, ''))) throw new Error(`cannot evaluate ${expression}`);
  return Function(`return (${js});`)() as number;
}

const RAIL = '.pn-contents-rail';
const CLOSED_LINE = `${RAIL}:not([data-revealed]) ${LINE}`;
const round = (n: number) => Math.round(n * 100) / 100;

/** A tick's line as drawn in the dock (px from the dock's left edge, its length): heading `level`, `depth` below the
 * document's top headings, `lens` the focus lens rule it gets (if any). The tick starts the line at its own padding;
 * the transform moves it, then scales it from its left end. */
function drawn(state: 'closed' | 'open', level: number, depth: number, lens?: string): { start: number; length: number } {
  const vars = new Map<string, string>();
  const sources = [RAIL, MARKER, `${MARKER}[data-level="${level}"]`, `${MARKER}[data-depth="${depth}"]`, LINE, ...(state === 'closed' ? [CLOSED_LINE] : []), ...(lens ? [lens] : [])];
  for (const selector of sources) {
    for (const [name, value] of of(selector)) if (name.startsWith('--')) vars.set(name, value);
  }
  const transform = (state === 'closed' ? of(CLOSED_LINE) : of(LINE)).get('transform') ?? '';
  const parts = /^translateX\((.*)\) scaleX\((.*)\)$/.exec(transform);
  if (!parts) throw new Error(`no translateX() scaleX() for the ${state} line: ${transform}`);
  const width = /^(\d+(?:\.\d+)?)px$/.exec(vars.get('--pn-contents-line-width') ?? '');
  if (!width) throw new Error('no line width');
  const padding = /^(\d+)px$/.exec(of('.pn-contents-rail-tick').get('padding-inline-start') ?? '');
  if (!padding) throw new Error('no tick padding');
  return {
    start: round(Number(padding[1]) + evaluate(parts[1]!, vars)),
    length: round(Number(width[1]) * evaluate(parts[2]!, vars)),
  };
}
const lineLength = (state: 'closed' | 'open', level: number, depth: number, lens?: string) => drawn(state, level, depth, lens).length;
const DOCK = evaluate(of(RAIL).get('--pn-contents-dock-width') ?? '', new Map());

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

test("the open panel's lines keep their own lengths: longer by level, not the closed rail's", () => {
  expect([1, 2, 3, 4].map((level) => Math.round(lineLength('open', level, level - 1)))).toEqual([16, 14, 11, 9]);
  expect(lineLength('open', 1, 0, lensSelector(0, true))).toBe(26);
});

// The owner, 2026-11-30, on the short ticks at the dock's left edge: "it should be a little bit more to the right.
// Probably centered within that little red box ... it shouldn't be so close to the content."
test("closed, the ticks sit in the dock's middle: the top heading's tick centred, every tick on its left edge", () => {
  expect(DOCK).toBe(36);
  const top = drawn('closed', 1, 0);
  expect(top.start + top.length / 2).toBe(DOCK / 2);
  for (const depth of [0, 1, 2, 3]) expect(drawn('closed', depth + 1, depth).start).toBe(15);
});

test('closed, a focused tick and its neighbours grow away from the text and stay inside the dock', () => {
  for (const depth of [0, 1, 2, 3]) {
    for (const distance of [0, 1, 2, 3]) {
      const line = drawn('closed', depth + 1, depth, lensSelector(distance, true));
      expect(line.start).toBe(15);
      expect(line.start + line.length).toBeLessThanOrEqual(DOCK - 5);
    }
  }
});

test("open, the panel's lines start 4 px into the dock, where they always have", () => {
  for (const level of [1, 2, 3, 4]) expect(drawn('open', level, level - 1).start).toBe(4);
});
