/**
 * Search-based code navigation — shared types and pure logic.
 *
 * Runtime-agnostic: both Bun and Node servers provide their own
 * CodeNavRuntime implementation to run subprocess commands.
 */

import { parseDiffGitHeader, parseDiffMetadataPathLines, patchHeaderLines, splitPatchFiles } from "./diff-paths";

function isSafeFilePath(filePath: string): boolean {
  return !filePath.includes("..") && !filePath.startsWith("/");
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CodeNavRequest {
  symbol: string;
  filePath: string;
  line: number;
  charStart: number;
  side: "old" | "new";
  language?: string;
}

export interface CodeNavLocation {
  kind: "definition" | "reference";
  confidence: "likely" | "possible";
  filePath: string;
  line: number;
  column: number;
  snippet: string;
}

export interface CodeNavResponse {
  /** `external`: answered by the resolver at PLANNOTATOR_CODE_NAV_URL. */
  backend: "search" | "external" | "unavailable";
  complete: boolean;
  definitions: CodeNavLocation[];
  references: CodeNavLocation[];
  stats: { elapsedMs: number; capped: boolean };
  searchScope: "head";
}

export interface CodeNavRuntime {
  runCommand: (
    command: string,
    args: string[],
    options?: { cwd?: string; timeoutMs?: number },
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  /**
   * Read one repo-relative file for hover enrichment. Optional so the vendored
   * type stays backward compatible and `/resolve` callers never provide it —
   * without it hover degrades to the definition location plus references.
   *
   * Implementations must return `null` (never throw) for a missing or
   * unreadable file, and for one larger than CODE_NAV_MAX_FILE_BYTES — the
   * ceiling rg itself searches under (`--max-filesize 1M`).
   */
  readFile?: (
    path: string,
    options?: { cwd?: string },
  ) => Promise<string | null>;
}

/**
 * What a definition regex matched. Tier 0 reads it off the pattern that fired;
 * later tiers fill it from an AST or an index.
 */
export type SymbolKind =
  | "function"
  | "method"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "const"
  | "variable"
  | "struct"
  | "trait"
  | "module";

export interface CodeNavHoverLocation {
  filePath: string;
  line: number;
  column: number;
}

export interface CodeNavHoverDefinition extends CodeNavHoverLocation {
  confidence: "likely" | "possible";
  /** Tier 0: from the matched def-regex. Tier 1+: AST / SCIP. */
  symbolKind: SymbolKind | null;
  /** Tier 0: the matched line plus a short read-ahead. Tier 1+: exact. */
  signature: string | null;
  /** True in Tier 0 — the card renders a "matched line" cue. */
  signatureApproximate: boolean;
  /** Tier 0: heuristic comment scan. Tier 1+: the real doc node. */
  doc: string | null;
  preview: { startLine: number; lines: string[] } | null;
  /** Ranked definitions beyond this one, within the search caps. */
  otherCandidateCount: number;
}

export interface CodeNavHoverReference {
  filePath: string;
  line: number;
  column: number;
  snippet: string;
}

export interface CodeNavHoverResponse {
  backend: "search" | "external" | "unavailable";
  /** Tier 1 widens this to 'syntax', Tier 2 to 'index'. */
  source: "search";
  symbol: string;
  definition: CodeNavHoverDefinition | null;
  /**
   * The runner-up definition, present only when the search found EXACTLY two
   * candidates. Three or more means the top match is too weak to name a second
   * on the card, and the extras belong in the References panel.
   */
  alternateDefinition: CodeNavHoverLocation | null;
  references: CodeNavHoverReference[];
  referenceCount: number;
  capped: boolean;
  stats: { elapsedMs: number };
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Directory exclusions are split in two (#1558).
 *
 * A ripgrep glob with no slash matches a path SEGMENT at any depth, so
 * `--glob !vendor` prunes every directory named `vendor` anywhere in the tree
 * — including a first-party Java package such as
 * `src/main/java/com/example/vendor/app/`, whose symbols then resolve to
 * "No results". The same trap applies to `target` (Maven's build dir, but also
 * an ordinary package/module name) and to `build` / `dist` / `coverage`, which
 * are common nested directories in monorepos and in source trees alike.
 *
 * ALWAYS_IGNORED names can only ever be tool output, so they stay excluded at
 * any depth. ROOT_ONLY names are ambiguous and are excluded only at the search
 * root (`--glob !/vendor`, anchored like a gitignore rule); nested copies that
 * really are build output are already skipped by ripgrep's default .gitignore
 * handling.
 */
const CODE_NAV_ALWAYS_IGNORED_DIRS = [
  "node_modules",
  ".git",
  ".next",
  "__pycache__",
  ".turbo",
  ".cache",
  ".venv",
  ".pytest_cache",
];

const CODE_NAV_ROOT_ONLY_IGNORED_DIRS = [
  "vendor",
  "target",
  "build",
  "dist",
  "coverage",
];

const RG_TYPE_MAP: Record<string, string> = {
  typescript: "ts",
  javascript: "js",
  python: "py",
  go: "go",
  rust: "rust",
  java: "java",
  ruby: "ruby",
  cpp: "cpp",
  c: "c",
};

// ---------------------------------------------------------------------------
// Definition patterns
// ---------------------------------------------------------------------------

/**
 * Each pattern carries the kind it proves. Alternations that used to span
 * several kinds (`const|let|var`, `interface|type`, go's optional receiver)
 * are split one-per-kind: the union of the patterns is unchanged, so
 * definition-vs-reference classification is identical, but a match now also
 * names WHAT was defined.
 */
interface DefinitionPattern {
  pattern: string;
  kind: SymbolKind;
}

interface DefinitionPatternSet {
  languages: string[];
  patterns: DefinitionPattern[];
}

const DEFINITION_PATTERNS: DefinitionPatternSet[] = [
  {
    languages: ["typescript", "javascript"],
    patterns: [
      { pattern: String.raw`(?:export\s+)?(?:async\s+)?function\s+SYMBOL\b`, kind: "function" },
      { pattern: String.raw`(?:export\s+)?const\s+SYMBOL\s*[=:]`, kind: "const" },
      { pattern: String.raw`(?:export\s+)?(?:let|var)\s+SYMBOL\s*[=:]`, kind: "variable" },
      { pattern: String.raw`(?:export\s+)?class\s+SYMBOL\b`, kind: "class" },
      { pattern: String.raw`(?:export\s+)?interface\s+SYMBOL\b`, kind: "interface" },
      { pattern: String.raw`(?:export\s+)?type\s+SYMBOL\b`, kind: "type" },
      { pattern: String.raw`(?:export\s+)?enum\s+SYMBOL\b`, kind: "enum" },
      {
        pattern: String.raw`^\s+(?:(?:async|static|readonly|get|set|private|protected|public)\s+)+SYMBOL\s*[(<:]`,
        kind: "method",
      },
    ],
  },
  {
    languages: ["python"],
    patterns: [
      { pattern: String.raw`(?:^|\s)def\s+SYMBOL\s*\(`, kind: "function" },
      { pattern: String.raw`(?:^|\s)class\s+SYMBOL\b`, kind: "class" },
      { pattern: String.raw`^SYMBOL\s*=`, kind: "variable" },
    ],
  },
  {
    languages: ["go"],
    patterns: [
      { pattern: String.raw`func\s+\([^)]+\)\s+SYMBOL\s*\(`, kind: "method" },
      { pattern: String.raw`func\s+SYMBOL\s*\(`, kind: "function" },
      { pattern: String.raw`type\s+SYMBOL\s`, kind: "type" },
      { pattern: String.raw`var\s+SYMBOL\s`, kind: "variable" },
    ],
  },
  {
    languages: ["rust"],
    patterns: [
      { pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?fn\s+SYMBOL\b`, kind: "function" },
      { pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?struct\s+SYMBOL\b`, kind: "struct" },
      { pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?enum\s+SYMBOL\b`, kind: "enum" },
      { pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?trait\s+SYMBOL\b`, kind: "trait" },
      { pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?type\s+SYMBOL\b`, kind: "type" },
      { pattern: String.raw`(?:pub(?:\([^)]*\))?\s+)?mod\s+SYMBOL\b`, kind: "module" },
    ],
  },
];

const GENERIC_DEFINITION_PATTERNS: DefinitionPattern[] = [
  { pattern: String.raw`(?:function|def|func|fn)\s+SYMBOL\b`, kind: "function" },
  { pattern: String.raw`class\s+SYMBOL\b`, kind: "class" },
  { pattern: String.raw`struct\s+SYMBOL\b`, kind: "struct" },
  { pattern: String.raw`enum\s+SYMBOL\b`, kind: "enum" },
  { pattern: String.raw`trait\s+SYMBOL\b`, kind: "trait" },
  { pattern: String.raw`interface\s+SYMBOL\b`, kind: "interface" },
  { pattern: String.raw`type\s+SYMBOL\b`, kind: "type" },
  { pattern: String.raw`const\s+SYMBOL\s*[=:]`, kind: "const" },
  { pattern: String.raw`(?:let|var|val)\s+SYMBOL\s*[=:]`, kind: "variable" },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sameDirectory(a: string, b: string): boolean {
  const dirA = a.lastIndexOf("/");
  const dirB = b.lastIndexOf("/");
  if (dirA === -1 && dirB === -1) return true;
  return a.slice(0, dirA) === b.slice(0, dirB);
}

function isTestFile(filePath: string): boolean {
  return /(?:test|spec|__tests__|_test\.|\.test\.|\.spec\.)/i.test(filePath);
}

// ---------------------------------------------------------------------------
// rg argument construction
// ---------------------------------------------------------------------------

/** Path segments of a repo-relative file path, `/` and `\` alike. */
function pathSegments(filePath: string): Set<string> {
  return new Set(splitPath(filePath));
}

/** Ordered path segments, `/` and `\` alike, with `.` and empties dropped. */
function splitPath(filePath: string): string[] {
  return filePath.split(/[/\\]/).filter((segment) => segment && segment !== ".");
}

/**
 * Is `matchPath` allowed for a request that came from `originFilePath`?
 *
 * The origin-file exemption (#1558) lifts a directory exclusion so a symbol in
 * a changed file can always find its own siblings. Lifting the GLOB, though,
 * lifts it for the whole tree: a request from
 * `src/main/java/com/example/vendor/app/Widget.java` also started returning
 * matches from the repo-ROOT `vendor/`, which is exactly the third-party tree
 * the exclusion exists for (#1559 follow-up).
 *
 * So the exemption is narrowed to the directory INSTANCE the origin lives in:
 * a match under an excluded directory is kept only when that same directory is
 * an ancestor of the origin file. Root-only names are additionally only
 * considered at the search root, which is where `--glob !/vendor` prunes.
 */
export function isCodeNavPathAllowed(
  matchPath: string,
  originFilePath?: string,
): boolean {
  const segments = splitPath(matchPath);
  const origin = originFilePath ? splitPath(originFilePath) : [];
  // Only directory segments can be excluded; the last segment is the file.
  for (let i = 0; i < segments.length - 1; i++) {
    const name = segments[i]!;
    const excluded =
      CODE_NAV_ALWAYS_IGNORED_DIRS.includes(name) ||
      (i === 0 && CODE_NAV_ROOT_ONLY_IGNORED_DIRS.includes(name));
    if (!excluded) continue;
    if (!isAncestorOfOrigin(segments, origin, i)) return false;
  }
  return true;
}

/** Do `segments[0..i]` name the same directory the origin sits under? */
function isAncestorOfOrigin(
  segments: string[],
  origin: string[],
  i: number,
): boolean {
  if (origin.length <= i + 1) return false;
  for (let j = 0; j <= i; j++) {
    if (origin[j] !== segments[j]) return false;
  }
  return true;
}

/** rg's `--max-count`: it reports this many matching lines of a file, then stops reading it. */
const RG_MAX_COUNT = 50;

export function buildRgArgs(
  symbol: string,
  language?: string,
  /**
   * Repo-relative path the request originated from. Belt and braces for
   * #1558: a segment the origin file itself lives under is never excluded for
   * that request, so a symbol in a changed file can always find its own
   * siblings even if the directory name looks like tool output.
   */
  originFilePath?: string,
): string[] {
  const args: string[] = [
    "--json",
    "--line-number",
    "--column",
    "--max-count",
    String(RG_MAX_COUNT),
    "--max-filesize",
    "1M",
    "--no-messages",
  ];

  const originSegments = originFilePath
    ? pathSegments(originFilePath)
    : new Set<string>();
  // Which directory the origin file sits at the TOP of, if any. A root-only
  // glob prunes the search root alone, so only an origin that actually lives
  // under that root directory needs the exclusion lifted — a first-party
  // package deeper in the tree (`src/…/vendor/app/`) was never pruned by it,
  // and lifting it for that request un-excluded the real `vendor/` (#1559).
  const originRoot = originFilePath ? (splitPath(originFilePath)[0] ?? "") : "";

  for (const dir of CODE_NAV_ALWAYS_IGNORED_DIRS) {
    if (originSegments.has(dir)) continue;
    args.push("--glob", `!${dir}`);
  }

  for (const dir of CODE_NAV_ROOT_ONLY_IGNORED_DIRS) {
    if (originRoot === dir) continue;
    // Leading slash anchors the glob to the search root, so only a top-level
    // `vendor/` (etc.) is pruned — not a same-named package deeper in the tree.
    args.push("--glob", `!/${dir}`);
  }

  if (language) {
    const rgType = RG_TYPE_MAP[language];
    if (rgType) args.push("--type", rgType);
  }

  args.push("--word-regexp", "--", escapeRegex(symbol), ".");

  return args;
}

// ---------------------------------------------------------------------------
// rg JSON output parsing
// ---------------------------------------------------------------------------

/** rg sends text that is not valid UTF-8 as base64 `bytes`, with no `text`. */
interface RgText {
  text?: string;
  bytes?: string;
}

interface RgMatchData {
  path: RgText;
  lines: RgText;
  line_number: number;
  submatches: Array<{ start: number; end: number }>;
}

const PARSE_CAP = 500;

/**
 * rg prints paths relative to the search root as `./src/a.ts`, or `.\src\a.ts`
 * on Windows. Return the repo-relative form with forward slashes, which is
 * what the file endpoint accepts.
 */
export function normalizeRgPath(
  rgPath: string,
  platform: string = process.platform,
): string {
  const slashed = platform === "win32" ? rgPath.replace(/\\/g, "/") : rgPath;
  return slashed.startsWith("./") ? slashed.slice(2) : slashed;
}

/** A line's text, decoded leniently from `bytes` when rg could not send it as text. */
function rgLineText(lines: RgText | undefined): string | null {
  if (typeof lines?.text === "string") return lines.text;
  if (typeof lines?.bytes !== "string") return null;
  return Buffer.from(lines.bytes, "base64").toString("utf8");
}

export function parseRgJsonOutput(
  stdout: string,
  symbol: string,
  language?: string,
  originFilePath?: string,
  platform: string = process.platform,
): CodeNavLocation[] {
  const locations: CodeNavLocation[] = [];
  const originLocations: CodeNavLocation[] = [];
  const lines = stdout.split("\n");
  // The origin path as it appears inside rg's JSON, so lines past the cap that
  // cannot be the origin file are skipped without being parsed. On Windows rg
  // prints it with backslashes; normalizeRgPath takes either separator there.
  const originsInJson = !originFilePath
    ? []
    : [
        originFilePath,
        ...(platform === "win32" ? [originFilePath.replaceAll("/", "\\")] : []),
      ].map((path) => JSON.stringify(path).slice(1, -1));

  for (const line of lines) {
    if (locations.length >= PARSE_CAP) {
      if (!originFilePath) break;
      if (!originsInJson.some((origin) => line.includes(origin))) continue;
    }
    if (!line.trim()) continue;

    let parsed: { type: string; data: RgMatchData };
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }

    if (parsed.type !== "match") continue;

    const d = parsed.data;
    // rg sends a path or line that is not valid UTF-8 as `bytes`, with no text.
    // On Windows those past the cap were never read. Reading one would throw.
    if (
      platform === "win32" &&
      locations.length >= PARSE_CAP &&
      (d.path.text === undefined || d.lines.text === undefined)
    ) {
      continue;
    }
    // A path in `bytes` names a file the file endpoint could not open: skip it.
    if (typeof d.path.text !== "string") continue;
    const filePath = normalizeRgPath(d.path.text, platform);
    // rg's parallel output order is arbitrary. Keep origin-file matches even
    // after the repository-wide cap, so ranking can still prefer that file.
    const target = filePath === originFilePath ? originLocations : locations;
    if (target.length >= PARSE_CAP) continue;
    // A line in `bytes` is still a match: show it, invalid bytes as U+FFFD.
    const lineText = rgLineText(d.lines);
    if (lineText === null) continue;
    const snippet = lineText.trimEnd();
    const column = d.submatches?.[0]?.start ?? 0;
    const kind = classifyMatch(snippet, symbol, language);

    target.push({
      kind,
      confidence: kind === "definition" ? "likely" : "possible",
      filePath,
      line: d.line_number,
      column,
      snippet: snippet.length > 200 ? snippet.slice(0, 200) + "…" : snippet,
    });
  }

  return [...originLocations, ...locations].slice(0, PARSE_CAP);
}

// ---------------------------------------------------------------------------
// Match classification
// ---------------------------------------------------------------------------

/**
 * Same decision as {@link classifyMatch}, but it also reports WHICH pattern
 * fired. The kind is free information the classifier already computed and
 * used to throw away; the hover card renders it as a badge.
 */
export function classifyMatchDetailed(
  snippet: string,
  symbol: string,
  language?: string,
): { kind: "definition" | "reference"; symbolKind: SymbolKind | null } {
  const escaped = escapeRegex(symbol);

  if (language) {
    const langPatterns = DEFINITION_PATTERNS.find((p) =>
      p.languages.includes(language),
    );
    if (langPatterns) {
      for (const { pattern, kind } of langPatterns.patterns) {
        const re = new RegExp(pattern.replace("SYMBOL", escaped));
        if (re.test(snippet)) return { kind: "definition", symbolKind: kind };
      }
    }
  }

  for (const { pattern, kind } of GENERIC_DEFINITION_PATTERNS) {
    const re = new RegExp(pattern.replace("SYMBOL", escaped));
    if (re.test(snippet)) return { kind: "definition", symbolKind: kind };
  }

  return { kind: "reference", symbolKind: null };
}

export function classifyMatch(
  snippet: string,
  symbol: string,
  language?: string,
): "definition" | "reference" {
  return classifyMatchDetailed(snippet, symbol, language).kind;
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

/**
 * Definitions a response keeps when references alone would fill it. More than
 * one, because the client jumps straight to a definition that is the only one.
 */
const DEFINITION_ROOM = 5;

export function rankLocations(
  locations: CodeNavLocation[],
  context: {
    sourceFilePath: string;
    changedFiles: string[];
    isTestFile: boolean;
    /** Give the best-ranked definitions their places before any reference. */
    keepDefinitions?: boolean;
  },
  cap = 50,
): { definitions: CodeNavLocation[]; references: CodeNavLocation[]; capped: boolean } {
  const capped = locations.length > cap;
  const changedSet = new Set(context.changedFiles);

  function score(loc: CodeNavLocation): number {
    let s = 0;

    if (loc.filePath === context.sourceFilePath) s += 1000;
    else if (changedSet.has(loc.filePath)) s += 500;
    else if (sameDirectory(loc.filePath, context.sourceFilePath)) s += 200;

    if (isTestFile(loc.filePath) && !context.isTestFile) s -= 300;

    if (loc.kind === "definition") s += 100;
    if (loc.confidence === "likely") s += 50;

    return s;
  }

  const sorted = [...locations].sort((a, b) => score(b) - score(a));
  let truncated = sorted.slice(0, cap);

  if (context.keepDefinitions) {
    const kept = sorted
      .filter((l) => l.kind === "definition")
      .slice(0, Math.min(DEFINITION_ROOM, cap));
    truncated = [
      ...kept,
      ...sorted
        .filter((l) => l.kind === "reference")
        .slice(0, cap - kept.length),
    ];
  }

  return {
    definitions: truncated.filter((l) => l.kind === "definition"),
    references: truncated.filter((l) => l.kind === "reference"),
    capped,
  };
}

// ---------------------------------------------------------------------------
// Changed files extraction from unified diff patch
// ---------------------------------------------------------------------------

export function extractChangedFiles(patch: string | null): string[] {
  if (!patch) return [];
  const set = new Set<string>();
  for (const file of splitPatchFiles(patch).files) {
    const lines = patchHeaderLines(file);
    // Git quotes each side independently, but rename and copy metadata puts each path on its own line.
    const metadata = parseDiffMetadataPathLines(lines);
    if (metadata.oldPath && metadata.newPath) {
      set.add(metadata.oldPath);
      set.add(metadata.newPath);
      continue;
    }
    // The header parser reads a CRLF header's paths without its trailing `\r`.
    const { oldPath, newPath } = parseDiffGitHeader(lines[0] ?? "");
    if (oldPath) set.add(oldPath);
    if (newPath) set.add(newPath);
  }
  return [...set];
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function validateCodeNavRequest(
  body: unknown,
): string | null {
  if (!body || typeof body !== "object") return "Invalid request body";
  const b = body as Record<string, unknown>;

  if (typeof b.symbol !== "string" || !b.symbol.trim()) {
    return "Missing or empty symbol";
  }
  if (typeof b.filePath !== "string" || !b.filePath.trim()) {
    return "Missing filePath";
  }
  if (!isSafeFilePath(b.filePath)) {
    return "Invalid filePath";
  }
  if (b.side !== "old" && b.side !== "new") {
    return "side must be 'old' or 'new'";
  }

  return null;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

let rgAvailable: boolean | null = null;

/**
 * An external resolver (a language-server bridge, a SCIP index) answers before
 * the search when this names its URL. It gets the request plus `cwd` and
 * `changedFiles` as a JSON POST and answers with a `CodeNavResponse`.
 */
export const CODE_NAV_URL_ENV = "PLANNOTATOR_CODE_NAV_URL";

/** Asked first, so kept short: the search still has the rest of the budget. */
const EXTERNAL_TIMEOUT_MS = 1500;
const EXTERNAL_RESULT_CAP = 50;

/**
 * Stricter than isSafeFilePath, which guards paths the browser sent: these come
 * from an external service, and the hover reads the file and the viewer opens
 * it as given. Builds on isSafeFilePath, so whatever passes here the hover can
 * read.
 */
function isRepoRelativePath(path: string): boolean {
  if (!path || !isSafeFilePath(path) || path.includes("\\") || path.includes("\0")) return false;
  if (/^[A-Za-z]:/.test(path)) return false;
  return !path.split("/").some((segment) => segment === "" || segment === ".");
}

function isExternalLocation(value: unknown): value is CodeNavLocation {
  if (!value || typeof value !== "object") return false;
  const loc = value as Record<string, unknown>;
  return (
    (loc.kind === "definition" || loc.kind === "reference") &&
    (loc.confidence === "likely" || loc.confidence === "possible") &&
    typeof loc.filePath === "string" &&
    isRepoRelativePath(loc.filePath) &&
    Number.isInteger(loc.line) && (loc.line as number) >= 1 &&
    Number.isInteger(loc.column) && (loc.column as number) >= 1 &&
    typeof loc.snippet === "string"
  );
}

const externalWarnings = new Set<string>();

/** Falling back is silent to the reader, so a misconfigured URL says why once per reason. */
function warnExternalOnce(reason: string): null {
  if (!externalWarnings.has(reason)) {
    externalWarnings.add(reason);
    console.warn(`[code-nav] ${CODE_NAV_URL_ENV}: ${reason}; using the built-in search.`);
  }
  return null;
}

/**
 * The external resolver's answer, or null for anything but a usable one:
 * unset, unreachable, slow, a non-OK status, malformed, `backend:
 * "unavailable"`, or nothing found. Null means the caller searches as if no
 * resolver were configured.
 */
async function resolveExternal(
  request: CodeNavRequest,
  cwd: string,
  changedFiles: string[],
  timeoutMs: number,
): Promise<Pick<CodeNavResponse, "definitions" | "references" | "complete"> & { capped: boolean } | null> {
  const url = process.env[CODE_NAV_URL_ENV]?.trim();
  if (!url || timeoutMs <= 0) return null;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Only the known fields: the request object is the browser's body.
      body: JSON.stringify({
        symbol: request.symbol,
        filePath: request.filePath,
        line: request.line,
        charStart: request.charStart,
        side: request.side,
        language: request.language,
        cwd,
        changedFiles,
      }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    if (!res.ok) return warnExternalOnce(`status ${res.status}`);
    const body = (await res.json()) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return warnExternalOnce("answer is not an object");
    if (body.backend === "unavailable") return null;
    if (!Array.isArray(body.definitions) || !Array.isArray(body.references)) {
      return warnExternalOnce("definitions or references is not a list");
    }
    if (!body.definitions.every(isExternalLocation) || !body.references.every(isExternalLocation)) {
      return warnExternalOnce("a location is malformed or not repo-relative");
    }
    // The same exclusions as the search (node_modules, dist, ...), so both backends show the same files.
    const allowed = (loc: CodeNavLocation) => isCodeNavPathAllowed(loc.filePath, request.filePath);
    const definitions = body.definitions.filter(allowed);
    const references = body.references.filter(allowed);
    // A resolver that knows nothing (another language, an index without the file) must not hide the search.
    if (definitions.length === 0 && references.length === 0) return null;
    const defs = definitions.slice(0, EXTERNAL_RESULT_CAP);
    const refs = references.slice(0, EXTERNAL_RESULT_CAP - defs.length);
    return {
      definitions: defs,
      references: refs,
      complete: body.complete !== false,
      capped: defs.length + refs.length < definitions.length + references.length,
    };
  } catch (err) {
    const reason = err instanceof Error && err.name === "TimeoutError"
      ? `no answer within ${timeoutMs} ms`
      : `request failed (${err instanceof Error ? err.message : String(err)})`;
    return warnExternalOnce(reason);
  }
}

/**
 * Search `files` again past RG_MAX_COUNT, for the definitions rg had not
 * reached. Null when they cannot be told for sure: a file that reaches the
 * limit here fills the parse cap by itself.
 */
async function findDefinitionsIn(
  files: string[],
  runtime: CodeNavRuntime,
  request: CodeNavRequest,
  cwd: string,
  timeoutMs: number,
): Promise<CodeNavLocation[] | null> {
  if (timeoutMs <= 0) return null;
  try {
    const result = await runtime.runCommand(
      "rg",
      [
        "--json",
        "--line-number",
        "--column",
        "--max-count",
        String(PARSE_CAP),
        "--no-messages",
        "--word-regexp",
        "--",
        escapeRegex(request.symbol),
        ...files.map((file) => `./${file}`),
      ],
      { cwd, timeoutMs },
    );
    if (result.exitCode !== 0) return null;
    const all = parseRgJsonOutput(result.stdout, request.symbol, request.language);
    return all.length < PARSE_CAP
      ? all.filter((l) => l.kind === "definition")
      : null;
  } catch {
    return null;
  }
}

/** A comment, by how the line starts. `#[` opens a Rust attribute. */
const COMMENT_LINE = /^\s*(?:\/\/|\/?\*|#(?!\[))/;

/** A file named as a test, `a.test.ts` or `a.spec.ts`. Nothing imports from one. */
const TEST_FILE_NAME = /\.(?:test|spec)\.[^/]*$/i;

/** An indented `const`, `let` or `var` with no `export`: a local of some function. */
function isLocal(loc: CodeNavLocation, request: CodeNavRequest): boolean {
  if (!/^\s+(?!\s|export\b)/.test(loc.snippet)) return false;
  const { symbolKind } = classifyMatchDetailed(
    loc.snippet,
    request.symbol,
    request.language,
  );
  return symbolKind === "const" || symbolKind === "variable";
}

/**
 * Can a use in the request's file mean this definition? Not a comment that
 * reads like one, nor one in another test file, nor one in a test when the
 * file is no test, nor a local of a function in another file, nor a local
 * further down the same file (a local comes before its uses).
 */
function canBeMeant(loc: CodeNavLocation, request: CodeNavRequest): boolean {
  if (COMMENT_LINE.test(loc.snippet)) return false;
  if (loc.filePath === request.filePath) {
    return loc.line < request.line || !isLocal(loc, request);
  }
  if (TEST_FILE_NAME.test(loc.filePath)) return false;
  if (isTestFile(loc.filePath) && !isTestFile(request.filePath)) return false;
  return !isLocal(loc, request);
}

/**
 * `found` plus the definitions rg stopped short of, when the origin's own
 * references would take every place in the response and it shows no definition
 * of its own. Null when that is not the case, when the definitions are not all
 * known, or when none of them can be the one.
 */
async function withHiddenDefinitions(
  found: CodeNavLocation[],
  runtime: CodeNavRuntime,
  request: CodeNavRequest,
  cwd: string,
  timeoutMs: number,
): Promise<CodeNavLocation[] | null> {
  const perFile = new Map<string, CodeNavLocation[]>();
  for (const loc of found) {
    const rows = perFile.get(loc.filePath);
    if (rows) rows.push(loc);
    else perFile.set(loc.filePath, [loc]);
  }
  // Files rg stopped reading before it saw a definition in them.
  const cutOff = [...perFile]
    .filter(
      ([, rows]) =>
        rows.length >= RG_MAX_COUNT && rows.every((l) => l.kind === "reference"),
    )
    .map(([filePath]) => filePath);
  if (!cutOff.includes(request.filePath)) return null;

  const hidden = await findDefinitionsIn(cutOff, runtime, request, cwd, timeoutMs);
  if (!hidden) return null;
  const all = [...hidden, ...found];
  return all.some((l) => l.kind === "definition" && canBeMeant(l, request))
    ? all
    : null;
}

export async function resolveCodeNav(
  runtime: CodeNavRuntime,
  request: CodeNavRequest,
  cwd: string,
  changedFiles: string[],
  /**
   * Additive: hover passes a shorter timeout than Cmd+click's 5s, because a
   * 5s hover answer is useless. `/resolve` keeps the original default.
   */
  options?: { timeoutMs?: number },
): Promise<CodeNavResponse> {
  const start = Date.now();
  const timeoutMs = options?.timeoutMs ?? 5000;

  const external = await resolveExternal(
    request,
    cwd,
    changedFiles,
    Math.min(EXTERNAL_TIMEOUT_MS, timeoutMs),
  );
  if (external) {
    return {
      backend: "external",
      complete: external.complete,
      definitions: external.definitions,
      references: external.references,
      searchScope: "head",
      stats: { elapsedMs: Date.now() - start, capped: external.capped },
    };
  }

  if (rgAvailable === null) {
    const check = await runtime.runCommand("rg", ["--version"], {
      cwd,
      timeoutMs: 2000,
    });
    rgAvailable = check.exitCode === 0;
  }

  if (!rgAvailable) {
    return {
      backend: "unavailable",
      complete: true,
      definitions: [],
      references: [],
      searchScope: "head",
      stats: { elapsedMs: Date.now() - start, capped: false },
    };
  }

  const args = buildRgArgs(request.symbol, request.language, request.filePath);

  const searchStart = Date.now();
  const result = await runtime.runCommand("rg", args, { cwd, timeoutMs });

  // Exit code 1 = no matches (normal), exit code 2 = error
  if (result.exitCode === 2) {
    return {
      backend: "search",
      complete: true,
      definitions: [],
      references: [],
      searchScope: "head",
      stats: { elapsedMs: Date.now() - start, capped: false },
    };
  }

  const parsed = parseRgJsonOutput(
    result.stdout,
    request.symbol,
    request.language,
    request.filePath,
  );
  const found = parsed.filter((loc) =>
    isCodeNavPathAllowed(loc.filePath, request.filePath),
  );

  // Only a search that saw every match can tell which definitions there are.
  const complete = result.exitCode === 0 && parsed.length < PARSE_CAP;
  const withHidden = complete
    ? await withHiddenDefinitions(
        found,
        runtime,
        request,
        cwd,
        timeoutMs - (Date.now() - searchStart),
      )
    : null;

  const ranked = rankLocations(withHidden ?? found, {
    sourceFilePath: request.filePath,
    changedFiles,
    isTestFile: isTestFile(request.filePath),
    keepDefinitions: withHidden !== null,
  });

  return {
    backend: "search",
    complete: true,
    definitions: ranked.definitions,
    references: ranked.references,
    searchScope: "head",
    stats: { elapsedMs: Date.now() - start, capped: ranked.capped },
  };
}

export function resetRgCache(): void {
  rgAvailable = null;
}

// ---------------------------------------------------------------------------
// Hover enrichment (Tier 0)
// ---------------------------------------------------------------------------

/** Mirrors rg's own `--max-filesize 1M`: never read what rg would not search. */
export const CODE_NAV_MAX_FILE_BYTES = 1024 * 1024;

/** A hover answer that arrives after this is worse than no answer at all. */
const HOVER_RG_TIMEOUT_MS = 3000;
const HOVER_REFERENCE_LIMIT = 5;
const SIGNATURE_MAX_CHARS = 300;
const SIGNATURE_READ_AHEAD_LINES = 2;
const DOC_MAX_LINES = 10;
const DOC_MAX_CHARS = 600;

function parenBalance(text: string): number {
  let depth = 0;
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  return depth;
}

/**
 * The matched definition line, extended by a short balanced-paren read-ahead
 * when the signature obviously continues. Always approximate in Tier 0: it is
 * a line of source, not a parsed declaration.
 */
export function buildSignature(
  lines: string[],
  defLineIdx: number,
): { text: string; approximate: true } | null {
  const first = lines[defLineIdx];
  if (first === undefined) return null;

  let text = first.trim();
  if (!text) return null;

  for (
    let ahead = 1;
    ahead <= SIGNATURE_READ_AHEAD_LINES && parenBalance(text) > 0;
    ahead++
  ) {
    const next = lines[defLineIdx + ahead];
    if (next === undefined) break;
    text = `${text} ${next.trim()}`.trim();
  }

  if (text.length > SIGNATURE_MAX_CHARS) {
    text = text.slice(0, SIGNATURE_MAX_CHARS).trimEnd() + "…";
  }
  return { text, approximate: true };
}

/** Contiguous run of line comments directly above the def, skipping `skip` lines. */
function scanLineCommentRun(
  lines: string[],
  defLineIdx: number,
  prefixes: string[],
  skip: (trimmed: string) => boolean,
): string[] {
  let i = defLineIdx - 1;
  while (i >= 0 && skip(lines[i].trim())) i--;

  const collected: string[] = [];
  while (i >= 0 && collected.length < DOC_MAX_LINES + 1) {
    const trimmed = lines[i].trim();
    const prefix = prefixes.find((p) => trimmed.startsWith(p));
    // A blank line (or anything that is not a comment) breaks the association.
    if (!prefix) break;
    collected.unshift(trimmed.slice(prefix.length).trim());
    i--;
  }
  return collected;
}

function scanJsDocComment(lines: string[], defLineIdx: number): string[] {
  const above = lines[defLineIdx - 1];
  if (above === undefined) return [];

  if (above.trim().endsWith("*/")) {
    const block: string[] = [];
    let j = defLineIdx - 1;
    while (j >= 0 && block.length <= DOC_MAX_LINES + 2) {
      block.unshift(lines[j]);
      if (lines[j].trim().startsWith("/*")) break;
      j--;
    }
    // Only a real doc block (`/** … */`) counts; a plain `/* … */` is as
    // likely to be commented-out code as documentation.
    if (j < 0 || !block[0]?.trim().startsWith("/**")) return [];
    return block.map((line) =>
      line
        .trim()
        .replace(/^\/\*\*+/, "")
        .replace(/\*\/$/, "")
        .replace(/^\*+/, "")
        .trim(),
    );
  }

  return scanLineCommentRun(lines, defLineIdx, ["//"], () => false);
}

function scanPythonDocstring(lines: string[], defLineIdx: number): string[] {
  const defLine = lines[defLineIdx] ?? "";
  if (/^\s*(?:async\s+)?(?:def|class)\b/.test(defLine)) {
    let i = defLineIdx + 1;
    while (i < lines.length && lines[i].trim() === "") i++;
    const opening = lines[i]?.trim() ?? "";
    const quote = opening.startsWith('"""')
      ? '"""'
      : opening.startsWith("'''")
        ? "'''"
        : null;
    if (quote) {
      const head = opening.slice(quote.length);
      if (head.endsWith(quote)) {
        return [head.slice(0, -quote.length)];
      }
      const collected = [head];
      for (
        let j = i + 1;
        j < lines.length && collected.length <= DOC_MAX_LINES;
        j++
      ) {
        const closeAt = lines[j].indexOf(quote);
        if (closeAt >= 0) {
          collected.push(lines[j].slice(0, closeAt));
          break;
        }
        collected.push(lines[j]);
      }
      return collected;
    }
  }
  // No docstring: fall back to a `#` run above, looking through decorators.
  return scanLineCommentRun(lines, defLineIdx, ["#"], (t) => t.startsWith("@"));
}

/**
 * Lines a linter, formatter or type checker addresses to a tool, never to a
 * reader. A comment run that opens with these is machine bookkeeping that
 * happens to sit above a definition, and rendering it as documentation is
 * exactly the "garbage over nothing" failure the scan exists to avoid.
 */
const TOOLING_DIRECTIVE_PREFIXES = [
  "eslint-disable",
  "@ts-expect-error",
  "@ts-ignore",
  "@ts-nocheck",
  "prettier-ignore",
  "biome-ignore",
  "istanbul ignore",
  "noqa",
  "type: ignore",
];

function isToolingDirective(line: string): boolean {
  if (TOOLING_DIRECTIVE_PREFIXES.some((p) => line.startsWith(p))) return true;
  // Triple-slash directives survive `//` stripping as `/ <reference … />`.
  return /^\/*\s*<reference\b/.test(line);
}

/**
 * Drop directives from BOTH ENDS of the run, never from the middle.
 *
 * Both ends, because the commonest real position for a directive is the line
 * immediately above the definition — which is the TRAILING end of the run as
 * collected — and a leading-only strip would leak it onto the end of the
 * paragraph. Never the middle, because a directive surrounded by prose sits
 * inside documentation whose shape we would have to interpret to cut safely.
 */
function stripEdgeDirectives(lines: string[]): string[] {
  const isDroppable = (line: string): boolean => {
    const trimmed = line.trim();
    return trimmed === "" || isToolingDirective(trimmed);
  };

  let start = 0;
  while (start < lines.length && isDroppable(lines[start])) start++;

  let end = lines.length;
  while (end > start && isDroppable(lines[end - 1])) end--;

  return lines.slice(start, end);
}

function finishDoc(collectedLines: string[]): string | null {
  const collected = stripEdgeDirectives(collectedLines);
  const kept = collected.map((l) => l.trim()).filter((l) => l.length > 0);
  if (kept.length === 0) return null;
  // Rule bars, boxes and other decoration carry no letters. Returning nothing
  // always beats returning garbage.
  if (!kept.some((l) => /[A-Za-z]/.test(l))) return null;

  let truncated = kept.length > DOC_MAX_LINES;
  let text = kept.slice(0, DOC_MAX_LINES).join("\n");
  if (text.length > DOC_MAX_CHARS) {
    text = text.slice(0, DOC_MAX_CHARS).trimEnd();
    truncated = true;
  }
  return truncated ? `${text}…` : text;
}

/**
 * Heuristic doc-comment scan around a definition line. Per-language and
 * deliberately narrow: an unknown language returns null rather than guessing,
 * and so does anything that scans to decoration or to tooling directives.
 *
 * Only the five languages `DEFINITION_PATTERNS` covers are scanned at all.
 * That is accepted, not an oversight: a generic "comment characters above the
 * line" rule reads shell here-docs, SQL banners and C preprocessor lines as
 * prose, and a wrong doc paragraph on the card is worse than none. Widening
 * this set means adding a language's real comment rules, not loosening these.
 */
export function scanDocComment(
  lines: string[],
  defLineIdx: number,
  language?: string,
): string | null {
  if (defLineIdx < 0 || defLineIdx >= lines.length) return null;

  switch (language) {
    case "typescript":
    case "javascript":
      return finishDoc(scanJsDocComment(lines, defLineIdx));
    case "python":
      return finishDoc(scanPythonDocstring(lines, defLineIdx));
    case "go":
      // godoc convention: the comment run directly above the declaration.
      return finishDoc(scanLineCommentRun(lines, defLineIdx, ["//"], () => false));
    case "rust":
      return finishDoc(
        scanLineCommentRun(lines, defLineIdx, ["///", "//!"], (t) =>
          t.startsWith("#["),
        ),
      );
    default:
      return null;
  }
}

async function readDefinitionFile(
  runtime: CodeNavRuntime,
  filePath: string,
  cwd: string,
): Promise<string[] | null> {
  if (!runtime.readFile || !isSafeFilePath(filePath)) return null;
  let content: string | null = null;
  try {
    content = await runtime.readFile(filePath, { cwd });
  } catch {
    return null;
  }
  if (content === null || content.length > CODE_NAV_MAX_FILE_BYTES) return null;
  return content.split("\n");
}

/**
 * The hover answer: the search pipeline `/resolve` already runs, plus the
 * three cheap enrichments the card needs. Every enrichment degrades to null on
 * its own — a definition location with no readable file still makes a card.
 */
export async function resolveCodeNavHover(
  runtime: CodeNavRuntime,
  request: CodeNavRequest,
  cwd: string,
  changedFiles: string[],
): Promise<CodeNavHoverResponse> {
  const resolved = await resolveCodeNav(runtime, request, cwd, changedFiles, {
    timeoutMs: HOVER_RG_TIMEOUT_MS,
  });

  const base = {
    source: "search" as const,
    symbol: request.symbol,
    stats: { elapsedMs: resolved.stats.elapsedMs },
  };

  if (resolved.backend === "unavailable") {
    return {
      ...base,
      backend: "unavailable",
      definition: null,
      alternateDefinition: null,
      references: [],
      referenceCount: 0,
      capped: false,
    };
  }

  const references: CodeNavHoverReference[] = resolved.references
    .slice(0, HOVER_REFERENCE_LIMIT)
    .map(({ filePath, line, column, snippet }) => ({
      filePath,
      line,
      column,
      snippet,
    }));

  const [top, runnerUp] = resolved.definitions;
  let definition: CodeNavHoverDefinition | null = null;

  if (top) {
    const fileLines = await readDefinitionFile(runtime, top.filePath, cwd);
    const defLineIdx = top.line - 1;
    const signature = fileLines ? buildSignature(fileLines, defLineIdx) : null;

    definition = {
      filePath: top.filePath,
      line: top.line,
      column: top.column,
      confidence: top.confidence,
      symbolKind: classifyMatchDetailed(
        top.snippet,
        request.symbol,
        request.language,
      ).symbolKind,
      signature: signature?.text ?? null,
      signatureApproximate: signature !== null,
      doc: fileLines
        ? scanDocComment(fileLines, defLineIdx, request.language)
        : null,
      // Declared for a later tier, populated when a consumer exists: the card
      // renders the signature, so shipping source lines nothing reads is cost.
      preview: null,
      otherCandidateCount: Math.max(0, resolved.definitions.length - 1),
    };
  }

  return {
    ...base,
    backend: resolved.backend,
    definition,
    // Exactly two candidates: name the runner-up. Three or more and the top
    // match is too weak to name a second, so the extras stay in the panel.
    alternateDefinition:
      resolved.definitions.length === 2 && runnerUp
        ? {
            filePath: runnerUp.filePath,
            line: runnerUp.line,
            column: runnerUp.column,
          }
        : null,
    references,
    referenceCount: resolved.references.length,
    capped: resolved.stats.capped,
  };
}
