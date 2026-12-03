/**
 * Skill references in a text: which catalog skills a `/name` or `$name` token
 * names, by the rules the composer's highlight and the feedback export use.
 * Pure and dependency-free, in core so the Inbox's server reads a comment's
 * references as the window does (the comment sends' skills block); ui's
 * `utils/skillReferences` re-exports it. Moved verbatim from there.
 */
import type { SkillCatalogEntry } from './skill-references-render';

/**
 * Well-known single-segment absolute paths (Filesystem Hierarchy Standard
 * roots). `/run`, `/tmp`, `/etc`… read as filesystem paths in prose, so a
 * `/`-triggered token with one of these names is never extracted as a skill
 * reference, even when a skill shares the name. `$name` remains fully
 * available for such skills, and menu insertion switches a `/` trigger to `$`
 * for them so an inserted reference always survives extraction.
 */
export const RESERVED_PATH_SEGMENTS = new Set([
  'bin', 'boot', 'dev', 'etc', 'home', 'lib', 'lib64', 'media', 'mnt', 'opt',
  'proc', 'root', 'run', 'sbin', 'srv', 'sys', 'tmp', 'usr', 'var',
]);

/**
 * Words that, when they immediately precede a `/`-triggered token on the same
 * line, mark it as prose rather than a skill reference (reproduced false
 * positives against real review comments — see #1229 hardening):
 *
 * - HTTP method verbs: "a POST /agents endpoint", "a GET /show route" — the
 *   token reads as a route path.
 * - Modal auxiliaries: "this step could /simplify a lot" — a modal is
 *   followed by a bare verb, so the token reads as an emphasized verb, not a
 *   skill noun.
 *
 * Deliberately narrow: ordinary verbs ("use /write-better here") and
 * line-starting or post-newline tokens are untouched, `$name` is never
 * affected, and menu insertion switches `/` to `$` when the reference would
 * land after one of these words (see insertSkillReference), so an inserted
 * reference always survives extraction.
 */
const SLASH_PROSE_PRECEDING_WORDS = new Set([
  // HTTP method verbs
  'get', 'head', 'post', 'put', 'delete', 'options', 'patch',
  // Modal auxiliaries
  'can', 'could', 'may', 'might', 'must', 'shall', 'should', 'will', 'would',
]);

const LONGEST_PROSE_PRECEDING_WORD = Math.max(...[...SLASH_PROSE_PRECEDING_WORDS].map((word) => word.length));

/** `[A-Za-z]`, by UTF-16 code unit as the regex it replaces read it. */
function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/**
 * True when the character run immediately before `triggerIndex` is same-line
 * whitespace preceded by one of SLASH_PROSE_PRECEDING_WORDS. A newline (or
 * any non-space boundary) between the word and the trigger breaks the pairing
 * — a line-starting `/name` always reads as deliberate.
 */
export function slashTokenReadsAsProse(text: string, triggerIndex: number): boolean {
  // The rule is `/([A-Za-z]+)[ \t]+$/` on the text before the trigger, walked back from the trigger instead of run
  // over a copy of everything before it (that was a pass over the whole text for each `/name`, every key). The word
  // is the whole letter run before the spaces; one longer than any listed word cannot be listed, so the walk stops.
  let wordEnd = triggerIndex;
  while (wordEnd > 0 && (text[wordEnd - 1] === ' ' || text[wordEnd - 1] === '\t')) wordEnd--;
  if (wordEnd === triggerIndex) return false;
  let wordStart = wordEnd;
  while (wordStart > 0 && isAsciiLetter(text.charCodeAt(wordStart - 1))) {
    wordStart--;
    if (wordEnd - wordStart > LONGEST_PROSE_PRECEDING_WORD) return false;
  }
  return wordStart < wordEnd && SLASH_PROSE_PRECEDING_WORDS.has(text.slice(wordStart, wordEnd).toLowerCase());
}


/** One skill-reference occurrence in a text, with its exact span. */
export interface SkillReferenceToken {
  /** Index of the trigger character. */
  start: number;
  /** Index just past the last name character (excludes trailing punctuation). */
  end: number;
  entry: SkillCatalogEntry;
}

/**
 * Every skill-reference occurrence in the text, in order, WITH positions and
 * without dedupe — this is what the composer's highlight overlay paints, so a
 * name referenced twice highlights twice.
 *
 * A reference is a word-starting `/name` or `$name` whose name matches a
 * catalog entry — an exact-case match wins, with case-insensitive matching as
 * a fallback so a catalog holding two skills differing only by case (e.g.
 * `Write-Better` and `write-better` from different roots) never swaps
 * identities on an explicit pick. Path and prose forms are excluded:
 * - followed by `/` or `\` — a path continuation (`/docs/foo`, `$HOME/bin`);
 * - preceded by `](` — a markdown link destination (`[x](/write-better)`);
 * - a `/` token naming a well-known absolute path segment (`/run`, `/tmp`) —
 *   see RESERVED_PATH_SEGMENTS; `$run` still counts;
 * - a `/` token immediately preceded on the same line by an HTTP verb or a
 *   modal auxiliary ("GET /show", "could /simplify") — see
 *   SLASH_PROSE_PRECEDING_WORDS; `$show` still counts.
 *
 * There is deliberately NO shell-redirect exclusion (`cat /run > out`): the
 * motivating case is already covered by the reserved-path rule, and excluding
 * on a following `<`/`>` produced false negatives on ordinary prose
 * ("use /animate <- this one", "quality: /write-better > everything else").
 */
export function findSkillReferenceTokens(
  text: string,
  catalog: SkillCatalogEntry[],
): SkillReferenceToken[] {
  if (!text || catalog.length === 0) return [];
  // Exact-case entries win; the lowercase map is only a fallback, so two
  // skills differing only by case never collapse into one identity (an
  // explicit `$Write-Better` must never resolve to `write-better` — wrong
  // skill, wrong humanOnly flag, wrong SKILL.md injected). First catalog
  // entry wins each fallback slot, matching discovery's first-seen precedence.
  const byExactName = new Map<string, SkillCatalogEntry>();
  const byLowerName = new Map<string, SkillCatalogEntry>();
  for (const s of catalog) {
    if (!byExactName.has(s.name)) byExactName.set(s.name, s);
    const lower = s.name.toLowerCase();
    if (!byLowerName.has(lower)) byLowerName.set(lower, s);
  }
  const lookup = (n: string) => byExactName.get(n) ?? byLowerName.get(n.toLowerCase());

  const tokens: SkillReferenceToken[] = [];
  const re = /(^|[\s(])([$/])([A-Za-z0-9][A-Za-z0-9._-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const after = text[m.index + m[0].length];
    if (after === '/' || after === '\\') continue;
    // Markdown link destination: `[label](/name)` is a URL, not a reference.
    if (m[1] === '(' && text[m.index - 1] === ']') continue;
    // Sentence-final dots are punctuation, not part of the name ("use $humanizer.").
    const name = m[3].toLowerCase();
    const trimmed = m[3].replace(/\.+$/, '');
    const trimmedName = trimmed.toLowerCase();
    // `/run`-style well-known absolute paths never count (only for `/`).
    if (m[2] === '/' && (RESERVED_PATH_SEGMENTS.has(name) || RESERVED_PATH_SEGMENTS.has(trimmedName)))
      continue;
    // Prose guard (only for `/`): "GET /show" is a route, "could /simplify"
    // is an emphasized verb — never a skill reference.
    if (m[2] === '/' && slashTokenReadsAsProse(text, m.index + m[1].length)) continue;
    const exact = lookup(m[3]);
    const entry = exact ?? lookup(trimmed);
    if (!entry) continue;
    const start = m.index + m[1].length;
    const nameLen = exact ? m[3].length : trimmed.length;
    tokens.push({ start, end: start + 1 + nameLen, entry });
  }
  return tokens;
}

/**
 * Every skill the text references, in first-appearance order, deduped by name.
 * Same matching rules as findSkillReferenceTokens above.
 */
export function extractSkillReferences(
  text: string,
  catalog: SkillCatalogEntry[],
): SkillCatalogEntry[] {
  return uniqueSkillReferences(findSkillReferenceTokens(text, catalog));
}

/**
 * extractSkillReferences from tokens already found (findSkillReferenceTokens), so a caller that has both does not
 * scan the text twice.
 */
export function uniqueSkillReferences(tokens: readonly SkillReferenceToken[]): SkillCatalogEntry[] {
  const found: SkillCatalogEntry[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (seen.has(token.entry.name)) continue;
    seen.add(token.entry.name);
    found.push(token.entry);
  }
  return found;
}
