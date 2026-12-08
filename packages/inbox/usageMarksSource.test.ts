/**
 * The guard against silent rot in the `ui` usage facts (usageMarks.ts): a control renamed or removed would leave its
 * selector matching nothing, and its fact would read "never used" for ever. Every attribute (and value) each selector
 * needs must still be written by the Inbox's or the shared UI's code; every `ui` fact is marked by the table or by
 * the address (routeUsage.ts), and by nothing else. usageMarks.test.tsx presses the controls the sidebar, a question
 * card and a list group really draw.
 */
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { USAGE_USE_FACTS } from '@plannotator/core/usage-metrics';
import { USE_MARKS } from './usageMarks';

const ROOTS = [import.meta.dir, join(import.meta.dir, '..', 'ui', 'components')];

/** Every non-test source file under the Inbox and the shared UI's components, joined. */
const SOURCE = ROOTS.flatMap((root) =>
  (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.includes('node_modules') && f !== 'usageMarks.ts')
    .map((f) => readFileSync(join(root, f), 'utf-8')),
).join('\n');

/** What one selector needs written somewhere: each `[attr]`, `[attr="v"]` and `[attr^="v"]`. */
function needs(selector: string): { attr: string; op?: string; value?: string }[] {
  return [...selector.matchAll(/\[([a-z-]+)(?:(\^?=)"([^"]*)")?\]/g)].map(([, attr, op, value]) => ({ attr: attr!, op, value }));
}

function written({ attr, op, value }: { attr: string; op?: string; value?: string }): boolean {
  const named = SOURCE.includes(`${attr}=`) || SOURCE.includes(`'${attr}'`) || SOURCE.includes(`"${attr}"`);
  if (!named) return false;
  if (op === undefined) return true;
  if (op === '=') return SOURCE.includes(`${attr}="${value}"`) || SOURCE.includes(`'${value}'`) || SOURCE.includes(`"${value}"`);
  return SOURCE.includes(`'${value}`) || SOURCE.includes(`"${value}`);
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
});

test('every ui fact is marked once: by the table, or by the address (a project page, a Settings section)', () => {
  const byTable = USE_MARKS.map(([fact]) => fact);
  expect(new Set(byTable).size).toBe(byTable.length);
  const byRoute = USAGE_USE_FACTS.map((u) => u.path).filter((p) => p === 'ui.nav.project_page' || p.startsWith('ui.settings.'));
  expect([...byTable, ...byRoute].sort()).toEqual(USAGE_USE_FACTS.map((u) => u.path).sort());
});
