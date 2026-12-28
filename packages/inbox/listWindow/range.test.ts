import { expect, test } from 'bun:test';
import { covers, nextRange, span, wanted } from './range';

/** The same lists each run. */
function numbers(seed: number) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

test('whatever was drawn and wherever the view goes, the first frame draws the view and the topping up ends', () => {
  const random = numbers(7);
  let most = 0;
  for (let k = 0; k < 20_000; k++) {
    const n = 1 + Math.floor(random() * 400);
    const tops = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) tops[i + 1] = tops[i]! + 30 + random() * 60;
    const height = 200 + random() * 900;
    const from = -2 * height + random() * (tops[n]! + 3 * height);
    const to = from + height;
    const start = Math.floor(random() * n);
    let had = random() < 0.3 ? { start: 0, end: 60 } : { start, end: start + Math.floor(random() * 80) };
    for (let frames = 0; ; frames++) {
      const next = wanted(tops, from, to, had);
      if (next === had) break;
      had = nextRange(tops, from, to, had, next);
      expect(covers(had, span(tops, from, to, 0))).toBe(true);
      most = Math.max(most, frames + 1);
      if (frames > 40) throw new Error(`never ends: ${n} rows, view ${from} to ${to} of ${tops[n]}`);
    }
  }
  expect(most).toBeLessThanOrEqual(8);
});
