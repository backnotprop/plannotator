import { expect, test } from 'bun:test';
import { cleanInline } from './inbox-folding';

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
