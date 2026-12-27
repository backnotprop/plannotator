/**
 * Chrome up to 159 gives a colour no hue in oklch when its chroma is 0.02 or less and it was not written in oklch.
 * The chroma stays, so the hue reads as 0: a slate card written in hex turned mauve on every raised surface.
 * An oklch mix of two greys, or of anything with `transparent`, brings that back.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = join(import.meta.dir, '../../..');
const ACCENT = /--[\w-]*(primary|success|warning|destructive|accent|ring)(?![\w-])|oklch\([\d. ]+\)/;

/** `text` from `start` to the parenthesis that closes the first one after it. */
function call(text: string, start: number): string {
  let depth = 0;
  for (let i = text.indexOf('(', start); i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

test('no theme grey is mixed or shifted through oklch', () => {
  const found: string[] = [];
  let mixes = 0;
  for (const root of ['packages/inbox', 'packages/ui', 'packages/review-editor', 'packages/editor', 'packages/system', 'apps/inbox']) {
    for (const file of new Bun.Glob('**/*.{css,ts,tsx}').scanSync({ cwd: join(REPO, root) })) {
      if (/node_modules|(^|\/)dist\/|\.test\.|^test-|^styles\.|^inbox-thread\.css$/.test(file)) continue;
      const text = readFileSync(join(REPO, root, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
      for (const m of text.matchAll(/color-mix\(in[ _]|oklch\(from (?!red )/g)) {
        const colour = call(text, m.index);
        mixes++;
        const lost = m[0].startsWith('oklch') ? /[ )]c h( \/ [^)]+)?\)$/.test(colour) : /^color-mix\(in[ _]oklch/.test(colour) && (/\btransparent\b/.test(colour) || !ACCENT.test(colour));
        if (lost) found.push(`${root}/${file}:${text.slice(0, m.index).split('\n').length} ${colour}`);
      }
    }
  }
  expect(mixes).toBeGreaterThan(1000);
  expect(found, 'mix with `in oklab` (with transparent, black or white) or `in var(--pn-mix, oklab)` (two theme greys); shift with `oklab(from … l a b)`').toEqual([]);
});
