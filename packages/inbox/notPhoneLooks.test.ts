/**
 * Off a phone the Inbox draws its computer looks (the bar's corner counts, the flush panes, a file's bar beside its
 * thread, the coordinator's name in the title's type) in blocks whose query is the phone block's complement, and a
 * phone keeps its own bars. Each sheet spells the complement by hand. What regresses if these fail: a screen that gets
 * both looks or neither (a phone bar fitted for counts after the icons drawn with corner counts), or a phone's bar
 * grown to the computer's 60 px.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSheet } from '../ui/scripts/build-inbox-thread-css';
import { PHONE_QUERY } from './phone';

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

type Screen = { width: number; height: number; pointer: 'fine' | 'coarse' };
/** A media query list of `(feature: value)` terms joined by `and`, matched against a screen. */
function matches(query: string, screen: Screen): boolean {
  return query.split(',').some((part) =>
    [...part.matchAll(/\(([\w-]+):\s*([\w.]+)\)/g)].every(([, name, value]) => {
      const n = parseFloat(value!);
      if (name === 'min-width') return screen.width >= n;
      if (name === 'max-width') return screen.width <= n;
      if (name === 'min-height') return screen.height >= n;
      if (name === 'max-height') return screen.height <= n;
      if (name === 'pointer') return screen.pointer === value;
      throw new Error(`feature ${name}`);
    }),
  );
}

const SCREENS: Screen[] = [320, 390, 700, 767, 768, 900, 1000, 1023, 1024, 1440].flatMap((width) =>
  [400, 500, 501, 844, 900].flatMap((height) => (['fine', 'coarse'] as const).map((pointer) => ({ width, height, pointer }))),
);

test('every block drawn only off a phone is the exact complement of PHONE_QUERY, in every Inbox sheet', () => {
  const files = [...new Bun.Glob('**/*.css').scanSync({ cwd: import.meta.dir })].filter((file) => !file.includes('node_modules'));
  const blocks: string[] = [];
  for (const file of files)
    parseSheet(readFileSync(join(import.meta.dir, file), 'utf8')).walkAtRules('media', (at) => {
      const query = norm(at.params);
      if (query.includes('(min-width: 768px) and (pointer: fine)')) blocks.push(`${file}: ${query}`);
    });
  expect(blocks.some((block) => block.startsWith('inbox.css:'))).toBe(true);
  expect(blocks.some((block) => block.startsWith('coordinator/coordinator.css:'))).toBe(true);
  for (const block of blocks) {
    const query = block.slice(block.indexOf(': ') + 2);
    for (const screen of SCREENS) expect(matches(query, screen), `${block} at ${JSON.stringify(screen)}`).toBe(!matches(PHONE_QUERY, screen));
  }
});

test("a bar's size the window sets outside any block, a phone's block sets for itself", () => {
  const sheet = parseSheet(readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8'));
  const sized: string[] = [];
  const phone = new Set<string>();
  sheet.walkRules((rule) => {
    const parent = rule.parent as { type: string; name?: string; params?: string };
    const inPhone = parent.type === 'atrule' && parent.name === 'media' && norm(parent.params!) === PHONE_QUERY;
    if (!inPhone && parent.type !== 'root') return;
    for (const selector of rule.selectors.map(norm)) {
      // The element the rule sizes: the last compound, its `:has(…)` and `:is(…)` arguments left out.
      let bare = selector;
      while (/\([^()]*\)/.test(bare)) bare = bare.replace(/\([^()]*\)/g, '');
      if (!/\.ib-(phead|vhead|pr-bar)\b/.test(bare.split(/[\s>+~]+/).at(-1)!)) continue;
      rule.walkDecls(/^(min-)?height$/, (decl) => {
        if (!/\d/.test(decl.value)) return;
        if (inPhone) phone.add(`${selector} { ${decl.prop} }`);
        else sized.push(`${selector} { ${decl.prop} }`);
      });
    }
  });
  expect(sized.length).toBeGreaterThan(0);
  expect(sized.filter((size) => !phone.has(size))).toEqual([]);
});
