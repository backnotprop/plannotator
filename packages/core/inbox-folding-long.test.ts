import { expect, test } from 'bun:test';
import { cleanInline, firstWords } from './inbox-folding';

// One long message must not stall the row builder: a mark that never closes once cost 5 s at 100k characters.
test('cleanInline grows with the text, not its square, on marks that never close', () => {
  const ms = (text: string) => Math.min(...[0, 1, 2].map(() => { const at = performance.now(); cleanInline(text); return performance.now() - at; }));
  for (const unit of ['`', '```', '*a ', '**a ', '_a ', '__a ', '~~a ', '[']) {
    const small = ms(unit.repeat(10_000 / unit.length));
    const large = ms(unit.repeat(100_000 / unit.length));
    expect({ unit, slow: large > 50 && large > 30 * Math.max(small, 0.5) }).toEqual({ unit, slow: false });
  }
});

test('code spans and emphasis read as before', () => {
  expect(cleanInline('``a`b`` and `c` but ``` d')).toBe('a`b and c but ``` d');
  expect(cleanInline('``a`')).toBe('`a');
  expect(cleanInline('**bold** *em* _u_ ~~s~~ **open')).toBe('bold em u s **open');
});

test('a preview cut inside a picture or a link never shows its raw marks', () => {
  const picture = 'After: ![After: ant shows a blue AT, compute-ops a green CO](/Users/x/built.png) and more';
  const link = 'See [the guide](https://example.com/a/long/address/to/it) and more';
  for (let enough = 1; enough < picture.length; enough++) expect(firstWords(picture, 200, enough)).not.toMatch(/\[|\]|\/Users/);
  for (let enough = 'See [the guide]('.length; enough < link.length; enough++) expect(firstWords(link, 200, enough)).toStartWith('See the guide');
});

test('words cut short of `max` by the links before them end at a word, with "…"', () => {
  const link = `[the guide](https://example.com/${'a'.repeat(60)}) `;
  expect(firstWords(link.repeat(3) + 'measured the same way as the last one. Then more words follow here', 160, 320)).toBe('the guide the guide the guide measured the same way as the last one…');
});
