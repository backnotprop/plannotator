/**
 * A stack's page, Choose a range: a picked layer must read as picked. What regressed: the picked rows took the
 * sidebar's current-page card (--ib-cur-bg), which under Soft (dark's default) is the page's own surface, so in dark
 * the picked layers looked like the unpicked ones.
 *
 * The stylesheets are read as shipped and each fill is followed through the Inbox's tokens (its Soft switches as dark
 * and light set them) down to the palette's own colours, so the test compares what the window would paint.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseSheet } from '../../ui/scripts/build-inbox-thread-css';

type Rule = Pick<ReturnType<typeof parseSheet>, 'walkDecls'>;

const inbox = parseSheet(readFileSync(resolve(import.meta.dir, '../inbox.css'), 'utf8'));
const prs = parseSheet(readFileSync(resolve(import.meta.dir, 'prs.css'), 'utf8'));

const INVALID = Symbol('invalid');
type Resolved = string | typeof INVALID;

/** The Inbox's custom properties for one mode: its top-level `.pn-inbox` rules, then light's own where light. */
function tokens(mode: 'dark' | 'light'): Map<string, string> {
  const out = new Map<string, string>();
  const take = (rule: Rule) => rule.walkDecls(/^--/, (decl) => { out.set(decl.prop, decl.value.trim()); });
  inbox.each((node) => {
    if (node.type !== 'rule') return;
    const selectors = node.selectors.map((s) => s.trim());
    if (selectors.includes('.pn-inbox')) take(node);
  });
  if (mode === 'light') {
    inbox.each((node) => {
      if (node.type === 'rule' && node.selectors.some((s) => s.trim() === ':root.light .pn-inbox')) take(node);
    });
  }
  prs.each((node) => {
    if (node.type === 'rule' && node.selector.trim() === '.ib-prs') take(node);
  });
  return out;
}

/** The next balanced `var(...)` in a value: its span, name and fallback. */
function nextVar(value: string): { start: number; end: number; name: string; fallback?: string } | null {
  const start = value.indexOf('var(');
  if (start === -1) return null;
  let depth = 0;
  let comma = -1;
  for (let i = start + 3; i < value.length; i++) {
    const ch = value[i];
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) {
      const inner = value.slice(start + 4, i);
      const name = (comma === -1 ? inner : value.slice(start + 4, comma)).trim();
      const fallback = comma === -1 ? undefined : value.slice(comma + 1, i).trim();
      return { start, end: i + 1, name, fallback };
    } else if (ch === ',' && depth === 1 && comma === -1) comma = i;
  }
  throw new Error(`unbalanced var() in ${value}`);
}

/**
 * Substitute every var() the Inbox defines. A Soft switch (`--ib-soft-*`) is on when empty and makes its declaration
 * invalid when `initial`, so the var() that read it falls back, as CSS does. A palette colour (--card, --primary)
 * stays as itself.
 */
function resolveValue(value: string, map: Map<string, string>, seen: string[] = []): Resolved {
  let rest = value;
  let out = '';
  for (let found = nextVar(rest); found; found = nextVar(rest)) {
    out += rest.slice(0, found.start);
    rest = rest.slice(found.end);
    const own = map.get(found.name);
    let got: Resolved;
    if (seen.includes(found.name)) throw new Error(`cycle at ${found.name}`);
    if (own === undefined) got = found.fallback !== undefined ? resolveValue(found.fallback, map, seen) : `var(${found.name})`;
    else if (own === 'initial') got = INVALID;
    else got = resolveValue(own, map, [...seen, found.name]);
    if (got === INVALID && found.fallback !== undefined) got = resolveValue(found.fallback, map, seen);
    if (got === INVALID) return INVALID;
    out += got;
  }
  return (out + rest).replace(/\s+/g, ' ').trim();
}

/** The background a prs.css rule with exactly this selector paints. */
function backgroundOf(selector: string): string {
  let value: string | undefined;
  prs.walkRules((rule) => {
    if (!rule.selectors.map((s) => s.trim()).includes(selector)) return;
    rule.walkDecls('background', (decl) => { value = decl.value; });
  });
  if (value === undefined) throw new Error(`no background for ${selector}`);
  return value;
}

for (const mode of ['dark', 'light'] as const) {
  test(`a picked layer is filled apart from the page and from a hovered layer (${mode})`, () => {
    const map = tokens(mode);
    const paint = (selector: string) => resolveValue(backgroundOf(selector), map);
    const page = paint('.ib-prs');
    const picked = paint('.ib-prst-row[data-picked]');
    const pickedHover = paint('.ib-prst-row[data-picked]:hover');
    const hovered = paint('.ib-prst-row:hover');

    expect(page).not.toBe(INVALID);
    for (const fill of [picked, pickedHover]) {
      expect(fill).not.toBe(INVALID);
      expect(fill).not.toMatch(/^(none|transparent)$/);
      // The page's own surface is no fill at all: the picked layer would read as unpicked.
      expect(fill).not.toBe(page);
    }
    // Pointing at an unpicked layer must not look like picking it.
    expect(picked).not.toBe(hovered);
  });
}
