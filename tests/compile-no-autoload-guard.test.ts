/**
 * Every `bun build --compile` in the repository turns off Bun's autoloading
 * of `.env`, `bunfig.toml`, tsconfig.json and package.json in the compiled
 * binary (scripts/bun-compile-flags.ts), so the binary takes its settings only
 * from the real environment, whatever folder it starts in.
 *
 * The scan reads every tracked workflow, script, test, package.json and doc,
 * finds each compile invocation (a `bun build <entry> … --compile` command, or
 * a `'--compile'` element of an argument list) and fails when its logical line
 * (shell `\` continuations joined) lacks one of the flags. Keep the flags on
 * the same line as `--compile`.
 * tests/compile-no-autoload.test.ts proves the flags work on the Bun in use.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { COMPILE_NO_AUTOLOAD_FLAGS } from "../scripts/bun-compile-flags";

const repoRoot = resolve(import.meta.dir, "..");

/** Files whose compile-looking text is not a build of a binary. */
const EXEMPT: Readonly<Record<string, string>> = {
  "tests/compile-no-autoload-guard.test.ts": "this scan",
  "tests/compile-no-autoload.test.ts": "compiles a probe with and without the flags on purpose",
  "packages/ui/utils/codeHighlight.test.ts": "sample text for the code highlighter",
};

const SCANNED = /\.(?:ya?ml|[cm]?[jt]sx?|sh|bash|ps1|cmd|bat|md|mdx|toml)$|(?:^|\/)package\.json$/;

/** A `'--compile'` element of an argument list. */
const ARG_ELEMENT = /['"]--compile['"]\s*[,\]]/;
/** `bun build <entry> … --compile` on one logical line. */
const ENTRY_THEN_COMPILE = /\bbuild\s+['"]?[^\s'"`]+\.[cm]?[jt]sx?['"]?(?:\s[^\n]*)?\s--compile(?![\w-])/;
/** `bun build --compile <entry>`. */
const COMPILE_THEN_ENTRY = /\bbuild\s+--compile\s+['"]?[^\s'"`]+\.[cm]?[jt]sx?\b/;

function trackedFiles(): string[] {
  const out = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: repoRoot, env: { ...process.env } });
  if (out.exitCode !== 0) throw new Error(`git ls-files failed: ${out.stderr.toString()}`);
  return out.stdout.toString().split("\0").filter((file) => file && SCANNED.test(file) && !file.includes("node_modules/"));
}

/** Lines with shell (`\`) and PowerShell (`` ` ``) continuations joined, each with its first line number. */
function logicalLines(text: string): { line: number; text: string }[] {
  const result: { line: number; text: string }[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    let joined = lines[i];
    while (/(?:\\|\s`)\s*$/.test(joined) && i + 1 < lines.length) {
      joined = `${joined.replace(/(?:\\|`)\s*$/, "")} ${lines[++i].trim()}`;
    }
    result.push({ line: start + 1, text: joined });
  }
  return result;
}

function isCompileInvocation(line: string): boolean {
  return ARG_ELEMENT.test(line) || ENTRY_THEN_COMPILE.test(line) || COMPILE_THEN_ENTRY.test(line);
}

function missingFlags(line: string): string[] {
  return COMPILE_NO_AUTOLOAD_FLAGS.filter((flag) => !new RegExp(`${flag}(?![\\w-])`).test(line));
}

describe("compiled binaries do not autoload files from the folder they start in", () => {
  test("the scan recognises compile invocations and misses prose", () => {
    expect(isCompileInvocation("bun build apps/hook/server/index.ts --compile --outfile x")).toBe(true);
    expect(isCompileInvocation("bun build ../../apps/hook/server/index.ts --target bun --compile --outfile dist/plannotator")).toBe(true);
    expect(isCompileInvocation("bun build --compile ./cli.ts")).toBe(true);
    expect(isCompileInvocation(`spawnSync('bun', ['build', 'apps/hook/server/index.ts', '--compile', '--define', x])`)).toBe(true);
    expect(isCompileInvocation(`    '--compile',`)).toBe(true);
    expect(isCompileInvocation("which `bun build --compile` embeds like the HTML pages")).toBe(false);
    expect(isCompileInvocation(`.filter((c) => c.includes("--compile"))`)).toBe(false);
    expect(isCompileInvocation("bun build apps/x.ts --compile-exec-argv=--smol")).toBe(false);
    const continued = logicalLines("bun build apps/x.ts --compile \\\n  --no-compile-autoload-dotenv \\\n  --outfile y\n");
    expect(continued[0].text).toContain("--no-compile-autoload-dotenv");
    expect(missingFlags(continued[0].text)).toEqual([
      "--no-compile-autoload-bunfig",
      "--no-compile-autoload-tsconfig",
      "--no-compile-autoload-package-json",
    ]);
  });

  test("every bun build --compile in the repository carries the no-autoload flags", () => {
    const files = trackedFiles();
    expect(files.length).toBeGreaterThan(1000);
    const invocations: string[] = [];
    const findings: string[] = [];
    for (const file of files) {
      if (EXEMPT[file]) continue;
      const text = readFileSync(join(repoRoot, file), "utf8");
      if (!text.includes("--compile")) continue;
      for (const { line, text: logical } of logicalLines(text)) {
        if (!isCompileInvocation(logical)) continue;
        invocations.push(`${file}:${line}`);
        const missing = missingFlags(logical);
        if (missing.length) findings.push(`${file}:${line} lacks ${missing.join(" ")}`);
      }
    }
    // The release workflow alone compiles 12 binaries; a scan that finds few has stopped seeing them.
    expect(invocations.length).toBeGreaterThan(30);
    expect(invocations.filter((at) => at.startsWith(".github/workflows/release.yml:")).length).toBeGreaterThanOrEqual(12);
    expect(findings).toEqual([]);
  });
});
