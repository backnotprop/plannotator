/**
 * The Inbox window's shape (packages/inbox), held by two rules (docs/agent-guides/inbox-window.md, "Where code goes").
 *
 * 1. Size. Every file under the new folders (`data/`, `screens/`, `parts/`, and `app/` and `thread/`, the hooks and
 *    helpers moved out of App.tsx and components/Thread.tsx) stays at or under NEW_FILE_CAP lines.
 *    The files that were already big (over BIG_FILE_LINES when this guard came) are listed in
 *    inbox-size-ceilings.json and never grow: each is measured against its own size at the base commit (sizeBase),
 *    read with git, so a file that shrinks needs no edit anywhere, and two changes that each keep a file from growing
 *    cannot grow it together (a clean merge adds both line deltas). No other file may pass BIG_FILE_LINES.
 * 2. Imports. Screens and parts draw; they never fetch: no `fetch(` and no `inboxApi` (the API client) there, and no
 *    import of a big file but its types (so they cannot lean on its private copies of data). `app/` and `thread/` never
 *    fetch either: no `fetch(` and no `inboxApi`. `data/` holds no React components: nothing it imports is a `.tsx`
 *    file, a component folder, or the big files.
 *
 * A source scan, since the repo has no linter to say it (no Oxlint or ESLint config).
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const inbox = join(root, "packages/inbox");
const NEW_FOLDERS = ["data", "screens", "parts", "app", "thread"] as const;
export const NEW_FILE_CAP = 300;
const BIG_FILE_LINES = 1500;
const bigFiles = JSON.parse(readFileSync(join(import.meta.dir, "inbox-size-ceilings.json"), "utf8")) as string[];
const onCI = process.env.GITHUB_ACTIONS === "true";

const count = (text: string) => text.split("\n").length - 1;
const lines = (file: string) => count(readFileSync(file, "utf8"));
const rel = (file: string) => relative(root, file).split("\\").join("/");

function git(repo: string, args: string[]): string | null {
  const out = Bun.spawnSync(["git", ...args], { cwd: repo, stdout: "pipe", stderr: "pipe" });
  return out.exitCode === 0 ? out.stdout.toString() : null;
}

/**
 * The commit a change is measured against. On CI, the checkout's first parent: a PR's checkout is GitHub's merge of
 * it into main, so that is main's head when the check runs; on a push to main it is the commit before. Here, the
 * merge base with origin/main. Null when git cannot say (no history).
 */
export function sizeBase(repo: string, ci: boolean): string | null {
  return git(repo, ci ? ["rev-parse", "--verify", "--quiet", "HEAD^1"] : ["merge-base", "HEAD", "origin/main"])?.trim() || null;
}

/** Each big file that grew since `base`, in words; `now`/`before` are line counts, null when the file is not there. */
export function growthFindings(rows: { path: string; now: number | null; before: number | null }[], base: string): string[] {
  const found: string[] = [];
  for (const { path, now, before } of rows) {
    if (now === null) found.push(`${path}: gone; take it out of tests/inbox-size-ceilings.json`);
    else if (before !== null && now > before) {
      found.push(`${path}: ${now} lines, ${now - before} more than its ${before} at ${base}: a big file never grows, move code out into data/, screens/ or parts/`);
    }
  }
  return found;
}

function sources(dir: string, found: string[] = []): string[] {
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, found);
    else if (/\.(ts|tsx)$/.test(entry.name)) found.push(path);
  }
  return found;
}

/** The modules a source imports (static, dynamic and re-exports), as written; `typeOnly`: an `import type`. */
export function importsOf(text: string): { spec: string; typeOnly: boolean }[] {
  const out: { spec: string; typeOnly: boolean }[] = [];
  for (const m of text.matchAll(/(?:^|\n)\s*(import|export)(\s+type)?\s[^;]*?\sfrom\s+['"]([^'"]+)['"]/g)) out.push({ spec: m[3]!, typeOnly: !!m[2] });
  for (const m of text.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g)) out.push({ spec: m[1]!, typeOnly: false });
  for (const m of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push({ spec: m[1]!, typeOnly: false });
  return out;
}

/** A relative import resolved to a repo path (with its extension when one exists), or the bare name. */
function resolveImport(from: string, spec: string): string {
  if (!spec.startsWith(".")) return spec;
  const base = resolve(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return rel(candidate);
  }
  return rel(base);
}

/** Comments out, so a rule's own explanation in a comment never counts as a use. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:'"`])\/\/.*$/gm, "$1");

/** What a file in a new folder may not do, each a reason in words; empty: it keeps the rules. */
export function importFindings(file: string, text: string, big: ReadonlySet<string>): string[] {
  const at = rel(file);
  const found: string[] = [];
  const body = code(text);
  const targets = importsOf(body).map(({ spec, typeOnly }) => ({ spec, typeOnly, path: resolveImport(file, spec) }));
  const drawing = /^packages\/inbox\/(screens|parts)\//.test(at);
  if (drawing || /^packages\/inbox\/(app|thread)\//.test(at)) {
    if (/(^|[^.\w])fetch\s*\(/.test(body)) found.push("calls fetch: screens, parts, app/ and thread/ read data through packages/inbox/data");
    if (/\binboxApi\b/.test(body)) found.push("uses inboxApi: screens, parts, app/ and thread/ read and write through packages/inbox/data");
  }
  for (const { spec, typeOnly, path } of targets) {
    // A type names a shape, never a copy of data: types may still come from a big file (api.ts holds the wire types).
    if (drawing && big.has(path) && !typeOnly) found.push(`imports ${spec}, a big file: move what it needs out of it first`);
    if (at.startsWith("packages/inbox/data/")) {
      if (path.endsWith(".tsx") || /^packages\/inbox\/(components|screens|parts)\//.test(path) || path === "packages/inbox/App") {
        found.push(`imports ${spec}: data/ holds no React components`);
      }
    }
  }
  return found;
}

describe("Inbox window structure", () => {
  const all = sources(inbox);
  const big = new Set(bigFiles.filter((path) => !/\.test\.tsx?$/.test(path)));
  const base = sizeBase(root, onCI);

  test(`every file under ${NEW_FOLDERS.join(", ")} is at most ${NEW_FILE_CAP} lines`, () => {
    const over = NEW_FOLDERS.flatMap((folder) => sources(join(inbox, folder)))
      .map((file) => ({ file: rel(file), n: lines(file) }))
      .filter(({ n }) => n > NEW_FILE_CAP)
      .map(({ file, n }) => `${file}: ${n} lines (cap ${NEW_FILE_CAP}: split it by job)`);
    expect(over).toEqual([]);
  });

  // Without git history there is nothing to measure against: skipped here, a failure on CI (its checkout keeps one parent).
  test.skipIf(!base && !onCI)("a big file never grows: it is no longer than at the base commit", () => {
    if (!base) throw new Error("no base commit: the unit lane's checkout needs fetch-depth: 2 (.github/workflows/test.yml)");
    const rows = bigFiles.map((path) => {
      const file = join(root, path);
      const before = git(root, ["show", `${base}:${path}`]);
      return { path, now: existsSync(file) ? lines(file) : null, before: before === null ? null : count(before) };
    });
    expect(growthFindings(rows, base.slice(0, 9))).toEqual([]);
  });

  test("the size rule catches a grown big file, and lets one that stayed or shrank pass", () => {
    const rows = [
      { path: "packages/inbox/App.tsx", now: 6110, before: 6109 },
      { path: "packages/inbox/api.ts", now: 2000, before: 2053 },
      { path: "packages/inbox/components/Thread.tsx", now: 5511, before: 5511 },
      { path: "packages/inbox/tour/Tour.tsx", now: 1900, before: null },
    ];
    expect(growthFindings(rows, "abc")).toEqual([expect.stringContaining("packages/inbox/App.tsx: 6110 lines, 1 more than its 6109 at abc")]);
    expect(growthFindings([{ path: "packages/inbox/api.ts", now: null, before: 2053 }], "abc")).toHaveLength(1);
  });

  test("the base is main's head at check time on CI, and the merge base with origin/main here", () => {
    const repo = mkdtempSync(join(tmpdir(), "inbox-size-base-"));
    const run = (...args: string[]) => git(repo, ["-c", "user.name=Ada Novak", "-c", "user.email=ada@example.com", "-c", "commit.gpgsign=false", ...args])?.trim() ?? null;
    try {
      run("init", "-q", "-b", "main");
      run("commit", "-q", "--allow-empty", "-m", "start");
      const start = run("rev-parse", "HEAD");
      run("checkout", "-q", "-b", "branch");
      run("commit", "-q", "--allow-empty", "-m", "branch work");
      run("update-ref", "refs/remotes/origin/main", start!);
      expect(sizeBase(repo, false)).toBe(start);
      // A PR's CI checkout: main moved on, and GitHub's merge commit has main's head as its first parent.
      run("checkout", "-q", "main");
      run("commit", "-q", "--allow-empty", "-m", "main moved");
      const mainHead = run("rev-parse", "HEAD");
      run("merge", "-q", "--no-ff", "-m", "merge", "branch");
      expect(sizeBase(repo, true)).toBe(mainHead);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test(`no other file passes ${BIG_FILE_LINES} lines`, () => {
    const listed = new Set(bigFiles);
    const grown = all.map((file) => ({ file: rel(file), n: lines(file) })).filter(({ file, n }) => n > BIG_FILE_LINES && !listed.has(file));
    expect(grown.map(({ file, n }) => `${file}: ${n} lines`)).toEqual([]);
  });

  test("screens and parts never fetch or import a big file; app/ and thread/ never fetch; data/ holds no components", () => {
    const files = NEW_FOLDERS.flatMap((folder) => sources(join(inbox, folder)));
    const findings = files.flatMap((file) => importFindings(file, readFileSync(file, "utf8"), big).map((why) => `${rel(file)}: ${why}`));
    expect(findings).toEqual([]);
  });

  test("the import rule catches what it names", () => {
    const bigSet = new Set(["packages/inbox/App.tsx", "packages/inbox/components/Thread.tsx"]);
    const part = join(inbox, "parts/Example.tsx");
    expect(importFindings(part, "const r = await fetch('/api/inbox/threads');", bigSet)).toHaveLength(1);
    expect(importFindings(part, "import { inboxApi } from '../api';", bigSet)).toHaveLength(1);
    expect(importFindings(part, "import { ThreadPane } from '../components/Thread';", bigSet)).toHaveLength(1);
    expect(importFindings(part, "import type { ThreadModel } from '../api';\n// never fetch( here", bigSet)).toEqual([]);
    const helper = join(inbox, "thread/example.ts");
    expect(importFindings(helper, "import { inboxApi } from '../api';", bigSet)).toHaveLength(1);
    expect(importFindings(helper, "import type { ThreadModel } from '../api';", bigSet)).toEqual([]);
    const data = join(inbox, "data/example.ts");
    expect(importFindings(data, "import { ThreadPane } from '../components/Thread';", bigSet).length).toBeGreaterThan(0);
    expect(importFindings(data, "import { useQuery } from '@tanstack/react-query';", bigSet)).toEqual([]);
  });
});
