/**
 * Markdown marker removals for an agent message's one-line preview (`previewOf` in inbox-pulls.ts). Each gives the
 * same text as the global pattern named on it, in one forward scan: time grows with the text's length.
 */

const SPACE = /\s/;

/**
 * `find(from)` (the first position at or after `from` with a property that does not depend on `from`, or -1), with
 * its last answer kept: for questions that only move forward, each part of the text is read once.
 */
function forward(find: (from: number) => number): (from: number) => number {
  let askedFrom = -1;
  let found = -1;
  return (from) => {
    if (askedFrom < 0 || from < askedFrom || (found >= 0 && found < from)) {
      askedFrom = from;
      found = find(from);
    }
    return found;
  };
}

/**
 * With opener "![", the same as `text.replace(/!\[[^\]]*\]\([^)]*\)/g, …)`; with opener "[", the same as
 * `text.replace(/\[([^\]]*)\]\([^)]*\)/g, …)`. Each match becomes `words(the text inside the brackets)`. An opener's
 * brackets end at the first `]` after it, so when it fails, every opener before that `]` fails the same way.
 */
export function replaceBracketLinks(text: string, opener: "![" | "[", words: (inside: string) => string): string {
  const bracket = forward((from) => text.indexOf("]", from));
  const paren = forward((from) => text.indexOf(")", from));
  let out = "";
  let last = 0;
  for (let at = text.indexOf(opener); at >= 0; ) {
    const close = bracket(at + opener.length);
    if (close < 0) break;
    if (text[close + 1] === "(") {
      const end = paren(close + 2);
      // No `)` after this `](`, so none after any later one either.
      if (end < 0) break;
      out += text.slice(last, at) + words(text.slice(at + opener.length, close));
      last = end + 1;
      at = text.indexOf(opener, last);
      continue;
    }
    at = text.indexOf(opener, close + 1);
  }
  return out + text.slice(last);
}

/**
 * The same as `text.replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")`. A pair's closer is the first pair of its kind,
 * at least three characters on, that follows a non-space; once a kind has none left, no later opener of it has one.
 */
export function withoutPairedMarkers(text: string): string {
  const closers = new Map<string, (from: number) => number>();
  let out = "";
  let last = 0;
  for (let at = 0; at + 2 < text.length; at++) {
    const mark = text[at]!;
    if ((mark !== "*" && mark !== "_" && mark !== "~") || text[at + 1] !== mark || SPACE.test(text[at + 2]!)) continue;
    let closer = closers.get(mark);
    if (!closer) {
      const pair = mark + mark;
      closer = forward((from) => {
        for (let q = text.indexOf(pair, from); q >= 0; q = text.indexOf(pair, q + 1)) {
          if (!SPACE.test(text[q - 1]!)) return q;
        }
        return -1;
      });
      closers.set(mark, closer);
    }
    const close = closer(at + 3);
    if (close < 0) continue;
    out += text.slice(last, at) + text.slice(at + 2, close);
    last = close + 2;
    at = close + 1;
  }
  return out + text.slice(last);
}

/** Where the run of backticks that holds `at` (a backtick) ends. */
function tickRunEnd(text: string, at: number): number {
  let end = at;
  while (end < text.length && text[end] === "`") end++;
  return end;
}

/**
 * The same as ``text.replace(/(`+)([^`]+?)\1/g, "$2")``. From a backtick, the ticks run to `end`, and the code runs to
 * the next backtick, whose run must be at least as long; the first start in the run that fits is the match.
 */
export function withoutCodeTicks(text: string): string {
  let out = "";
  let last = 0;
  for (let at = text.indexOf("`"); at >= 0; at = text.indexOf("`", last)) {
    const end = tickRunEnd(text, at);
    const next = end < text.length ? text.indexOf("`", end) : -1;
    // No backtick after this run: nothing from here on can close.
    if (next < 0) break;
    const start = Math.max(at, end - (tickRunEnd(text, next) - next));
    out += text.slice(last, start) + text.slice(end, next);
    last = next + (end - start);
  }
  return out + text.slice(last);
}
