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

/**
 * No rule picks any element or any span after a `+` or `~` whose left part names no class, id or attribute
 * (`* + *`, `span + span`, `:not(:empty) ~ *`). With one such rule, adding or removing an element next to the open
 * thread's messages restyled every message: about 340 ms per Send on an expanded 250-message thread (a narrow subject
 * such as `li + li` costs little and is left alone). `:not(:first-child)` (in `:where()` to keep the weight) or
 * `:nth-child(1 of …)` say the same without it.
 */
const SELECTOR_ARGS = /:(?:not|is|where|nth-child|nth-last-child)\(/g;

/** `selector` cut into compounds and the combinators between them, outside brackets and parentheses. */
function steps(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let part = '';
  let comb = '';
  for (const c of selector) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (depth === 0 && /[\s>+~]/.test(c)) {
      if (c.trim()) comb = c;
      else if (!comb) comb = ' ';
      continue;
    }
    if (comb && part) {
      out.push(part, comb.trim() || ' ');
      part = '';
    }
    comb = '';
    part += c;
  }
  if (part) out.push(part);
  return out;
}

/** The selector lists inside `:not()`, `:is()`, `:where()` and `:nth-child(… of …)` (not `:has()`: its own check). */
function innerSelectors(selector: string): string[] {
  const out: string[] = [];
  for (const m of selector.matchAll(SELECTOR_ARGS)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    for (; i < selector.length && depth > 0; i++) {
      if (selector[i] === '(') depth++;
      else if (selector[i] === ')') depth--;
    }
    const arg = selector.slice(start, i - 1);
    const list = m[0].startsWith(':nth') ? arg.split(/\s+of\s+/)[1] : arg;
    if (list) out.push(...splitTop(list, (c) => c === ','));
  }
  return out;
}

/** A compound with no class, id or attribute of its own (what is inside a functional pseudo-class does not count). */
function keyless(compound: string): boolean {
  let own = compound;
  for (;;) {
    const next = own.replace(/:[\w-]+\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/, '');
    if (next === own) break;
    own = next;
  }
  return !/[.#[]/.test(own);
}

/** A part that is any element or any `span` (the thread has them by the thousand: every highlighted code token). */
function broad(compound: string): boolean {
  const own = compound.replace(/::[\w-]+(\([^)]*\))?$/, '').replace(/:[\w-]+(\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?/g, '');
  return own === '' || own === '*' || own === 'span';
}

/** A `+` or `~` after a keyless part, picking any element or any span, in `selector` or in a selector list inside it. */
function keylessSibling(selector: string): boolean {
  const parts = steps(selector);
  const subject = parts[parts.length - 1] ?? '';
  for (let i = 1; i < parts.length; i += 2) {
    if ((parts[i] === '+' || parts[i] === '~') && keyless(parts[i - 1]!) && broad(subject)) return true;
  }
  return innerSelectors(selector).some(keylessSibling);
}

describe('a + or ~ after a part with no class, id or attribute', () => {
  test('the check knows the shape', () => {
    expect(keylessSibling('.gv-prose > * + *')).toBe(true);
    expect(keylessSibling('.ib-pal-sw > span + span')).toBe(true);
    expect(keylessSibling('.ib-prpop-meta > span + span::before')).toBe(true);
    expect(keylessSibling('.ib-prr-desc-body article > :not(:empty):not(:not(:empty) ~ *)')).toBe(true);
    expect(keylessSibling('.a > :not(.b) ~ :not(.c)')).toBe(true);
    expect(keylessSibling('.a > :not(.b) ~ .c')).toBe(false);
    expect(keylessSibling('.gv-prose > :where(:not(:first-child))')).toBe(false);
    expect(keylessSibling('.ib-prr-desc-body article > :nth-child(1 of :not(:empty))')).toBe(false);
    expect(keylessSibling('.ib-sb[data-state="expanded"] ~ .ib-main')).toBe(false);
    expect(keylessSibling('.ib-prow:has(+ .ib-mcode)')).toBe(false);
    expect(keylessSibling('tbody tr:nth-child(2n+1)')).toBe(false);
    expect(keylessSibling('.a span.b + span')).toBe(false);
    expect(keylessSibling('.ib-anote-table > li + li')).toBe(false);
  });

  test('no sheet the window ships has one', () => {
    const found = windowSheets().flatMap((file) =>
      selectors(rewriteInboxCss(readFileSync(file, 'utf8')).css)
        .filter(keylessSibling)
        .map((s) => `${file.slice(repoRoot.length + 1)}: ${s}`),
    );
    expect(found).toEqual([]);
  });
});
