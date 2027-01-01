/**
 * Chrome up to 159 gives a colour no hue in oklch when its chroma is 0.02 or less and it was not written in oklch.
 * The chroma stays, so the hue reads as 0: a slate card written in hex turned mauve on every raised surface.
 * An oklch mix of two greys, or of anything with `transparent`, brings that back. So does a grey already mixed in
 * oklab and mixed again in oklch: in the Plannotator theme that turned Settings' quiet labels reddish.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO = join(import.meta.dir, '../../..');
const ACCENT = /--[\w-]*(primary|success|warning|destructive|accent|ring)(?![\w-])|oklch\([\d. ]+\)/;
const GREY = /--[\w-]*(background|foreground|card|popover|muted|border|input)(?![\w-])/;
const THEME_TOKEN = /^--(background|foreground|card|popover|muted|border|primary|secondary|accent|destructive|success|warning|ring|input)(-foreground)?$/;

/** `text` from `start` to the parenthesis that closes the first one after it. */
function call(text: string, start: number): string {
  let depth = 0;
  for (let i = text.indexOf('(', start); i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

const SHEETS: { at: string; text: string }[] = [];
for (const root of ['packages/inbox', 'packages/ui', 'packages/review-editor', 'packages/editor', 'packages/system', 'apps/inbox']) {
  for (const file of new Bun.Glob('**/*.{css,ts,tsx}').scanSync({ cwd: join(REPO, root) })) {
    if (/node_modules|(^|\/)dist\/|\.test\.|^test-|^styles\.|^inbox-thread\.css$/.test(file)) continue;
    const text = readFileSync(join(REPO, root, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
    SHEETS.push({ at: `${root}/${file}`, text });
  }
}
const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

test('no theme grey is mixed or shifted through oklch, with an accent or without', () => {
  const found: string[] = [];
  let mixes = 0;
  for (const { at, text } of SHEETS) {
    for (const m of text.matchAll(/color-mix\(in[ _]|(?<!var\(--pn-lch\) )oklch\(from (?!red )/g)) {
      const colour = call(text, m.index);
      mixes++;
      const lost = m[0].startsWith('oklch') ? /[ )]c h( \/ [^)]+)?\)$/.test(colour) : /^color-mix\(in[ _]oklch/.test(colour) && (/\btransparent\b/.test(colour) || GREY.test(colour) || !ACCENT.test(colour));
      if (lost) found.push(`${at}:${lineOf(text, m.index)} ${colour}`);
    }
  }
  expect(mixes).toBeGreaterThan(1000);
  expect(found, 'With transparent, black or white: `in oklab`. Two theme greys: `in var(--pn-mix, oklab)`. A shifted colour: `oklab(from … l a b)`. An accent with a grey: `in oklab`, or its hue travels on the way (green tints turned pink, amber text green)').toEqual([]);
});

test("the Inbox's own greys keep the space their theme mixes in", () => {
  const { text } = SHEETS.find(({ at }) => at === 'packages/inbox/look.css')!;
  const greys = [...text.matchAll(/(?<![\w-])--(?:foreground|muted-foreground|card)\s*:\s*var\((--look-[\w-]+)\)/g)].map((m) => m[1]!);
  const valueOf = (name: string) => [...text.matchAll(new RegExp(`(?<![\\w-])${name}\\s*:\\s*([^;]+);`, 'g'))].map((m) => m[1]!).filter((value) => !/^var\(--look-[\w-]+-2\)$/.test(value));
  expect(new Set(greys)).toEqual(new Set(['--look-ink', '--look-mute', '--look-card-mix', '--look-mute-2']));
  for (const name of ['--look-ink', '--look-mute', '--look-card-mix']) {
    const values = valueOf(name);
    expect(values.length, name).toBe(2);
    for (const value of values) expect(value).toStartWith(`var(${name}-lch, oklab(from `);
    for (const value of valueOf(`${name}-lch`)) expect(value).toStartWith('var(--pn-lch) oklch(from ');
  }
  for (const value of valueOf('--look-mute-2')) expect(value).toStartWith('color-mix(in var(--pn-mix, oklab), ');
});

test('a grey that is mixed again keeps the space of the mix that takes it', () => {
  const defs = new Map<string, { at: string; value: string }[]>();
  const mixedAgain: string[] = [];
  const names = (value: string) => [...value.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!);
  for (const { at, text } of SHEETS) {
    for (const m of text.matchAll(/(?<![\w-])(--[\w-]+)\s*:\s*([^;{}]+)/g)) {
      const list = defs.get(m[1]!) ?? [];
      defs.set(m[1]!, [...list, { at: `${at}:${lineOf(text, m.index)} ${m[1]}`, value: m[2]!.trim() }]);
    }
    for (const m of text.matchAll(/color-mix\(in[ _](?:oklch|var\(--pn-mix)/g)) mixedAgain.push(...names(call(text, m.index)));
  }
  const found = new Set<string>();
  const seen = new Set<string>();
  for (let name = mixedAgain.pop(); name; name = mixedAgain.pop()) {
    if (seen.has(name) || THEME_TOKEN.test(name)) continue;
    seen.add(name);
    for (const { at, value } of defs.get(name) ?? []) {
      if (/^(var\(--[\w-]+\)\s+)?color-mix\(in oklab,/.test(value) && !ACCENT.test(value)) found.add(`${at}: ${value}`);
      else if (!/\dpx/.test(value)) mixedAgain.push(...names(value));
    }
  }
  expect(seen.size).toBeGreaterThan(20);
  expect([...found], 'mix it `in var(--pn-mix, oklab)`: Plannotator mixes its greys in oklch, and Chrome drops the hue of an oklab grey there').toEqual([]);
});
