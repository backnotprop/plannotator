/**
 * The source scan behind tests/no-browser-sentinel.test.ts: finds a test or
 * script that gives PLANNOTATOR_BROWSER (or the CLI's `--browser`) a no-op
 * sentinel value. Pure functions over one file's text, so the test runs them
 * over the repo AND over fixtures in memory.
 *
 * Why it matters: a binary from before packages/shared/browser-intent.ts
 * treated `none`, `true`, `false`, `:`, `0` and `1` (any case, surrounding
 * spaces ignored) as "no browser configured" (#756) and fell through to the
 * system default, which opens a real tab on the developer's screen. Current
 * builds open nothing for them, but tests can reach older binaries. Use
 * NO_BROWSER from tests/helpers/no-browser.ts instead.
 *
 * Comments are blanked first (a comment that explains the bug is not the bug).
 * A line that tests the sentinel handling itself, in process, without opening
 * anything, may carry `no-browser-guard: sentinel under test` in a comment on
 * that line or the line above.
 */
import { stripComments } from "./real-inbox-scan";

/** The marker for a line that deliberately sets a sentinel to test its handling. */
export const SENTINEL_UNDER_TEST_MARK = "no-browser-guard: sentinel under test";

/**
 * The values a binary from before browser-intent read as unset (#756).
 * Intentionally only #756's six, not `off` / `no`, which current builds also
 * read as "open nothing": an older binary treats `off` or `no` as a browser
 * name, whose launch fails rather than opening the default browser, so those
 * cannot open a real tab and are not scanned for.
 */
const SENTINEL = String.raw`\s*(?:none|true|false|0|1|:)\s*`;

/** A sentinel value, quoted (a TS, JSON, YAML or shell string) or bare (shell, YAML). */
const VALUE = String.raw`(?:"${SENTINEL}"|'${SENTINEL}'|\`${SENTINEL}\`|(?:none|true|false|0|1|:)(?=[\s;,)}\]&|]|$))`;

const PATTERNS: RegExp[] = [
  // `PLANNOTATOR_BROWSER: "none"`, `"PLANNOTATOR_BROWSER": "none"`,
  // `process.env.PLANNOTATOR_BROWSER = "none"`, `process.env["PLANNOTATOR_BROWSER"] = 'none'`,
  // `PLANNOTATOR_BROWSER=none cmd`, `export PLANNOTATOR_BROWSER=true`,
  // `$env:PLANNOTATOR_BROWSER = "none"`, YAML `PLANNOTATOR_BROWSER: none`.
  new RegExp(String.raw`PLANNOTATOR_BROWSER["'\]]*\s*(?:=|:)\s*${VALUE}`, "gim"),
  // The CLI flag sets PLANNOTATOR_BROWSER (apps/hook/server/index.ts):
  // `--browser none`, `--browser=none`, `"--browser", "none"`.
  new RegExp(String.raw`--browser(?:=|\s+)${VALUE}`, "gim"),
  new RegExp(String.raw`["'\`]--browser["'\`]\s*,\s*${VALUE}`, "gim"),
];

/** `text` with `#` comments blanked (shell, YAML, PowerShell); strings are not tracked. */
export function stripHashComments(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, (match, lead: string) => lead + " ".repeat(match.length - lead.length)))
    .join("\n");
}

/** True for a source whose comments are `//` and `/* *\/`; everything else is read as `#`-commented. */
function isJsLike(file: string): boolean {
  return /\.(?:ts|tsx|mts|js|mjs|cjs)$/.test(file);
}

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

/** Each `<line>: <match>` where `source` sets PLANNOTATOR_BROWSER (or `--browser`) to a no-op sentinel. */
export function sentinelBrowserFindings(source: string, file = "x.ts"): string[] {
  const raw = source.split("\n");
  const text = file.endsWith(".json") ? source : isJsLike(file) ? stripComments(source) : stripHashComments(source);
  const found = new Map<number, string>();
  for (const pattern of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const line = lineOf(text, match.index ?? 0);
      if ([raw[line - 1], raw[line - 2]].some((l) => l?.includes(SENTINEL_UNDER_TEST_MARK))) continue;
      if (!found.has(line)) found.set(line, `${line}: ${match[0].trim()}`);
    }
  }
  return [...found.entries()].sort(([a], [b]) => a - b).map(([, finding]) => finding);
}

/**
 * Each `<line>: <match>` where a TS/JS `source` clears PLANNOTATOR_BROWSER for
 * a child: `PLANNOTATOR_BROWSER: undefined` (or `""`, `null`) in an object,
 * an assignment of `undefined` or `""`, or `delete env.PLANNOTATOR_BROWSER`.
 * A child env without it opens the system default browser: the bun test
 * preload gives every test NO_BROWSER, and clearing it takes that away.
 * `delete process.env.PLANNOTATOR_BROWSER` is not matched: it is how a test
 * restores the value it found, or clears it in process for a test of the
 * launch itself.
 */
export function clearedBrowserFindings(source: string): string[] {
  if (!source.includes("PLANNOTATOR_BROWSER")) return [];
  const text = stripComments(source);
  const cleared = String.raw`(?:undefined|null|""|''|\`\`)`;
  const patterns = [
    new RegExp(String.raw`["']?PLANNOTATOR_BROWSER["']?\s*:\s*${cleared}(?=\s*[,}\n])`, "g"),
    new RegExp(String.raw`(?:\.PLANNOTATOR_BROWSER|\[\s*["'\`]PLANNOTATOR_BROWSER["'\`]\s*\])\s*=\s*${cleared}(?![\w=])`, "g"),
    /\bdelete\s+(?!process\.env\b)[\w$.]+(?:\.PLANNOTATOR_BROWSER|\[\s*["'`]PLANNOTATOR_BROWSER["'`]\s*\])/g,
  ];
  const found = new Map<number, string>();
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const line = lineOf(text, match.index ?? 0);
      if (!found.has(line)) found.set(line, `${line}: ${match[0].trim()}`);
    }
  }
  return [...found.entries()].sort(([a], [b]) => a - b).map(([, finding]) => finding);
}

/**
 * True when, in the 15 lines up to `line`, a TS/JS `source` writes stand-ins
 * for both system openers (`open`, `xdg-open`) and puts their folder first on
 * a PATH: the only honest reason to clear PLANNOTATOR_BROWSER for a child,
 * whose test then proves no opener runs.
 */
export function standInOpenersFirstOnPathBefore(source: string, line: number): boolean {
  const text = stripComments(source).split("\n").slice(Math.max(0, line - 15), line).join("\n");
  return /["'`]open["'`]/.test(text) && /["'`]xdg-open["'`]/.test(text) && /\bPATH\s*[=:]\s*`\$\{\w+\}[:;]/.test(text);
}

/**
 * True when a TS/JS `source` starts a child process (spawn, exec, fork, Bun's
 * `$` shell). A bare `exec(` counts, and `.exec(` only on child_process: a
 * RegExp's `.exec(` starts nothing.
 */
export function startsChild(source: string): boolean {
  return [
    /(?<![\w$])(?:spawn|spawnSync|execSync|execFile|execFileSync|fork)\s*\(/,
    /(?<![\w$.])exec\s*\(/,
    /\b(?:child_process|childProcess|cp)\.exec\s*\(/,
    /\bBun\.\$|\$`/,
  ].some((pattern) => pattern.test(stripComments(source)));
}

/** Each `[open, close]` pair of `{ }` in comment-stripped `text`, strings skipped. */
function braceRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const open: number[] = [];
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "{") open.push(i);
    else if (c === "}" && open.length > 0) ranges.push([open.pop()!, i]);
  }
  return ranges;
}

/**
 * Each `<line>: NO_BROWSER` where a TS/JS `source` writes the shorthand
 * property `NO_BROWSER`, or a `NO_BROWSER` key (`NO_BROWSER: "1"`,
 * `"NO_BROWSER": path`), in an object that does not set PLANNOTATOR_BROWSER.
 * In an env that makes a variable named NO_BROWSER, which nothing reads; the
 * child's browser is PLANNOTATOR_BROWSER. Imports, exports and destructuring
 * (`{ NO_BROWSER } from` / `= …`) are not objects and are skipped.
 */
export function shorthandNoBrowserFindings(source: string): string[] {
  if (!/[{,]\s*["']?NO_BROWSER["']?\s*[,}:]/.test(source)) return [];
  const text = stripComments(source);
  const ranges = braceRanges(text);
  const found: string[] = [];
  for (const match of text.matchAll(/(?<=[{,]\s*)(?:NO_BROWSER(?=\s*[,}:])|(["'])NO_BROWSER\1(?=\s*:))/g)) {
    const at = match.index ?? 0;
    const inner = ranges.filter(([open, close]) => open < at && at < close).sort(([a], [b]) => b - a)[0];
    if (!inner) continue;
    const [open, close] = inner;
    if (/\b(?:import|export|const|let|var)\s*$/.test(text.slice(Math.max(0, open - 20), open))) continue;
    if (/^\s*(?:from\b|=(?!=))/.test(text.slice(close + 1, close + 20))) continue;
    // Its own keys only: a nested object's PLANNOTATOR_BROWSER is not this env's.
    const nested = ranges.filter(([o, c]) => open < o && c < close);
    const own = [...text.slice(open, close)].map((c, i) => (nested.some(([o, e]) => o <= open + i && open + i <= e) ? " " : c)).join("");
    if (/["']?PLANNOTATOR_BROWSER["']?\s*:/.test(own)) continue;
    found.push(`${lineOf(text, at)}: NO_BROWSER`);
  }
  return found;
}
