/** Only the edges can share three seconds of speech. Never tokenize the whole draft as it grows. */
const EDGE_CHARS = 512;
const EDGE_WORDS = 32;
const splitter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;

interface Word {
  key: string;
  end: number;
}

function words(text: string, offset = 0): Word[] {
  const result: Word[] = [];
  const add = (word: string, at: number) => {
    const key = word.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    if (key) result.push({ key, end: offset + at + word.length });
  };
  if (splitter) {
    for (const part of splitter.segment(text)) if (part.isWordLike) add(part.segment, part.index);
  } else {
    for (const match of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) add(match[0], match.index!);
  }
  return result;
}

interface Alignment {
  score: number;
  matches: [number, number][];
}

/**
 * Align a suffix of the first part to a prefix of the next. Skipping leading words in the first
 * part is free. Within the overlap, each missing or changed word costs one matching word.
 * A cut through a syllable can leave fragments at either end. Count them as evidence but
 * splice only on complete words, where the original punctuation on either side still fits.
 */
function seam(a: Word[], b: Word[]): [Word, Word] | undefined {
  let row: Alignment[] = Array.from({ length: b.length + 1 }, (_, j) => ({ score: -j, matches: [] }));
  for (const [i, left] of a.entries()) {
    const next: Alignment[] = [{ score: 0, matches: [] }];
    for (const [j, right] of b.entries()) {
      const diagonal = row[j];
      if (left.key === right.key) {
        next.push({ score: diagonal.score + 1, matches: [...diagonal.matches, [i, j]] });
        continue;
      }
      const clipped = (j === 0 && left.key.endsWith(right.key)) || (i === a.length - 1 && right.key.startsWith(left.key));
      const best = [diagonal, next[j], row[j + 1]].reduce((x, y) => (x.score >= y.score ? x : y));
      next.push(clipped && diagonal.score >= best.score - 1 ? diagonal : { score: best.score - 1, matches: best.matches });
    }
    row = next;
  }
  const { score, matches } = row.reduce((x, y) => (x.score >= y.score ? x : y));
  // With conflicting results, keep both sides unless several words corroborate the match.
  if (score < 1 || (score === 1 && matches.length !== 1)) return undefined;
  // If only one side heard an extra word, splice where we keep it. Each splice keeps
  // i + 1 words on the left and drops j + 1 on the right. Prefer the middle in a tie.
  const longest = Math.max(...matches.map(([i, j]) => i - j));
  const candidates = matches.filter(([i, j]) => i - j === longest);
  const [i, j] = candidates[Math.floor((candidates.length - 1) / 2)];
  return [a[i], b[j]];
}

/** Pause cuts share no audio. Even an exact repeat across a pause belongs in the transcript twice. */
export function joinVoice(left: string, right: string, overlap: boolean): string {
  if (!left || !right) return left || right;
  if (overlap) {
    const start = Math.max(0, left.length - EDGE_CHARS);
    const a = words(left.slice(start), start).slice(-EDGE_WORDS);
    const b = words(right.slice(0, EDGE_CHARS)).slice(0, EDGE_WORDS);
    const match = seam(a, b);
    if (match) return left.slice(0, match[0].end) + right.slice(match[1].end);
  }
  const tight = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。！？、，]$/u.test(left.slice(-2)) || /^[.,;:!?。！？、，]/.test(right);
  return left + (tight ? '' : ' ') + right;
}
