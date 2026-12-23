import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import postcss from 'postcss';

const ROOT = join(import.meta.dir, '../..');
const SHEETS = ['apps/inbox/**/*.css', 'packages/{inbox,ui,editor,review-editor}/**/*.css'];

/**
 * The left sides of `+` and `~` that name no class, id or attribute. Chromium cannot tell which elements such a rule is
 * about, so every element added anywhere restyles all that match its right side after it: `.x > span + span` alone made
 * one message added to a long thread restyle for seconds.
 */
function bareLefts(selector: string): string[] {
  const plain = selector.replace(/"[^"]*"|'[^']*'/g, '').replace(/:nth-[\w-]+\([^()]*\)/g, ':nth');
  return [...plain.matchAll(/(?<=^|[\s>+~(,])((?:\*|[a-z][\w-]*)?(?::[\w-]+(?:\([^()]*\))?)*)\s*[+~]/gi)].map((m) => m[1]!).filter((left) => left && !/[.#[]/.test(left));
}

test('no style rule makes every added element restyle the page', () => {
  expect(bareLefts('.a > span + span, .b * ~ .c, .d :is(video, audio) + p, .e:has(> i + i)')).toEqual(['span', '*', ':is(video, audio)', 'i']);
  expect(bareLefts('.a + span, li.b ~ li, .c:not(:empty) + .d, [role="x"] + p, .e:nth-child(n + 3), :is(.f, .g) + p')).toEqual([]);
  const found: string[] = [];
  for (const glob of SHEETS)
    for (const file of new Bun.Glob(glob).scanSync({ cwd: ROOT }))
      if (!/node_modules|\/dist\//.test(file))
        postcss.parse(readFileSync(join(ROOT, file), 'utf8')).walkRules((rule) => {
          if (bareLefts(rule.selector).length) found.push(`${file}: ${rule.selector.replace(/\s+/g, ' ')}`);
        });
  expect(found.sort()).toEqual([]);
});
