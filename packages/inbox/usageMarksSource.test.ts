/**
 * The guard against silent rot in the `ui` usage facts (usageMarks.ts): a control renamed or removed would leave its
 * selector matching nothing, and its fact would read "never used" for ever. Every attribute each selector needs must
 * still be written by the Inbox's or the shared UI's code, and each value as that attribute's value; every `ui` fact
 * is marked by the table or by the address (routeUsage.ts), and by nothing else. This cannot tell whether a selector
 * matches the RIGHT control: the usageMarks*.test.tsx files press the real ones.
 */
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { USAGE_USE_FACTS } from '@plannotator/core/usage-metrics';
import { USE_MARKS } from './usageMarks';

const ROOTS = [import.meta.dir, join(import.meta.dir, '..', 'ui', 'components')];

/**
 * Every non-test source file under the Inbox and the shared UI's components, each its own text. Not the tour's: it
 * copies real controls' attributes onto its own drawings (Tour.tsx's `data-artifacts-button`), so it would keep a
 * renamed control's selector looking alive.
 */
const FILES = ROOTS.flatMap((root) =>
  (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.includes('node_modules') && f !== 'usageMarks.ts' && !f.split(/[\\/]/).includes('tour'))
    .map((f) => readFileSync(join(root, f), 'utf-8')),
);

/** Whether `text` holds `needle` other than right after a `[`: `[attr="v"]` in a selector only reads the attribute. */
function has(text: string, needle: string): boolean {
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) if (text[at - 1] !== '[') return true;
  return false;
}

/** What one selector needs written somewhere: each `[attr]`, `[attr="v"]` and `[attr^="v"]`. */
function needs(selector: string): { attr: string; op?: string; value?: string }[] {
  return [...selector.matchAll(/\[([a-z-]+)(?:(\^?=)"([^"]*)")?\]/g)].map(([, attr, op, value]) => ({ attr: attr!, op, value }));
}

const quoted = (text: string, value: string, whole: boolean) => ["'", '"', '`'].some((q) => text.includes(whole ? `${q}${value}${q}` : `${q}${value}`));

/**
 * Whether some file writes `attr` (JSX `attr=…`, or its name as a string: `setAttribute('attr', …)`, a prop naming it)
 * and, for a value, writes it AS that attribute's value: `attr="v"` literally, `setAttribute('attr', 'v')` or
 * `'attr': 'v'`, or `attr={…}` (an expression) in a file that holds 'v' as a string (the list or ternary it draws
 * from). A value that only appears somewhere else in the code (another attribute's, a word in a comment) does not count,
 * nor does a selector that only reads the attribute (`[data-sidebar-section="pinned"]`, `[data-tag-row=…]`).
 */
function written({ attr, op, value }: { attr: string; op?: string; value?: string }): boolean {
  return FILES.some((text) => {
    if (!has(text, `${attr}=`) && !text.includes(`'${attr}'`) && !text.includes(`"${attr}"`)) return false;
    if (op === undefined) return true;
    const end = op === '=' ? '"' : '';
    const endQ = op === '=' ? "'" : '';
    if (has(text, `${attr}="${value}${end}`) || text.includes(`'${attr}', '${value}${endQ}`) || text.includes(`'${attr}': '${value}${endQ}`)) return true;
    return has(text, `${attr}={`) && quoted(text, value!, op === '=');
  });
}

test('every selector of the table names attributes (and values) the code still writes', () => {
  const rotted: string[] = [];
  for (const [fact, selector] of USE_MARKS) {
    for (const need of needs(selector)) if (need.attr !== 'role' && !written(need)) rotted.push(`${fact}: ${need.attr}${need.op ?? ''}${need.value ?? ''}`);
  }
  expect(rotted).toEqual([]);
});

test('a selector that names an attribute nobody writes is caught (the guard itself works)', () => {
  expect(written({ attr: 'data-no-such-control' })).toBe(false);
  expect(written({ attr: 'data-row-action', op: '=', value: 'no-such-action' })).toBe(false);
  expect(written({ attr: 'data-thread-more' })).toBe(true);
  // A value written to ANOTHER attribute is not this one's: "looks-good" is data-reaction's, never data-ack's.
  expect(written({ attr: 'data-reaction', op: '=', value: 'looks-good' })).toBe(true);
  expect(written({ attr: 'data-ack', op: '=', value: 'looks-good' })).toBe(false);
  expect(written({ attr: 'data-tray-for', op: '=', value: 'foot' })).toBe(true);
  expect(written({ attr: 'data-help-button', op: '=', value: 'tour' })).toBe(false);
  // A selector that reads an attribute is not a writer of it; the JSX that writes it is.
  expect(has(`root.querySelector('[data-sidebar-section="pinned"]')`, 'data-sidebar-section=')).toBe(false);
  expect(has(`<button data-sidebar-section={props.section}>`, 'data-sidebar-section=')).toBe(true);
});

test('every ui fact is marked once: by the table, or by the address (a project page, a Settings section)', () => {
  const byTable = USE_MARKS.map(([fact]) => fact);
  expect(new Set(byTable).size).toBe(byTable.length);
  const byRoute = USAGE_USE_FACTS.map((u) => u.path).filter((p) => p === 'ui.nav.project_page' || p.startsWith('ui.settings.'));
  expect([...byTable, ...byRoute].sort()).toEqual(USAGE_USE_FACTS.map((u) => u.path).sort());
});
