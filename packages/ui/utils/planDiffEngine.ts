/**
 * Plan Diff Engine
 *
 * Computes line-level diffs between two plan versions, then (for modified
 * blocks that qualify) computes a second-pass word-level diff so the UI
 * can render inline insertions/deletions in context instead of showing
 * the whole old block struck-through above the whole new block.
 *
 * Two-pass hierarchical diff: `diffLines` outer + `diffWordsWithSpace`
 * inner, same shape as `git diff --word-diff`.
 */

import { Diff, diffLines, type Change } from "diff";
import { parseMarkdownToBlocks } from "./parser";
import type { Block } from "../types";

export type PlanDiffBlockParser = (text: string) => Block[];

export interface ComputePlanDiffOptions {
  parseBlocks?: PlanDiffBlockParser;
}

// Scripts written without spaces between words (Han, Kana, Thai, Lao, Khmer, Burmese) stay one token per
// character (its combining marks kept with it), as on main, never one token for a whole run.
const UNICODE_WORD_TOKEN_RE =
  /(\r?\n)|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]\p{M}*|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}])[\p{L}\p{M}\p{N}_])+|[^\S\n\r]+|[\s\S]/gu;
const unicodeWordsWithSpaceDiff = new Diff();
unicodeWordsWithSpaceDiff.tokenize = (value: string) => value.match(UNICODE_WORD_TOKEN_RE) || [];
const diffUnicodeWordsWithSpace = (oldStr: string, newStr: string): Change[] =>
  unicodeWordsWithSpaceDiff.diff(oldStr, newStr) as Change[];

const normalizeLineEndings = (text: string): string => text.replace(/\r\n?/g, "\n");

export interface InlineDiffToken {
  type: "added" | "removed" | "unchanged";
  value: string;
}

export interface InlineDiffWrap {
  type: "heading" | "paragraph" | "list-item";
  /** For headings */
  level?: number;
  /** For list items */
  ordered?: boolean;
  listLevel?: number;
  checked?: boolean;
  orderedStart?: number;
}

export interface PlanDiffBlock {
  /** What kind of change this block represents */
  type: "added" | "removed" | "modified" | "unchanged";
  /** The content for this block (new content for added/modified, old content for removed, full content for unchanged) */
  content: string;
  /** For 'modified' blocks: the old content that was replaced */
  oldContent?: string;
  /** Number of lines in this block */
  lines: number;
  /** Present only on 'modified' blocks that pass the qualification gate for word-level inline diff. */
  inlineTokens?: InlineDiffToken[];
  /** Structural wrap metadata paired with inlineTokens. */
  inlineWrap?: InlineDiffWrap;
  /**
   * Source line range of this block in the OLD text: 1-based, inclusive,
   * trimmed of leading and trailing blank lines. Absent when the block has
   * no non-blank old line (added blocks, or an all-blank chunk). Filled by
   * `computePlanDiff`; plan review ignores it.
   */
  oldStart?: number;
  oldEnd?: number;
  /** Same as `oldStart`/`oldEnd`, in the NEW text (absent on removed blocks). */
  newStart?: number;
  newEnd?: number;
}

export interface PlanDiffStats {
  additions: number;
  deletions: number;
  modifications: number;
}

/**
 * Count lines in a string (handles trailing newline correctly).
 */
function countLines(text: string): number {
  const lines = text.split("\n");
  // diffLines often includes a trailing empty string from the final newline
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    return lines.length - 1;
  }
  return lines.length;
}

/**
 * The trimmed line range a chunk occupies when its first line is `start`
 * (1-based): leading and trailing blank lines are not counted. Empty when the
 * chunk has no non-blank line.
 */
function trimmedLineRange(
  value: string,
  start: number
): { start?: number; end?: number } {
  const lines = value.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  let first = 0;
  while (first < lines.length && lines[first].trim() === "") first++;
  if (first >= lines.length) return {};
  let last = lines.length - 1;
  while (last > first && lines[last].trim() === "") last--;
  return { start: start + first, end: start + last };
}

function oldRange(value: string, start: number): Pick<PlanDiffBlock, "oldStart" | "oldEnd"> {
  const r = trimmedLineRange(value, start);
  return r.start === undefined ? {} : { oldStart: r.start, oldEnd: r.end };
}

function newRange(value: string, start: number): Pick<PlanDiffBlock, "newStart" | "newEnd"> {
  const r = trimmedLineRange(value, start);
  return r.start === undefined ? {} : { newStart: r.start, newEnd: r.end };
}

const INLINE_DIFFABLE_TYPES = new Set<Block["type"]>([
  "paragraph",
  "heading",
  "list-item",
]);

function structuralFieldsMatch(a: Block, b: Block): boolean {
  if (a.type !== b.type) return false;
  if (a.type === "heading") return a.level === b.level;
  if (a.type === "list-item") {
    return (
      a.ordered === b.ordered &&
      a.level === b.level &&
      a.checked === b.checked
    );
  }
  return true; // paragraph
}

// Sentinel used to replace inline-code spans before word-diffing. Must be
// made entirely of word characters ([A-Za-z0-9_]) so diffWordsWithSpace
// treats it as a single atomic token — word-boundary splits (\b) happen at
// transitions between word and non-word chars, so any non-word character
// inside the sentinel would cause the tokenizer to fragment it mid-diff
// and defeat the round-trip. Collision with real plan text is implausible.
const SENTINEL_PREFIX = "__PLDIFFCODE";
const SENTINEL_SUFFIX = "PLDIFFCODE__";
const SENTINEL_PATTERN = /__PLDIFFCODE\d+PLDIFFCODE__/g;
const CODE_SPAN_PATTERN = /`[^`]+`/g;

/**
 * Replace every inline-code span in `text` with a numeric sentinel so that
 * diffWordsWithSpace treats the span as an atomic token. Identical spans on
 * both sides share the same sentinel, so they pair as unchanged. Different
 * spans get different sentinels and diff as whole-span add/remove tokens.
 *
 * The sentinel sits in place of the backticks, so diff markers injected
 * later by the unified-string builder never land *between* backticks — which
 * is the hazard the old backtick gate was protecting against.
 */
function sentinelFor(id: number): string {
  return `${SENTINEL_PREFIX}${id}${SENTINEL_SUFFIX}`;
}

function substituteCodeSpans(
  text: string,
  codeMap: Map<string, string>,
  codeToId: Map<string, number>
): string {
  return text.replace(CODE_SPAN_PATTERN, (match) => {
    let id = codeToId.get(match);
    if (id === undefined) {
      id = codeToId.size;
      codeMap.set(sentinelFor(id), match);
      codeToId.set(match, id);
    }
    return sentinelFor(id);
  });
}

function restoreCodeSpans(
  value: string,
  codeMap: Map<string, string>
): string {
  if (codeMap.size === 0) return value;
  return value.replace(SENTINEL_PATTERN, (m) => codeMap.get(m) ?? m);
}

// Inline-math sentinel (`$...$`, non-escaped, non-double-dollar) so word
// diffing treats inline formulas as atomic tokens instead of injecting
// <ins>/<del> tags inside a KaTeX span.
const MATH_SENTINEL_PREFIX = "__PLDIFFMATH";
const MATH_SENTINEL_SUFFIX = "PLDIFFMATH__";
const MATH_SENTINEL_PATTERN = /__PLDIFFMATH\d+PLDIFFMATH__/g;

function mathSentinelFor(id: number): string {
  return `${MATH_SENTINEL_PREFIX}${id}${MATH_SENTINEL_SUFFIX}`;
}

function substituteMathSpans(
  text: string,
  mathMap: Map<string, string>,
  mathToId: Map<string, number>
): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\" && i + 1 < text.length) {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (text[i] === "$" && text[i + 1] !== "$") {
      let end = -1;
      for (let j = i + 1; j < text.length; j++) {
        if (text[j] === "\\") {
          j++;
          continue;
        }
        if (text[j] === "$" && text[j + 1] !== "$") {
          end = j;
          break;
        }
      }
      if (end > i + 1) {
        const inner = text.slice(i + 1, end);
        const afterClose = text[end + 1];
        const looksLikeMoney =
          /^\s*\d/.test(inner) && afterClose !== undefined && /\d/.test(afterClose);
        if (!looksLikeMoney && inner.trim()) {
          const match = text.slice(i, end + 1);
          let id = mathToId.get(match);
          if (id === undefined) {
            id = mathToId.size;
            mathMap.set(mathSentinelFor(id), match);
            mathToId.set(match, id);
          }
          out += mathSentinelFor(id);
          i = end + 1;
          continue;
        }
      }
    }
    out += text[i];
    i++;
  }
  return out;
}

function restoreMathSpans(
  value: string,
  mathMap: Map<string, string>
): string {
  if (mathMap.size === 0) return value;
  return value.replace(MATH_SENTINEL_PATTERN, (m) => mathMap.get(m) ?? m);
}

// Link sentinel. Same trick as inline-code spans but applied to markdown
// links [text](url) so diffWordsWithSpace treats each whole link atomically.
// Without this pass, a URL-only change like [docs](old) → [docs](new) would
// tokenize on "old"/"new" and inject <ins>/<del> markers into the raw
// Markdown, producing `[docs](https://<del>old</del><ins>new</ins>.example)`.
// InlineMarkdown's link regex would then swallow those tags into the href,
// rendering an unchanged-looking link with a broken URL. Atomizing the link
// means URL-only changes render as old-link-struck + new-link-green, each
// rendered as a real, clickable anchor. Tradeoff: word-level highlighting
// inside link anchor text goes away — the whole link is the diff unit.
// An image's `!` goes with its link, so a changed image stays an image.
const LINK_SENTINEL_PREFIX = "__PLDIFFLINK";
const LINK_SENTINEL_SUFFIX = "PLDIFFLINK__";
const LINK_SENTINEL_PATTERN = /__PLDIFFLINK\d+PLDIFFLINK__/g;
const LINK_PATTERN = /!?\[[^\]]*\]\([^)]+\)/g;

function linkSentinelFor(id: number): string {
  return `${LINK_SENTINEL_PREFIX}${id}${LINK_SENTINEL_SUFFIX}`;
}

function substituteLinks(
  text: string,
  linkMap: Map<string, string>,
  linkToId: Map<string, number>
): string {
  return text.replace(LINK_PATTERN, (match) => {
    let id = linkToId.get(match);
    if (id === undefined) {
      id = linkToId.size;
      linkMap.set(linkSentinelFor(id), match);
      linkToId.set(match, id);
    }
    return linkSentinelFor(id);
  });
}

function restoreLinks(
  value: string,
  linkMap: Map<string, string>
): string {
  if (linkMap.size === 0) return value;
  return value.replace(LINK_SENTINEL_PATTERN, (m) => linkMap.get(m) ?? m);
}

// Fenced-block sentinel. Same idea as the inline-code sentinel above, but
// applied at block granularity BEFORE diffLines runs. Without this pass,
// diffLines finds common lines like the closing ```, a shared `}`, or a
// blank line between two otherwise-rewritten code blocks, and fragments
// the block into 4-6 separate diff chunks. Each chunk then renders
// independently (half a fence here, a stray `}` paragraph there, an
// empty <pre> where the lone closing ``` landed) — the visually "messy"
// cascade after case ⑩. By collapsing each whole fenced block to a
// single-line sentinel, diffLines treats the block atomically: it
// becomes one modified pair, rendered as a clean before/after.
// Capture the opening fence's backtick count and back-reference it on the
// closer so nested fences (e.g., 4-backtick outer wrapping a 3-backtick
// example) are matched atomically — the inner closer has fewer backticks
// than \1 and is correctly skipped by the lazy content scanner.
const FENCE_SENTINEL_PREFIX = "__PLDIFFFENCE";
const FENCE_SENTINEL_SUFFIX = "PLDIFFFENCE__";
const FENCE_SENTINEL_PATTERN = /__PLDIFFFENCE\d+PLDIFFFENCE__/g;
const FENCE_BLOCK_PATTERN = /^(`{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm;

function fenceSentinelFor(id: number): string {
  return `${FENCE_SENTINEL_PREFIX}${id}${FENCE_SENTINEL_SUFFIX}`;
}

function substituteFencedBlocks(
  text: string,
  fenceMap: Map<string, string>,
  fenceToId: Map<string, number>
): string {
  return text.replace(FENCE_BLOCK_PATTERN, (match) => {
    let id = fenceToId.get(match);
    if (id === undefined) {
      id = fenceToId.size;
      fenceMap.set(fenceSentinelFor(id), match);
      fenceToId.set(match, id);
    }
    return fenceSentinelFor(id);
  });
}

// A quote (a run of `>` lines) that holds a code fence is one block in the
// rendered plan, and each diff chunk renders as its own quote. Diffed line
// by line, an edit inside the quoted fence split it into chunks holding half
// a fence each, so one chunk opened a fence it never closed and rendered the
// prose after it as code. The whole run is therefore one atomic unit, like
// an unquoted fence. Quotes without a fence keep line-level diffing. Runs
// after substituteFencedBlocks, so a `>` line inside an unquoted fence is
// already behind its sentinel and never starts a run.
const QUOTE_RUN_PATTERN = /^[ \t]*>[^\n]*(?:\n[ \t]*>[^\n]*)*/gm;
const QUOTED_FENCE_LINE = /^[ \t]*(?:>[ \t]?)+[ \t]*`{3,}/m;

function substituteQuotedFenceRuns(
  text: string,
  fenceMap: Map<string, string>,
  fenceToId: Map<string, number>
): string {
  return text.replace(QUOTE_RUN_PATTERN, (match) => {
    if (!QUOTED_FENCE_LINE.test(match)) return match;
    let id = fenceToId.get(match);
    if (id === undefined) {
      id = fenceToId.size;
      fenceMap.set(fenceSentinelFor(id), match);
      fenceToId.set(match, id);
    }
    return fenceSentinelFor(id);
  });
}

function restoreFencedBlocks(
  value: string,
  fenceMap: Map<string, string>
): string {
  if (fenceMap.size === 0) return value;
  return value.replace(FENCE_SENTINEL_PATTERN, (m) => fenceMap.get(m) ?? m);
}

// Inline-emphasis sentinels. Each balanced markdown emphasis pair
// (`**...**`, `__...__`, `~~...~~`, `*...*`, `_..._`) gets a unique
// word-char sentinel before `diffWordsWithSpace` runs so that:
//
//   - The whole phrase diffs as a single atomic token (sentinels contain
//     no whitespace, and `diffWordsWithSpace` splits on whitespace).
//   - Identical phrases on both sides pair as unchanged via sentinel
//     identity; different phrases pair as a single remove + add.
//
// This is the "pair" form of atomization discussed in the bold-phrase
// design doc: it reliably handles both single-word (`**important**`) and
// multi-word (`**preliminary analysis**`) emphasis without fragmenting
// the closing delimiter into unchanged-tail tokens, which the earlier
// single-delimiter substitution couldn't achieve.
//
// Pair matching uses CommonMark-ish flanking rules: opening delimiter
// must not be preceded by a word char and must be followed by a non-space
// char; closing delimiter must be preceded by a non-space char and not
// followed by a word char. Content is matched lazily. Stray unbalanced
// delimiters (e.g., `2**3` arithmetic) don't match and are left verbatim,
// preserving existing behaviour.
//
// Longest-first ordering (`**`/`__`/`~~` before `*`/`_`) prevents single
// delimiters from eating the inside of a double-delim pair.
const PAIR_SENTINEL_PREFIX = "PLDIFFEMPH";
const PAIR_SENTINEL_PATTERN = /PLDIFFEMPH\d+ZZ/g;

const PAIR_PATTERNS: Array<{ delim: string; regex: RegExp }> = [
  // Triples first so `***foo***` (bold+italic) atomizes as one token
  // instead of being split into `**` pair plus a leftover `*`.
  { delim: "***", regex: /(?<![\p{L}\p{M}\p{N}_])\*\*\*(\S(?:[\s\S]*?\S)?)\*\*\*(?![\p{L}\p{M}\p{N}_])/gu },
  {
    delim: "___",
    regex: /(?<![\p{L}\p{M}\p{N}])___(\S(?:[\s\S]*?\S)?)___(?![\p{L}\p{M}\p{N}])/gu,
  },
  { delim: "**", regex: /(?<![\p{L}\p{M}\p{N}_])\*\*(\S(?:[\s\S]*?\S)?)\*\*(?![\p{L}\p{M}\p{N}_])/gu },
  // `__` with word-boundary guard to protect intraword underscores
  // (e.g., `my__var__name`, `ملف__البيانات`). Same for `_` below.
  {
    delim: "__",
    regex: /(?<![\p{L}\p{M}\p{N}])__(\S(?:[\s\S]*?\S)?)__(?![\p{L}\p{M}\p{N}])/gu,
  },
  { delim: "~~", regex: /(?<![\p{L}\p{M}\p{N}_])~~(\S(?:[\s\S]*?\S)?)~~(?![\p{L}\p{M}\p{N}_])/gu },
  { delim: "*", regex: /(?<![\p{L}\p{M}\p{N}_])\*(\S(?:[^*]*?\S)?)\*(?![\p{L}\p{M}\p{N}_])/gu },
  {
    delim: "_",
    regex: /(?<![\p{L}\p{M}\p{N}])_(\S(?:[^_]*?\S)?)_(?![\p{L}\p{M}\p{N}])/gu,
  },
];

function pairSentinelFor(id: number): string {
  return `${PAIR_SENTINEL_PREFIX}${id}ZZ`;
}

function substituteEmphasisPairs(
  text: string,
  pairMap: Map<string, string>,
  pairToId: Map<string, number>
): string {
  for (const { regex } of PAIR_PATTERNS) {
    text = text.replace(regex, (match) => {
      let id = pairToId.get(match);
      if (id === undefined) {
        id = pairToId.size;
        pairMap.set(pairSentinelFor(id), match);
        pairToId.set(match, id);
      }
      return pairSentinelFor(id);
    });
  }
  return text;
}

function restoreEmphasisPairs(
  value: string,
  pairMap: Map<string, string>
): string {
  if (pairMap.size === 0) return value;
  return value.replace(PAIR_SENTINEL_PATTERN, (m) => pairMap.get(m) ?? m);
}

// Hyphen sentinel. Hyphens between word chars (e.g. `ninety-five`,
// `64-byte`, `state-of-the-art`) are semantic compound words, not two
// tokens. `diffWordsWithSpace` splits on word boundaries, so without
// this pass `ninety-five` → `ninety-nine` fragments into an unchanged
// `ninety-` prefix and a swapped `five`/`nine` suffix, producing
// visually noisy partial-word diffs that confuse readers.
//
// Replace each infix hyphen with a word-char marker before diffing and
// restore afterwards. The sentinel is a fixed string (no per-instance
// id) because all hyphens restore to the same character — uniqueness
// isn't needed, only opacity to the word-boundary tokenizer.
//
// Runs AFTER the code/link/emphasis sentinel passes so hyphens inside
// those constructs (e.g. `**state-of-the-art**`, `[link-text](url)`)
// are already hidden and not re-processed here.
const HYPHEN_SENTINEL = "PLDIFFHYZZ";
const HYPHEN_SENTINEL_PATTERN = /PLDIFFHYZZ/g;
const HYPHEN_INFIX_PATTERN = /(?<=[\p{L}\p{M}\p{N}_])-(?=[\p{L}\p{M}\p{N}_])/gu;

function substituteHyphens(text: string): string {
  return text.replace(HYPHEN_INFIX_PATTERN, HYPHEN_SENTINEL);
}

function restoreHyphens(value: string): string {
  return value.replace(HYPHEN_SENTINEL_PATTERN, "-");
}

// Coalescing pass (Commit 2). After `diffWordsWithSpace` and sentinel
// restoration, adjacent word-level changes separated by only "thin"
// unchanged tokens (whitespace + closed punctuation) get merged into a
// single phrase-level swap. This turns alternating red/green word-noise
// into a readable before/after, and rescues the A3 regression where
// mashed sentinel-plus-word tokens would otherwise render as fragmented
// literal delimiters inside colored tags.
//
// Definitions (from the design doc):
//   - change site: contiguous non-unchanged run
//   - thin unchanged: value consists only of whitespace + { , . ; : — – " ' }
//     (parens/brackets EXCLUDED so inline links stay as hard boundaries)
//   - dirty run: maximal sequence of change sites joined by thin-unchanged
// Coalesce when a dirty run has ≥2 change sites (asymmetric counts allowed).
// Single-site dirty runs pass through so isolated swaps keep word-level
// highlighting.
const THIN_UNCHANGED_RE =
  /^[\s,.;:،؛؟—–"'‘’“”]+$/;

function isChangeToken(t: InlineDiffToken): boolean {
  return t.type !== "unchanged";
}

function isThinUnchangedToken(t: InlineDiffToken): boolean {
  return t.type === "unchanged" && THIN_UNCHANGED_RE.test(t.value);
}

function coalesceChangeTokens(tokens: InlineDiffToken[]): InlineDiffToken[] {
  const out: InlineDiffToken[] = [];
  let i = 0;
  while (i < tokens.length) {
    if (!isChangeToken(tokens[i])) {
      out.push(tokens[i]);
      i++;
      continue;
    }
    // Scan first change site.
    let lastChangeEnd = i;
    while (
      lastChangeEnd + 1 < tokens.length &&
      isChangeToken(tokens[lastChangeEnd + 1])
    ) {
      lastChangeEnd++;
    }
    let siteCount = 1;
    while (true) {
      let scan = lastChangeEnd + 1;
      while (scan < tokens.length && isThinUnchangedToken(tokens[scan])) scan++;
      if (scan < tokens.length && isChangeToken(tokens[scan])) {
        let newEnd = scan;
        while (
          newEnd + 1 < tokens.length &&
          isChangeToken(tokens[newEnd + 1])
        ) {
          newEnd++;
        }
        lastChangeEnd = newEnd;
        siteCount++;
      } else {
        break;
      }
    }
    if (siteCount >= 2) {
      let removedText = "";
      let addedText = "";
      for (let j = i; j <= lastChangeEnd; j++) {
        const t = tokens[j];
        if (t.type === "removed") removedText += t.value;
        else if (t.type === "added") addedText += t.value;
        else {
          removedText += t.value;
          addedText += t.value;
        }
      }
      if (removedText.length > 0)
        out.push({ type: "removed", value: removedText });
      if (addedText.length > 0) out.push({ type: "added", value: addedText });
    } else {
      for (let j = i; j <= lastChangeEnd; j++) out.push(tokens[j]);
    }
    i = lastChangeEnd + 1;
  }
  return out;
}

function wrapFromBlock(block: Block): InlineDiffWrap {
  if (block.type === "heading") {
    return { type: "heading", level: block.level };
  }
  if (block.type === "list-item") {
    return {
      type: "list-item",
      ordered: block.ordered,
      listLevel: block.level,
      checked: block.checked,
      orderedStart: block.orderedStart,
    };
  }
  return { type: "paragraph" };
}

/**
 * Second-pass word diff on the inline content of a modified block.
 * Returns null (falls back to block-level rendering) if the block doesn't
 * pass the qualification gate. Gate is whitelist-based on block type:
 * only single-block prose-like modifications get the inline treatment.
 */
export function computeInlineDiff(
  oldContent: string,
  newContent: string,
  parseBlocks: PlanDiffBlockParser = parseMarkdownToBlocks
): { tokens: InlineDiffToken[]; wrap: InlineDiffWrap } | null {
  const oldBlocks = parseBlocks(oldContent);
  const newBlocks = parseBlocks(newContent);

  if (oldBlocks.length !== 1 || newBlocks.length !== 1) return null;

  const [a] = oldBlocks;
  const [b] = newBlocks;

  if (!INLINE_DIFFABLE_TYPES.has(a.type)) return null;
  if (!structuralFieldsMatch(a, b)) return null;

  // Atomic passes before word-diffing (longest-lived sentinels first):
  //   1. Inline code spans — protect backtick-wrapped content so diff markers
  //      never land between backticks (see SENTINEL_PREFIX comment).
  //   2. Markdown links [text](url) — protect the whole link so diff markers
  //      never land inside the link's bracketed text or parenthesized href.
  //   3. Balanced emphasis pairs (**…**, __…__, ~~…~~, *…*, _…_) — replace
  //      each whole pair with a unique word-char sentinel so the phrase
  //      diffs atomically, avoiding the fragmented/unbalanced-delimiter
  //      output that whitespace-splitting `diffWordsWithSpace` produces
  //      for multi-word emphasis changes.
  //   4. Infix hyphens — replace `-` between word chars with a word-char
  //      marker so hyphenated compounds (`ninety-five`, `64-byte`,
  //      `state-of-the-art`) diff as single atomic tokens instead of
  //      fragmenting into an unchanged prefix + swapped suffix.
  //
  // Code spans are substituted first so that a backticked literal like
  // `[fake](link)` is treated as code and not accidentally captured by the
  // link regex; similarly, code and link sentinels are opaque to the
  // emphasis-pair regex. Hyphens run last so that hyphens inside those
  // constructs are already hidden. Restorations run in reverse order.
  const codeMap = new Map<string, string>();
  const codeToId = new Map<string, number>();
  const mathMap = new Map<string, string>();
  const mathToId = new Map<string, number>();
  const linkMap = new Map<string, string>();
  const linkToId = new Map<string, number>();
  const pairMap = new Map<string, string>();
  const pairToId = new Map<string, number>();

  let substA = substituteCodeSpans(a.content, codeMap, codeToId);
  let substB = substituteCodeSpans(b.content, codeMap, codeToId);
  substA = substituteMathSpans(substA, mathMap, mathToId);
  substB = substituteMathSpans(substB, mathMap, mathToId);
  substA = substituteLinks(substA, linkMap, linkToId);
  substB = substituteLinks(substB, linkMap, linkToId);
  substA = substituteEmphasisPairs(substA, pairMap, pairToId);
  substB = substituteEmphasisPairs(substB, pairMap, pairToId);
  substA = substituteHyphens(substA);
  substB = substituteHyphens(substB);

  const changes = diffUnicodeWordsWithSpace(substA, substB);
  const rawTokens: InlineDiffToken[] = changes.map((c) => ({
    type: c.added ? "added" : c.removed ? "removed" : "unchanged",
    value: restoreCodeSpans(
      restoreMathSpans(
        restoreLinks(
          restoreEmphasisPairs(restoreHyphens(c.value), pairMap),
          linkMap
        ),
        mathMap
      ),
      codeMap
    ),
  }));

  // Coalesce adjacent change sites separated by thin unchanged context into
  // single phrase-level swaps. Turns alternating red/green word-noise into
  // a readable before/after, and rescues the Case-2 regression where
  // wrapping a previously-plain phrase in emphasis would otherwise surface
  // as fragmented literal delimiters inside colored tags.
  const tokens = coalesceChangeTokens(rawTokens);

  // Build the render wrapper from the NEW block so ordered-list items that
  // renumbered (e.g., 3. → 4. because a step was inserted above) display the
  // current plan's numeral rather than the previous version's.
  return { tokens, wrap: wrapFromBlock(b) };
}

/**
 * Longest pair of chunks a code document's modified block word-diffs inline.
 * Past it the diff view stacks old over new, so a rewritten block of a large
 * config file never runs one big word diff on the main thread.
 */
export const CODE_INLINE_DIFF_LIMIT = 8 * 1024;

/**
 * Word-level tokens for a modified block of a config or data file
 * (`renderAs: "code"`), or null when the pair is too long to diff inline.
 *
 * `computeInlineDiff` gates on the markdown parse (a `#` comment line is a
 * heading there, and its tokens drop the `#`), so a code document diffs the
 * raw text instead: every character of both sides survives in the tokens.
 */
export function computeCodeInlineDiff(oldText: string, newText: string): InlineDiffToken[] | null {
  if (oldText.length + newText.length > CODE_INLINE_DIFF_LIMIT) return null;
  // A chunk ends with its line's newline; diffing without it keeps a token from
  // straddling the end of the block.
  const strip = (text: string) => text.replace(/\n$/, "");
  return diffUnicodeWordsWithSpace(strip(oldText), strip(newText)).map((c) => ({
    type: c.added ? "added" : c.removed ? "removed" : "unchanged",
    value: c.value,
  }));
}

/**
 * Compute the diff between two plan versions.
 *
 * Groups consecutive remove+add changes into "modified" blocks for
 * better rendering (showing what was replaced rather than separate
 * remove and add blocks). For each modified block, attempts a word-level
 * sub-diff; blocks that pass the qualification gate get `inlineTokens`
 * populated for inline rendering.
 */
export function computePlanDiff(
  oldText: string,
  newText: string,
  options: ComputePlanDiffOptions = {}
): { blocks: PlanDiffBlock[]; stats: PlanDiffStats } {
  const parseBlocks = options.parseBlocks ?? parseMarkdownToBlocks;
  const oldLines = normalizeLineEndings(oldText);
  const newLines = normalizeLineEndings(newText);

  // Pre-pass: collapse every fenced code block to a single-line sentinel
  // so diffLines treats each whole fence atomically. See the comment on
  // FENCE_BLOCK_PATTERN for the failure this prevents.
  const fenceMap = new Map<string, string>();
  const fenceToId = new Map<string, number>();
  const substOld = substituteQuotedFenceRuns(
    substituteFencedBlocks(oldLines, fenceMap, fenceToId),
    fenceMap,
    fenceToId,
  );
  const substNew = substituteQuotedFenceRuns(
    substituteFencedBlocks(newLines, fenceMap, fenceToId),
    fenceMap,
    fenceToId,
  );

  const rawChanges: Change[] = diffLines(substOld, substNew);
  // Restore the fenced-block content on each change value before the
  // block-building loop consumes it, so downstream rendering and the
  // inline-diff pass see the original fence text.
  const changes: Change[] = rawChanges.map((c) => ({
    ...c,
    value: restoreFencedBlocks(c.value, fenceMap),
  }));

  const blocks: PlanDiffBlock[] = [];
  const stats: PlanDiffStats = { additions: 0, deletions: 0, modifications: 0 };
  // First line (1-based) of the next chunk on each side; the restored chunk
  // values hold the real source lines, so counting them keeps both in step.
  let oldLine = 1;
  let newLine = 1;

  for (let i = 0; i < changes.length; i++) {
    const change = changes[i];
    const next = changes[i + 1];

    if (change.removed && next?.added) {
      // Adjacent remove + add = modification
      const inline = computeInlineDiff(change.value, next.value, parseBlocks);
      blocks.push({
        type: "modified",
        content: next.value,
        oldContent: change.value,
        lines: countLines(next.value),
        ...(inline ? { inlineTokens: inline.tokens, inlineWrap: inline.wrap } : {}),
        ...oldRange(change.value, oldLine),
        ...newRange(next.value, newLine),
      });
      oldLine += countLines(change.value);
      newLine += countLines(next.value);
      stats.modifications++;
      stats.additions += countLines(next.value);
      stats.deletions += countLines(change.value);
      i++; // skip the next (add) since we consumed it
    } else if (change.added) {
      blocks.push({
        type: "added",
        content: change.value,
        lines: countLines(change.value),
        ...newRange(change.value, newLine),
      });
      newLine += countLines(change.value);
      stats.additions += countLines(change.value);
    } else if (change.removed) {
      blocks.push({
        type: "removed",
        content: change.value,
        lines: countLines(change.value),
        ...oldRange(change.value, oldLine),
      });
      oldLine += countLines(change.value);
      stats.deletions += countLines(change.value);
    } else {
      blocks.push({
        type: "unchanged",
        content: change.value,
        lines: countLines(change.value),
        ...oldRange(change.value, oldLine),
        ...newRange(change.value, newLine),
      });
      oldLine += countLines(change.value);
      newLine += countLines(change.value);
    }
  }

  return { blocks, stats };
}

// --- Folding unchanged runs (code review's rendered Markdown diff) ---------

/** A run of unchanged sections hidden behind one row. */
export interface PlanDiffFold {
  kind: "fold";
  /** Stable for the same diff: `fold-<block index>-<first hidden piece>`. */
  key: string;
  /** The hidden sections, each an 'unchanged' block with its own ranges. */
  pieces: PlanDiffBlock[];
  /** How many sections are hidden (`pieces.length`). */
  sectionCount: number;
  /** Plain text of the hidden headings, at most three. */
  headings: string[];
  oldStart?: number;
  oldEnd?: number;
  newStart?: number;
  newEnd?: number;
}

export type PlanDiffSegment =
  | { kind: "block"; block: PlanDiffBlock; index: number }
  | PlanDiffFold;

const MAX_FOLD_HEADINGS = 3;

/** Heading text without inline markdown markers. */
function plainHeadingText(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface UnchangedPiece {
  piece: PlanDiffBlock;
  heading?: string;
}

/**
 * Split an unchanged chunk into one piece per markdown block: each piece is
 * the exact source text from its block's first line up to the next block's
 * (blank lines stay with the piece before them; anything before the first
 * block, such as frontmatter, stays with the first piece). Concatenating the
 * pieces gives the chunk back byte for byte.
 */
function splitUnchangedChunk(
  block: PlanDiffBlock,
  parseBlocks: PlanDiffBlockParser = parseMarkdownToBlocks
): UnchangedPiece[] {
  const content = block.content;
  const parsed = parseBlocks(content);
  if (parsed.length <= 1) {
    const only = parsed[0];
    return [only?.type === "heading" ? { piece: block, heading: plainHeadingText(only.content) } : { piece: block }];
  }

  // Character offset of the start of each 1-based line.
  const lineOffsets: number[] = [0];
  for (let i = 0; i < content.length; i++) {
    if (content[i] === "\n") lineOffsets.push(i + 1);
  }
  const lineCount = countLines(content);
  const starts = Array.from(
    new Set(parsed.map((b) => b.startLine).filter((line) => line >= 1 && line <= lineCount))
  ).sort((a, b) => a - b);
  if (starts.length === 0) return [{ piece: block }];
  starts[0] = 1;

  // The chunk's untrimmed first line on each side (its ranges are trimmed).
  const contentLines = content.split("\n");
  let leadingBlank = 0;
  while (leadingBlank < contentLines.length && contentLines[leadingBlank].trim() === "") leadingBlank++;
  const oldBase = block.oldStart !== undefined ? block.oldStart - leadingBlank : undefined;
  const newBase = block.newStart !== undefined ? block.newStart - leadingBlank : undefined;

  const headingByStart = new Map<number, string>();
  for (const b of parsed) {
    if (b.type === "heading" && !headingByStart.has(b.startLine)) {
      headingByStart.set(b.startLine, plainHeadingText(b.content));
    }
  }

  return starts.map((startLine, i) => {
    const nextStart = starts[i + 1];
    const from = lineOffsets[startLine - 1] ?? content.length;
    const to = nextStart !== undefined ? lineOffsets[nextStart - 1] ?? content.length : content.length;
    const pieceContent = content.slice(from, to);
    const piece: PlanDiffBlock = {
      type: "unchanged",
      content: pieceContent,
      lines: countLines(pieceContent),
      ...(oldBase !== undefined ? oldRange(pieceContent, oldBase + startLine - 1) : {}),
      ...(newBase !== undefined ? newRange(pieceContent, newBase + startLine - 1) : {}),
    };
    // A heading piece begins at the heading itself (i > 0), or the first
    // piece's parsed block is the heading.
    const heading = headingByStart.get(i === 0 ? parsed[0].startLine : startLine);
    return heading !== undefined ? { piece, heading } : { piece };
  });
}

/** The span of several pieces' ranges on each side. */
function spanOf(pieces: PlanDiffBlock[]): Pick<PlanDiffBlock, "oldStart" | "oldEnd" | "newStart" | "newEnd"> {
  const withOld = pieces.filter((p) => p.oldStart !== undefined);
  const withNew = pieces.filter((p) => p.newStart !== undefined);
  return {
    ...(withOld.length > 0
      ? { oldStart: withOld[0].oldStart, oldEnd: withOld[withOld.length - 1].oldEnd }
      : {}),
    ...(withNew.length > 0
      ? { newStart: withNew[0].newStart, newEnd: withNew[withNew.length - 1].newEnd }
      : {}),
  };
}

/** Consecutive pieces as one unchanged block (kept together so list numbering stays continuous). */
function joinPieces(pieces: PlanDiffBlock[]): PlanDiffBlock {
  if (pieces.length === 1) return pieces[0];
  const content = pieces.map((p) => p.content).join("");
  return { type: "unchanged", content, lines: countLines(content), ...spanOf(pieces) };
}

/**
 * Fold long runs of unchanged sections behind one row, the way a code diff
 * folds unmodified lines. Changed blocks pass through. Each unchanged block
 * keeps `context` sections next to each neighbouring change visible (none
 * toward the start or end of the document) and folds the rest when at least
 * `minHidden` would be hidden; otherwise it is shown whole, untouched.
 *
 * Pure: the same blocks always give the same segments and fold keys.
 */
export function foldUnchangedPlanDiff(
  blocks: PlanDiffBlock[],
  options: { context?: number; minHidden?: number; parseBlocks?: PlanDiffBlockParser } = {}
): PlanDiffSegment[] {
  const context = Math.max(0, options.context ?? 1);
  const minHidden = Math.max(1, options.minHidden ?? 2);
  const parseBlocks = options.parseBlocks ?? parseMarkdownToBlocks;
  const segments: PlanDiffSegment[] = [];

  blocks.forEach((block, index) => {
    if (block.type !== "unchanged") {
      segments.push({ kind: "block", block, index });
      return;
    }
    const pieces = splitUnchangedChunk(block, parseBlocks);
    const head = index > 0 ? Math.min(context, pieces.length) : 0;
    const tail = index < blocks.length - 1 ? Math.min(context, pieces.length - head) : 0;
    const hidden = pieces.length - head - tail;
    if (hidden < minHidden) {
      segments.push({ kind: "block", block, index });
      return;
    }
    if (head > 0) {
      segments.push({ kind: "block", block: joinPieces(pieces.slice(0, head).map((p) => p.piece)), index });
    }
    const folded = pieces.slice(head, head + hidden);
    const foldPieces = folded.map((p) => p.piece);
    segments.push({
      kind: "fold",
      key: `fold-${index}-${head}`,
      pieces: foldPieces,
      sectionCount: foldPieces.length,
      headings: folded
        .map((p) => p.heading)
        .filter((h): h is string => !!h)
        .slice(0, MAX_FOLD_HEADINGS),
      ...spanOf(foldPieces),
    });
    if (tail > 0) {
      segments.push({
        kind: "block",
        block: joinPieces(pieces.slice(head + hidden).map((p) => p.piece)),
        index,
      });
    }
  });

  return segments;
}
