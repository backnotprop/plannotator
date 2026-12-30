const MAX_CELLS = 250_000;

/** For each of `b`, the index in `a` it is the same as (a longest common subsequence), or -1. Too much to compare: only the equal start and end match. */
export function sameAs<T>(a: readonly T[], b: readonly T[]): number[] {
  const match = Array.from<number>({ length: b.length }).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    match[start] = start;
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
    match[endB] = endA;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0 || n * m > MAX_CELLS) return match;
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1)
    for (let j = m - 1; j >= 0; j -= 1)
      table[i * width + j] = a[start + i] === b[start + j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
  for (let i = 0, j = 0; i < n && j < m; )
    if (a[start + i] === b[start + j]) {
      match[start + j] = start + i;
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i += 1;
    else j += 1;
  return match;
}

const WORD = /\S+/gu;
const wordsOf = (text: string) => text.match(WORD) ?? [];

/** How alike two texts are, 0 to 1, by the words they share. */
function alike(a: string, b: string): number {
  const left = new Set(wordsOf(a));
  const right = new Set(wordsOf(b));
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/**
 * For each new text, the old one it stands for: the same, else, between two that stayed, the most alike (a third of
 * their words or more), else the one at its place. -1: new. No old one stands for two.
 */
export function pairsOf(before: readonly string[], after: readonly string[], match: readonly number[]): number[] {
  const pair = [...match];
  let lastOld = -1;
  let gap: number[] = [];
  const close = (nextOld: number) => {
    const free = new Set<number>();
    for (let i = lastOld + 1; i < nextOld; i += 1) free.add(i);
    const small = gap.length * free.size <= 2_500;
    const rest = gap.filter((j) => {
      let best = -1;
      let score = 1 / 3;
      if (small) for (const i of free) {
        const now = alike(before[i]!, after[j]!);
        if (now > score) [best, score] = [i, now];
      }
      if (best === -1) return true;
      free.delete(best);
      pair[j] = best;
      return false;
    });
    const left = [...free];
    rest.forEach((j, k) => (pair[j] = left[k] ?? -1));
    gap = [];
  };
  match.forEach((old, j) => {
    if (old === -1) return void gap.push(j);
    close(old);
    lastOld = old;
  });
  close(before.length);
  return pair;
}

export type Span = readonly [start: number, end: number];

/** Where the words of `after` that `before` does not have stand (all of them with no `before`). */
export function changedWords(before: string | undefined, after: string): Span[] {
  const next = [...after.matchAll(WORD)];
  const spans = next.map((word) => [word.index, word.index + word[0].length] as const);
  if (before === undefined) return spans;
  const match = sameAs(wordsOf(before), next.map((word) => word[0]));
  return spans.filter((_, j) => match[j] === -1);
}
