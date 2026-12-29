/**
 * The closer searches of InlineMarkdown's loop, over one whole text and at absolute positions. The loop tries each
 * construct at every opener it stops at; a search that ran to the end of the text from every opener made the time
 * grow with the square of the text's length. Here each search remembers its last answer (the loop only moves
 * forward), and the bracket and parenthesis matches and where HTML tags end are worked out once for the whole text,
 * so a whole render is one forward scan: time grows with the text's length.
 *
 * Every function answers exactly as the anchored pattern or scan it replaces did at that position (each one names
 * it); `inlineScan.test.ts` compares them with those on many texts.
 */

/** The first index at or after a position where `find` succeeds, remembered while the position stays at or before it. */
function forwardFinder(find: (from: number) => number): (from: number) => number {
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

/** A match array shaped as `remaining.match(pattern)` returns it: the whole match, then each group (undefined when it took no part). */
function asMatch(parts: Array<string | undefined>): RegExpMatchArray {
  const match = parts as unknown as RegExpMatchArray;
  match.index = 0;
  return match;
}

export interface InlineScan {
  /** `/^<!--[\s\S]*?-->/` at `at`. */
  comment(at: number): RegExpMatchArray | null;
  /** `/^<(https?:\/\/[^>]+)>/` at `at`. */
  urlAutolink(at: number): RegExpMatchArray | null;
  /** `/^<([^@>\s]+@[^>\s]+)>/` at `at`. */
  emailAutolink(at: number): RegExpMatchArray | null;
  /**
   * `/^<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?)(\/?)>/` at `at`: an HTML tag as
   * utils/inlineHtmlTags reads one (its `TAG_RE`).
   */
  htmlTag(at: number): RegExpMatchArray | null;
  /** `/^<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/i` at `at`. */
  imgTag(at: number): RegExpMatchArray | null;
  /** `/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/` at `at`. */
  wikiLink(at: number): RegExpMatchArray | null;
  /**
   * `/^!\[([^\]]*)\]\(([^)]+)\)/` at `at`, except that parentheses in the url nest as in a link's
   * (`![a](chart_(1).png)`). A url with an unclosed one still ends at the first `)`.
   */
  image(at: number): RegExpMatchArray | null;
  /** The `\)` closing a `\(` at `at`: the index of its backslash (the first `\)` after the opener not itself after a backslash), or -1. */
  mathClose(at: number): number;
  /** `/^_([^_\s](?:[\s\S]*?[^_\s])?)_(?!\w)/` at `at`. */
  underscoreEmphasis(at: number): RegExpMatchArray | null;
  /**
   * `/^\*(?![\s*])([\s\S]*?[^\s*])\*(?!\*(?!\*))` at `at`, except that a `*` inside a code span never closes it. As
   * on GitHub, the opener is not followed by white space and the closer does not follow white space, so globs
   * (`*.log and *.tmp`) and products (`a * b`) stay literal. A closing run of exactly two asterisks is a bold's, so
   * `*a **b** c*` closes at the end.
   */
  asteriskItalic(at: number): RegExpMatchArray | null;
  /** The first hard line break at or after `from` (`/ {2,}\n|\\\n/`): where it starts and its length, or null. */
  hardBreak(from: number): { index: number; length: number } | null;
  /**
   * A `[text](url)` link at `at`, by the link scan's rules (a backslash skips the next character; brackets and the
   * url's parentheses nest; a line break in the url ends it): the index of the `]` and of the url's `)`, or null.
   */
  link(at: number): { textEnd: number; urlEnd: number } | null;
}

export function inlineScan(text: string): InlineScan {
  const n = text.length;
  const nextOf = (needle: string) => forwardFinder((from) => text.indexOf(needle, from));
  const nextIn = (chars: RegExp) => forwardFinder((from) => {
    chars.lastIndex = from;
    return chars.exec(text)?.index ?? -1;
  });
  // One finder per call site, so each is asked at positions that only move forward.
  const commentClose = nextOf("-->");
  const autolinkClose = nextOf(">");
  const imageAltEnd = nextOf("]");
  const wikiLabelEnd = nextOf("]");
  const parenClose = nextOf(")");
  const squareCloseOrBar = nextIn(/[\]|]/g);
  const emailStop = nextIn(/[@>\s]/g);
  const emailDomainStop = nextIn(/[>\s]/g);
  const mathCloser = forwardFinder((from) => {
    let at = text.indexOf("\\)", from);
    while (at >= 0 && text[at - 1] === "\\") at = text.indexOf("\\)", at + 1);
    return at;
  });
  // A `_` that can close emphasis with more than one character inside: after a character that is neither `_` nor
  // white space, and before no word character.
  const longEmphasisClose = forwardFinder((from) => {
    for (let at = text.indexOf("_", from); at >= 0; at = text.indexOf("_", at + 1)) {
      if (!/[_\s]/.test(text[at - 1]!) && !/[\p{L}\p{M}\p{N}_]/u.test(text[at + 1] ?? "")) return at;
    }
    return -1;
  });
  // Which characters sit inside a code span, read left to right as the loop reads them: a backslash escapes the
  // character after it outside a span, and a run of backticks opens a span closed by the next run of the same width
  // (InlineMarkdown's matchCodeSpan). Built on the first asterisk italic.
  let codeMask: Uint8Array | null = null;
  const inCode = () => {
    if (codeMask) return codeMask;
    const mask = new Uint8Array(n);
    // Every maximal run of backticks, by width, in order; with one pointer per width that only moves forward.
    const runsByWidth = new Map<number, number[]>();
    for (let i = 0; i < n; ) {
      if (text[i] !== "`") { i++; continue; }
      let j = i;
      while (j < n && text[j] === "`") j++;
      const list = runsByWidth.get(j - i) ?? [];
      list.push(i);
      runsByWidth.set(j - i, list);
      i = j;
    }
    const pointer = new Map<number, number>();
    for (let i = 0; i < n; ) {
      if (text[i] === "\\" && i + 1 < n) { i += 2; continue; }
      if (text[i] !== "`") { i++; continue; }
      let width = 0;
      while (text[i + width] === "`") width++;
      const list = runsByWidth.get(width) ?? [];
      let p = pointer.get(width) ?? 0;
      while (p < list.length && list[p]! < i + width) p++;
      pointer.set(width, p);
      if (p === list.length) { i += width; continue; }
      const end = list[p]! + width;
      mask.fill(1, i, end);
      i = end;
    }
    return (codeMask = mask);
  };
  // A `*` that can close a one-asterisk italic: the first `*` of a run after a character that is not white space,
  // outside code spans. A run of exactly two is left to a bold inside the italic (`*a **b** c*`); a longer run closes
  // the italic and opens a bold (`*italic***bold**`).
  const italicClose = forwardFinder((from) => {
    for (let at = text.indexOf("*", from); at >= 0; at = text.indexOf("*", at + 1)) {
      const before = text[at - 1]!;
      if (before === "*" || /\s/.test(before) || inCode()[at]) continue;
      if (text[at + 1] === "*" && text[at + 2] !== "*") continue;
      return at;
    }
    return -1;
  });
  const hardBreakAt = forwardFinder((from) => {
    for (let nl = text.indexOf("\n", from); nl >= 0; nl = text.indexOf("\n", nl + 1)) {
      let start = nl;
      while (start > from && text[start - 1] === " ") start--;
      if (nl - start >= 2) return start;
      if (nl - 1 >= from && text[nl - 1] === "\\") return nl - 1;
    }
    return -1;
  });

  // The link scan, for the whole text at once. A backslash skips the next character, and the scan from any opener
  // reads the characters after it in the same pairs as a scan from the start (an opener is never a backslash), so
  // a running depth over the whole text serves every opener: an opener's closer is the first place after it where
  // the depth falls below the depth at the opener. Built on the first link.
  let links: { squareCloseOf: Int32Array; parenCloseOf: Int32Array; nextNewline: Int32Array } | null = null;
  const linkTables = () => {
    if (links) return links;
    const square = new Int32Array(n);
    const paren = new Int32Array(n);
    const escaped = new Uint8Array(n);
    let s = 0;
    let p = 0;
    for (let i = 0; i < n; ) {
      if (text[i] === "\\" && i + 1 < n) {
        square[i] = square[i + 1] = s;
        paren[i] = paren[i + 1] = p;
        escaped[i + 1] = 1;
        i += 2;
        continue;
      }
      const ch = text[i];
      if (ch === "[") s++;
      else if (ch === "]") s--;
      else if (ch === "(") p++;
      else if (ch === ")") p--;
      square[i] = s;
      paren[i] = p;
      i++;
    }
    const squareCloseOf = new Int32Array(n).fill(-1);
    const parenCloseOf = new Int32Array(n).fill(-1);
    const nextNewline = new Int32Array(n + 1).fill(-1);
    const squareAt = new Map<number, number>();
    const parenAt = new Map<number, number>();
    for (let i = n - 1; i >= 0; i--) {
      nextNewline[i] = text[i] === "\n" && !escaped[i] ? i : nextNewline[i + 1]!;
      const ch = text[i];
      if (ch === "[") squareCloseOf[i] = squareAt.get(square[i]! - 1) ?? -1;
      if (ch === "(") parenCloseOf[i] = parenAt.get(paren[i]! - 1) ?? -1;
      const before = i > 0 ? square[i - 1]! : 0;
      if (square[i] !== before) squareAt.set(square[i]!, i);
      const parenBefore = i > 0 ? paren[i - 1]! : 0;
      if (paren[i] !== parenBefore) parenAt.set(paren[i]!, i);
    }
    links = { squareCloseOf, parenCloseOf, nextNewline };
    return links;
  };
  // The `)` closing the `(` at `open`, parentheses nested, or -1 when none does before a line break.
  const urlClose = (open: number): number => {
    const { parenCloseOf, nextNewline } = linkTables();
    const close = parenCloseOf[open]!;
    const newline = nextNewline[open + 1]!;
    return newline >= 0 && newline < close ? -1 : close;
  };

  // A tag's attributes, read from a position, end at the first `>` outside a quoted value ("…" or '…'), or fail at a
  // quote that never closes. Where they end depends only on that position, so one backward pass gives it for every
  // position at once (n: none). Built on the first tag.
  let tagEnds: Int32Array | null = null;
  const tagEndTable = (): Int32Array => {
    if (tagEnds) return tagEnds;
    const end = new Int32Array(n + 1);
    end[n] = -1;
    let nextDouble = -1;
    let nextSingle = -1;
    for (let i = n - 1; i >= 0; i--) {
      const ch = text[i];
      if (ch === ">") end[i] = i;
      else if (ch === '"' || ch === "'") {
        const close = ch === '"' ? nextDouble : nextSingle;
        end[i] = close < 0 ? -1 : end[close + 1]!;
        if (ch === '"') nextDouble = i;
        else nextSingle = i;
      } else end[i] = end[i + 1]!;
    }
    tagEnds = end;
    return end;
  };

  return {
    comment(at) {
      if (!text.startsWith("<!--", at)) return null;
      const close = commentClose(at + 4);
      return close < 0 ? null : asMatch([text.slice(at, close + 3)]);
    },
    urlAutolink(at) {
      const scheme = text.startsWith("<https://", at) ? 9 : text.startsWith("<http://", at) ? 8 : 0;
      if (!scheme) return null;
      const close = autolinkClose(at + scheme);
      if (close <= at + scheme) return null;
      return asMatch([text.slice(at, close + 1), text.slice(at + 1, close)]);
    },
    emailAutolink(at) {
      if (text[at] !== "<") return null;
      const atSign = emailStop(at + 1);
      if (atSign <= at + 1 || text[atSign] !== "@") return null;
      const close = emailDomainStop(atSign + 1);
      if (close <= atSign + 1 || text[close] !== ">") return null;
      return asMatch([text.slice(at, close + 1), text.slice(at + 1, close)]);
    },
    htmlTag(at) {
      if (text[at] !== "<") return null;
      const slash = text[at + 1] === "/" ? "/" : "";
      const nameStart = at + 1 + slash.length;
      if (!/[a-zA-Z]/.test(text[nameStart] ?? "")) return null;
      let nameEnd = nameStart + 1;
      while (nameEnd < n && /[a-zA-Z0-9]/.test(text[nameEnd]!)) nameEnd++;
      const name = text.slice(nameStart, nameEnd);
      // Attributes start with one white space character; a shorter name never helps, as the next character is a letter or digit.
      if (nameEnd < n && /\s/.test(text[nameEnd]!)) {
        const close = tagEndTable()[nameEnd + 1]!;
        return close < 0 ? null : asMatch([text.slice(at, close + 1), slash, name, text.slice(nameEnd, close), ""]);
      }
      if (text[nameEnd] === ">") return asMatch([text.slice(at, nameEnd + 1), slash, name, "", ""]);
      if (text[nameEnd] === "/" && text[nameEnd + 1] === ">") return asMatch([text.slice(at, nameEnd + 2), slash, name, "", "/"]);
      return null;
    },
    imgTag(at) {
      if (text[at] !== "<" || text.slice(at + 1, at + 4).toLowerCase() !== "img" || /\w/.test(text[at + 4] ?? "")) return null;
      const close = tagEndTable()[at + 4]!;
      return close < 0 ? null : asMatch([text.slice(at, close + 1)]);
    },
    wikiLink(at) {
      if (!text.startsWith("[[", at)) return null;
      const stop = squareCloseOrBar(at + 2);
      if (stop <= at + 2) return null;
      if (text[stop] === "]") {
        return text[stop + 1] === "]" ? asMatch([text.slice(at, stop + 2), text.slice(at + 2, stop), undefined]) : null;
      }
      const close = wikiLabelEnd(stop + 1);
      if (close <= stop + 1 || text[close + 1] !== "]") return null;
      return asMatch([text.slice(at, close + 2), text.slice(at + 2, stop), text.slice(stop + 1, close)]);
    },
    image(at) {
      if (!text.startsWith("![", at)) return null;
      const altEnd = imageAltEnd(at + 2);
      if (altEnd < 0 || text[altEnd + 1] !== "(") return null;
      const first = parenClose(altEnd + 2);
      if (first <= altEnd + 2) return null;
      const close = Math.max(first, urlClose(altEnd + 1));
      return asMatch([text.slice(at, close + 1), text.slice(at + 2, altEnd), text.slice(altEnd + 2, close)]);
    },
    underscoreEmphasis(at) {
      if (text[at] !== "_" || at + 1 >= n || /[_\s]/.test(text[at + 1]!)) return null;
      // The pattern tries the longer reading first (its optional group), so a later closer wins over one right after
      // the first character.
      const close = longEmphasisClose(at + 3);
      if (close >= 0) return asMatch([text.slice(at, close + 1), text.slice(at + 1, close)]);
      if (text[at + 2] === "_" && !/[\p{L}\p{M}\p{N}_]/u.test(text[at + 3] ?? "")) return asMatch([text.slice(at, at + 3), text[at + 1]]);
      return null;
    },
    asteriskItalic(at) {
      if (text[at] !== "*") return null;
      const first = text[at + 1];
      if (first === undefined || /[\s*]/.test(first)) return null;
      const close = italicClose(at + 2);
      if (close < 0) return null;
      return asMatch([text.slice(at, close + 1), text.slice(at + 1, close)]);
    },
    mathClose(at) {
      return mathCloser(at + 2);
    },
    hardBreak(from) {
      const index = hardBreakAt(from);
      if (index < 0) return null;
      return { index, length: text.indexOf("\n", index) - index + 1 };
    },
    link(at) {
      if (text[at] !== "[") return null;
      const textEnd = linkTables().squareCloseOf[at]!;
      if (textEnd < 0 || text[textEnd + 1] !== "(") return null;
      const urlEnd = urlClose(textEnd + 1);
      return urlEnd < 0 ? null : { textEnd, urlEnd };
    },
  };
}
