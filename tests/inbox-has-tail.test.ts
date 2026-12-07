/**
 * No rule in the Inbox window's sheets puts a `:has()` before a part that matches anything (`*`, or only `:not()`s),
 * as in `.ib-nrow > .ib-l2:has(> .ib-lend) > :not(.ib-lend)`. Chrome cannot narrow what such a rule may change, so
 * adding any element anywhere restyled the whole page: about 180 ms per added element on an expanded 250-message
 * thread, which made scrolling it, Expand all and Send slow. Ask with a class the component sets instead (rowTwoLines.css
 * `.ib-l2-end`). What regresses if this fails: a sheet the window ships gains a rule of that shape.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { normalizeSelector, rewriteInboxCss } from '../build/inbox-page-marks';

const repoRoot = resolve(import.meta.dir, '..');
const ENTRY = join(repoRoot, 'apps/inbox/index.css');

/** The window's own sheets: every relative `@import` of its entry, followed. */
function windowSheets(file = ENTRY, seen = new Set<string>()): string[] {
  if (seen.has(file)) return [];
  seen.add(file);
  const css = readFileSync(file, 'utf8');
  const nested = [...css.matchAll(/@import\s+["'](\.{1,2}\/[^"']+\.css)["']/g)].flatMap((m) => windowSheets(resolve(dirname(file), m[1]!), seen));
  return [file, ...nested];
}

/** Every style rule's selectors in `css` (comments out, at-rule preludes skipped). */
function selectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  const out: string[] = [];
  for (const m of text.matchAll(/([^{};]+)\{/g)) {
    const prelude = m[1]!.trim();
    if (!prelude || prelude.startsWith('@')) continue;
    out.push(...splitTop(prelude, (c) => c === ',').map(normalizeSelector));
  }
  return out;
}

/** `text` cut where `at` says, outside brackets and parentheses. */
function splitTop(text: string, at: (c: string) => boolean): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = '';
  for (const c of text) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (depth === 0 && at(c)) {
      parts.push(part);
      part = '';
    } else part += c;
  }
  parts.push(part);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** A selector's compound selectors, left to right (the combinators dropped). */
const compounds = (selector: string) => splitTop(selector, (c) => /[\s>+~]/.test(c));

/** A compound that matches any element: `*` and `:not()`s only (a pseudo-element after them changes nothing). */
function matchesAnything(compound: string): boolean {
  let rest = compound.replace(/::[\w-]+(\([^)]*\))?$/, '');
  for (;;) {
    const next = rest.replace(/^\*/, '').replace(/^:not\((?:[^()]|\([^()]*\))*\)/, '');
    if (next === rest) break;
    rest = next;
  }
  return rest === '';
}

/** The shape that restyles the whole page: a `:has()` before the last compound, and that compound matches anything. */
function hasBeforeAnything(selector: string): boolean {
  const parts = compounds(selector);
  return parts.length > 1 && parts.slice(0, -1).some((p) => p.includes(':has(')) && matchesAnything(parts[parts.length - 1]!);
}

describe('a :has() before a part that matches anything', () => {
  test('the check knows the shape', () => {
    expect(hasBeforeAnything('.ib-nrow > .ib-l2:not(.ib-l2-lead):has(> .ib-lend) > :not(.ib-lend)')).toBe(true);
    expect(hasBeforeAnything('.a:has(.b) *')).toBe(true);
    expect(hasBeforeAnything('.a:has(.b) > *:not(.c):not(:is(.d, .e))')).toBe(true);
    expect(hasBeforeAnything('.a:has(.b) > :not(.c)::before')).toBe(true);
    expect(hasBeforeAnything('.ib-nrow > .ib-l2.ib-l2-end:not(.ib-l2-lead) > :not(.ib-lend)')).toBe(false);
    expect(hasBeforeAnything('.ib-nrow > .ib-l2:has(> .ib-lend) .ib-title')).toBe(false);
    expect(hasBeforeAnything('.ib-rw:has(> .ib-nrow > .ib-l2 > .ib-lend)')).toBe(false);
    expect(hasBeforeAnything('.a:has(.b) > :not(.c).d')).toBe(false);
  });

  test('no sheet the window ships has one', () => {
    const found = windowSheets().flatMap((file) =>
      selectors(rewriteInboxCss(readFileSync(file, 'utf8')).css)
        .filter(hasBeforeAnything)
        .map((s) => `${file.slice(repoRoot.length + 1)}: ${s}`),
    );
    expect(found).toEqual([]);
  });
});
