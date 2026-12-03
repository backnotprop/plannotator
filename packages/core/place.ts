/**
 * A thread's place in a text that changes: its lines, followed from one text
 * to the next as crit does (internal/session/watch.go), then its words looked
 * for at that place.
 *
 * - The lines follow a line-by-line difference between the text they were
 *   counted in and the new one (`lineMap`): a kept line goes where it went, a
 *   removed one to the next new line.
 * - The words are then checked there (`lines_text`, the lines' text when the
 *   comment was made, never refreshed): the same, or close enough
 *   (`anchorSimilar`), or the quote among them.
 * - Else they are looked for elsewhere: the lines' text, then the quote, the
 *   nearest occurrence winning.
 * - Else the thread keeps the place it followed, its words not found there
 *   (Orphaned): the place is still where its box goes and what is marked.
 *
 * `text_hash` names the text a place's lines are counted in, so a client only
 * follows lines through a difference from the text they were counted in, and
 * never twice. plannotator-tui's `plannotator-tui-schema/src/place.rs` is the
 * same rule, case for case.
 *
 * Browser-safe and zero-dep.
 */

/** First and last line, 1-based and inclusive. */
export type PlaceLines = [number, number];

/** What a thread keeps of its place: its lines, their text when it was made, its quote. */
export interface Place {
  lines: PlaceLines;
  /** The lines' text when the comment was made. */
  lines_text?: string;
  /** The words selected, as drawn. */
  quote?: string;
}

/** Where a thread is in the current text. */
export interface TrackedPlace {
  lines: PlaceLines;
  /** Its words were found: at the place followed, or elsewhere. False: Orphaned, at the place followed. */
  found: boolean;
  /** Its quote is among the place's lines (what is highlighted); else the place itself is marked. */
  quoteHere: boolean;
}

/** Beyond this many cells, a difference's middle is read as replaced whole. */
const MAX_CELLS = 4_000_000;

/** Beyond this many pairs of a removed and an added line, a changed run is not paired. */
const MAX_PAIRS = 400;

/** The text's fingerprint: FNV-1a, 32 bits, over its UTF-8 bytes, in hexadecimal. */
export function textHash(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** The text's lines, split on `\n` (none for an empty text). */
export function splitLines(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

/** The text of `lines` in `text`, joined with `\n`; '' when they are not in it. */
export function linesText(text: string, lines: PlaceLines): string {
  const all = splitLines(text);
  const [start, end] = lines;
  if (start < 1 || end < start || start > all.length) return '';
  return all.slice(start - 1, Math.min(end, all.length)).join('\n');
}

/**
 * Where each line of `previous` went in `current`: index i (0-based) holds
 * the 1-based new line, the next new line for a removed one, 0 for one
 * removed at the end. Within a run of changed lines, a removed line goes to
 * the added line most like it, when one is at least half alike: a line
 * retouched where lines were added before it goes to its new version.
 */
export function lineMap(previous: readonly string[], current: readonly string[]): number[] {
  const m = previous.length;
  const n = current.length;
  const map = new Array<number>(m).fill(0);
  let pre = 0;
  while (pre < m && pre < n && previous[pre] === current[pre]) {
    map[pre] = pre + 1;
    pre++;
  }
  let suf = 0;
  while (suf < m - pre && suf < n - pre && previous[m - 1 - suf] === current[n - 1 - suf]) {
    map[m - 1 - suf] = n - suf;
    suf++;
  }
  const oldCount = m - pre - suf;
  const newCount = n - pre - suf;
  if (oldCount === 0) return map;
  const next = (j: number) => (pre + j < n ? pre + j + 1 : 0);
  if (newCount === 0 || (oldCount + 1) * (newCount + 1) > MAX_CELLS) {
    for (let i = 0; i < oldCount; i++) map[pre + i] = next(0);
    const removed = Array.from({ length: oldCount }, (_, i) => pre + i);
    const added = Array.from({ length: newCount }, (_, j) => pre + j);
    pairChanged(map, previous, current, removed, added);
    return map;
  }
  // lcs[i * width + j]: the longest common run of old[i..] and new[j..], over the middle.
  const width = newCount + 1;
  const lcs = new Uint32Array((oldCount + 1) * width);
  for (let i = oldCount - 1; i >= 0; i--) {
    for (let j = newCount - 1; j >= 0; j--) {
      lcs[i * width + j] = previous[pre + i] === current[pre + j]
        ? lcs[(i + 1) * width + j + 1]! + 1
        : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  let removed: number[] = [];
  let added: number[] = [];
  while (i < oldCount) {
    if (j < newCount && previous[pre + i] === current[pre + j]) {
      pairChanged(map, previous, current, removed, added);
      removed = [];
      added = [];
      map[pre + i] = pre + j + 1;
      i++;
      j++;
    } else if (j >= newCount || lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) {
      map[pre + i] = next(j);
      removed.push(pre + i);
      i++;
    } else {
      added.push(pre + j);
      j++;
    }
  }
  for (; j < newCount; j++) added.push(pre + j);
  pairChanged(map, previous, current, removed, added);
  return map;
}

/**
 * Within a run of changed lines, each removed line (`removed`, indices of
 * `previous`) goes to the added line (`added`, indices of `current`) most
 * like it, the first on a tie, when it is at least half alike.
 */
function pairChanged(map: number[], previous: readonly string[], current: readonly string[], removed: readonly number[], added: readonly number[]): void {
  if (removed.length === 0 || added.length === 0 || removed.length * added.length > MAX_PAIRS) return;
  for (const i of removed) {
    const old = (previous[i] ?? '').trim();
    let best = -1;
    let at = -1;
    for (const k of added) {
      const ratio = levenshteinRatio(old, (current[k] ?? '').trim());
      if (ratio > best) {
        best = ratio;
        at = k;
      }
    }
    if (at >= 0 && best >= 0.5) map[i] = at + 1;
  }
}

/** Lines `start..end` of the previous text, as `map` sends them into a text of `count` lines (crit's remapLines). */
function remapLines(map: readonly number[], [start, end]: PlaceLines, count: number): PlaceLines {
  const max = Math.max(1, count);
  let s = map[start - 1] ?? 0;
  let e = map[end - 1] ?? 0;
  if (s === 0) s = start;
  if (e === 0) e = end;
  s = Math.max(1, Math.min(s, max));
  e = Math.max(s, Math.min(e, max));
  return [s, e];
}

const utf8Length = (text: string) => new TextEncoder().encode(text).length;

/** The code-point boundaries of `text`, its end included. */
function boundaries(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0xdc00 || code > 0xdfff) out.push(i);
  }
  out.push(text.length);
  return out;
}

/** `long` is `short` with one run of characters added somewhere (crit's oneMiddleCut). */
function oneMiddleCut(short: string, long: string): boolean {
  if (short.length >= long.length) return false;
  return boundaries(short).some((k) => long.startsWith(short.slice(0, k)) && long.endsWith(short.slice(k)));
}

/** 1 minus the edit distance over the longer length, over code points. */
function levenshteinRatio(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  if (x.length === 0 && y.length === 0) return 1;
  let row = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return 1 - row[y.length]! / Math.max(x.length, y.length);
}

/**
 * Lines close enough to the ones a comment was made on (crit's anchorSimilar):
 * the same once trimmed; else, the shorter at least 8 bytes long, held in the
 * longer or the longer with one run cut out of it; else at least 70 % alike.
 */
export function anchorSimilar(candidate: string, anchor: string): boolean {
  const a = candidate.trim();
  const b = anchor.trim();
  if (a === b) return true;
  if (a === '' || b === '') return false;
  const [shorter, longer] = utf8Length(b) < utf8Length(a) ? [b, a] : [a, b];
  if (utf8Length(shorter) >= 8 && (longer.includes(shorter) || oneMiddleCut(shorter, longer))) return true;
  return levenshteinRatio(a, b) >= 0.7;
}

/** Marks drawing strips from words: emphasis and code markers. */
const MARKUP = new Set(['*', '_', '`', '~']);

/** `text` as quotes compare: markup markers dropped, whitespace runs as one space, lower case; and each kept character's index in `text`. */
function flatten(text: string): { flat: string; at: number[] } {
  let flat = '';
  const at: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (MARKUP.has(ch)) continue;
    if (/\s/.test(ch)) {
      space = flat !== '';
      continue;
    }
    if (space) {
      flat += ' ';
      at.push(i - 1);
      space = false;
    }
    flat += ch.toLowerCase();
    at.push(i);
  }
  return { flat, at };
}

/** Whether `quote` is in `text`, both read as quotes compare. */
export function quoteIn(text: string, quote: string): boolean {
  const needle = flatten(quote).flat;
  return needle !== '' && flatten(text).flat.includes(needle);
}

/** The line (1-based) holding character `index` of `text`. */
function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text[i] === '\n') line++;
  return line;
}

/** Where line `line` (1-based) starts in `text`. */
function lineStart(text: string, line: number): number {
  let at = 0;
  for (let l = 1; l < line; l++) {
    const next = text.indexOf('\n', at);
    if (next < 0) return text.length;
    at = next + 1;
  }
  return at;
}

/** The first line of the exact run of `anchor`'s lines in `lines` nearest `near`, the earlier on a tie; 0 when there is none. */
function findAnchor(lines: readonly string[], anchor: string, near: number): number {
  const count = anchor.split('\n').length;
  let best = 0;
  for (let i = 0; i + count <= lines.length; i++) {
    if (lines.slice(i, i + count).join('\n') !== anchor) continue;
    if (best === 0 || Math.abs(i + 1 - near) < Math.abs(best - near)) best = i + 1;
  }
  return best;
}

/** The lines of the occurrence of `quote` in `text` nearest character `near`, or null. */
function findQuote(text: string, quote: string, near: number): PlaceLines | null {
  const needle = flatten(quote).flat;
  if (needle === '') return null;
  const { flat, at } = flatten(text);
  let best = -1;
  for (let from = flat.indexOf(needle); from >= 0; from = flat.indexOf(needle, from + 1)) {
    if (best < 0 || Math.abs(at[from]! - near) < Math.abs(at[best]! - near)) best = from;
  }
  if (best < 0) return null;
  return [lineAt(text, at[best]!), lineAt(text, at[best + needle.length - 1]!)];
}

/**
 * Where `place` is in `current`: its lines followed from `previous` (the text
 * they were counted in, when known), checked, else looked for elsewhere, else
 * kept as followed, not found.
 */
export function trackPlace(place: Place, current: string, previous?: string): TrackedPlace {
  const lines = splitLines(current);
  const count = lines.length;
  const followed: PlaceLines = previous !== undefined && previous !== current
    ? remapLines(lineMap(splitLines(previous), lines), place.lines, count)
    : remapLines([], place.lines, count);
  const quote = place.quote ?? '';
  const result = (at: PlaceLines, found: boolean): TrackedPlace => ({
    lines: at,
    found,
    quoteHere: quote !== '' && quoteIn(linesText(current, at), quote),
  });
  const anchor = place.lines_text ?? '';
  const [start, end] = followed;
  if (anchor !== '') {
    const size = anchor.split('\n').length;
    if (start + size - 1 <= count) {
      const window = lines.slice(start - 1, start - 1 + size).join('\n');
      if (window === anchor || anchorSimilar(window, anchor)) return result([start, start + size - 1], true);
    }
  }
  if (quote !== '' && quoteIn(linesText(current, followed), quote)) return result(followed, true);
  if (anchor !== '') {
    const at = findAnchor(lines, anchor, start);
    if (at > 0) return result([at, at + anchor.split('\n').length - 1], true);
  }
  const elsewhere = quote !== '' ? findQuote(current, quote, lineStart(current, start)) : null;
  if (elsewhere) return result(elsewhere, true);
  return result([start, end], false);
}

/** The block a line (1-based) is in, of blocks in the text's order: the last one starting at or before it, else the first. */
export function blockAtLine(blocks: readonly { id: string; startLine?: number }[], line: number): string | null {
  let at: string | null = null;
  for (const block of blocks) {
    if (typeof block.startLine !== 'number') continue;
    if (block.startLine > line) return at ?? block.id;
    at = block.id;
  }
  return at;
}

/** The lines a block of a text spans, from its first line and its content's line count. */
export function blockLines(block: { startLine?: number; content?: string }): PlaceLines | null {
  if (typeof block.startLine !== 'number' || block.startLine < 1) return null;
  const span = (block.content ?? '').replace(/\n+$/, '').split('\n').length;
  return [block.startLine, block.startLine + Math.max(0, span - 1)];
}

/**
 * The text a place's lines are counted in, of the ones a client holds: the
 * current one when `hash` names it, else the previous one when `hash` names
 * that (the client then follows the lines and writes where they went), else
 * none (the lines are only checked, nothing written).
 */
export function placeBase(hash: string | undefined, current: string, previous?: string): 'current' | 'previous' | 'unknown' {
  if (hash === undefined) return 'unknown';
  if (hash === textHash(current)) return 'current';
  if (previous !== undefined && hash === textHash(previous)) return 'previous';
  return 'unknown';
}
