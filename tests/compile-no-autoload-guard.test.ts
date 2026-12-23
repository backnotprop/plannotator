/**
 * Every `bun build --compile` in the repository turns off Bun's autoloading
 * of `.env`, `bunfig.toml`, tsconfig.json and package.json in the compiled
 * binary (scripts/bun-compile-flags.ts), so the binary takes its settings only
 * from the real environment, whatever folder it starts in. One exception,
 * named below: the self-hosted paste service keeps reading its own `.env`.
 *
 * The scan reads every tracked workflow, script, test, package.json and doc
 * and finds each compile invocation: a `build` command whose arguments hold
 * `--compile` and anything a real command has (an entry, a path, a variable or
 * another flag), wherever `--compile` sits among them; a `'--compile'` element
 * of an argument list; or a `Bun.build({ compile })` call. It fails when the
 * invocation's logical line (shell `\` and PowerShell `` ` `` continuations
 * joined) lacks one of the flags, or the `Bun.build` call one of the matching
 * `autoload*: false` options. Keep the flags on the same line as `--compile`.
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

/**
 * The one compile site that keeps an autoload on purpose: the paste service's
 * binary is started by its operator, in a folder they choose, and reads their
 * `.env` (PASTE_PORT, PASTE_DATA_DIR and the rest). It still carries the other flags.
 */
const KEEPS_DOTENV = { entry: "apps/paste-service/targets/bun.ts", flag: "--no-compile-autoload-dotenv" } as const;

/** The `Bun.build({ compile })` options that match the flags. */
const NO_AUTOLOAD_OPTIONS = ["autoloadDotenv", "autoloadBunfig", "autoloadTsconfig", "autoloadPackageJson"] as const;

const SCANNED = /\.(?:ya?ml|[cm]?[jt]sx?|sh|bash|ps1|cmd|bat|md|mdx|toml)$|(?:^|\/)package\.json$/;

const COMPILE_FLAG = /--compile(?![\w-])/;
/** A `'--compile'` element of an argument list (quoted or a template literal). */
const ARG_ELEMENT = /['"`]--compile['"`]\s*[,\]]/;
/** Where one shell or code command ends. */
const COMMAND_END = /;|&&|\|\||\||`|\)/;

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

/** An argument a real command has besides `build` and `--compile`: a flag, a path or entry, or a variable. */
function isArgument(token: string): boolean {
  const t = token.replace(/^['"]+|['",.;:]+$/g, "");
  if (!t || t === "build" || t === "--compile") return false;
  return t.startsWith("-") || /[\\/]/.test(t) || /\.[cm]?[jt]sx?$/.test(t) || t.includes("$");
}

/**
 * The text from the `build` word of a compile invocation to the end of the
 * logical line, or null. Prose such as "`bun build --compile` embeds it" has
 * no argument besides the two words and is not an invocation.
 */
function compileCommand(line: string): string | null {
  if (ARG_ELEMENT.test(line)) return line;
  for (const match of line.matchAll(/\bbuild\b/g)) {
    const rest = line.slice(match.index);
    const command = rest.split(COMMAND_END)[0];
    if (COMPILE_FLAG.test(command) && command.split(/\s+/).some(isArgument)) return rest;
  }
  return null;
}

function isCompileInvocation(line: string): boolean {
  return compileCommand(line) !== null;
}

function missingFlags(command: string): string[] {
  return COMPILE_NO_AUTOLOAD_FLAGS.filter((flag) => !new RegExp(`${flag}(?![\\w-])`).test(command))
    .filter((flag) => !(flag === KEEPS_DOTENV.flag && command.includes(KEEPS_DOTENV.entry)));
}

/** Each `Bun.build(...)` call's text that sets `compile`, with its line number. */
function bunBuildCompileCalls(text: string): { line: number; text: string }[] {
  const calls: { line: number; text: string }[] = [];
  for (const match of text.matchAll(/\bBun\.build\s*\(/g)) {
    let depth = 0;
    let end = match.index;
    for (let i = match.index + match[0].length - 1; i < text.length && i < match.index + 20_000; i++) {
      if (text[i] === "(") depth++;
      else if (text[i] === ")" && --depth === 0) {
        end = i;
        break;
      }
    }
    const call = text.slice(match.index, end + 1);
    if (/\bcompile\s*:/.test(call)) calls.push({ line: text.slice(0, match.index).split("\n").length, text: call });
  }
  return calls;
}

function missingOptions(call: string): string[] {
  return NO_AUTOLOAD_OPTIONS.filter((option) => !new RegExp(`\\b${option}\\s*:\\s*false\\b`).test(call));
}

describe("compiled binaries do not autoload files from the folder they start in", () => {
  test("the scan recognises compile invocations and misses prose", () => {
    expect(isCompileInvocation("bun build apps/hook/server/index.ts --compile --outfile x")).toBe(true);
    expect(isCompileInvocation("bun build ../../apps/hook/server/index.ts --target bun --compile --outfile dist/plannotator")).toBe(true);
    expect(isCompileInvocation("bun build --compile ./cli.ts")).toBe(true);
    expect(isCompileInvocation("bun build --minify --compile ./cli.ts")).toBe(true);
    expect(isCompileInvocation("bun build --compile --target=bun-linux-x64 ./cli.ts")).toBe(true);
    expect(isCompileInvocation('bun build "$ENTRY" --compile')).toBe(true);
    expect(isCompileInvocation("run: bun run build:hook && bun build apps/x.ts --compile --outfile y")).toBe(true);
    expect(isCompileInvocation(`spawnSync('bun', ['build', 'apps/hook/server/index.ts', '--compile', '--define', x])`)).toBe(true);
    expect(isCompileInvocation(`    '--compile',`)).toBe(true);
    expect(isCompileInvocation("    `--compile`,")).toBe(true);
    expect(isCompileInvocation("which `bun build --compile` embeds like the HTML pages")).toBe(false);
    expect(isCompileInvocation("doesn't work the same way (e.g., bun build --compile).")).toBe(false);
    expect(isCompileInvocation('Built by: "bun build --compile, six targets (release.yml)"')).toBe(false);
    expect(isCompileInvocation(`.filter((c) => c.includes("--compile"))`)).toBe(false);
    expect(isCompileInvocation("bun build apps/x.ts --compile-exec-argv=--smol")).toBe(false);
    const continued = logicalLines("bun build apps/x.ts --compile \\\n  --no-compile-autoload-dotenv \\\n  --outfile y\n");
    expect(continued[0].text).toContain("--no-compile-autoload-dotenv");
    expect(missingFlags(compileCommand(continued[0].text)!)).toEqual([
      "--no-compile-autoload-bunfig",
      "--no-compile-autoload-tsconfig",
      "--no-compile-autoload-package-json",
    ]);
    // The paste service may leave out only the dotenv flag.
    expect(missingFlags("bun build apps/paste-service/targets/bun.ts --compile --outfile p")).toEqual([
      "--no-compile-autoload-bunfig",
      "--no-compile-autoload-tsconfig",
      "--no-compile-autoload-package-json",
    ]);
    const calls = bunBuildCompileCalls('await Bun.build({\n  entrypoints: ["x.ts"],\n  compile: { target: "bun", autoloadDotenv: false },\n});\nawait Bun.build({ entrypoints: ["y.ts"], target: "node" });\n');
    expect(calls.length).toBe(1);
    expect(missingOptions(calls[0].text)).toEqual(["autoloadBunfig", "autoloadTsconfig", "autoloadPackageJson"]);
  });

  test("every bun build --compile in the repository carries the no-autoload flags", () => {
    const files = trackedFiles();
    expect(files.length).toBeGreaterThan(1000);
    const invocations: string[] = [];
    const findings: string[] = [];
    for (const file of files) {
      if (EXEMPT[file]) continue;
      const text = readFileSync(join(repoRoot, file), "utf8");
      if (text.includes("--compile")) {
        for (const { line, text: logical } of logicalLines(text)) {
          const command = compileCommand(logical);
          if (command === null) continue;
          invocations.push(`${file}:${line}`);
          const missing = missingFlags(command);
          if (missing.length) findings.push(`${file}:${line} lacks ${missing.join(" ")}`);
        }
      }
      if (text.includes("Bun.build")) {
        for (const call of bunBuildCompileCalls(text)) {
          invocations.push(`${file}:${call.line}`);
          const missing = missingOptions(call.text);
          if (missing.length) findings.push(`${file}:${call.line} Bun.build compile lacks ${missing.map((option) => `${option}: false`).join(", ")}`);
        }
      }
    }
    // The release workflow alone compiles 12 binaries; a scan that finds few has stopped seeing them.
    expect(invocations.length).toBeGreaterThan(30);
    expect(invocations.filter((at) => at.startsWith(".github/workflows/release.yml:")).length).toBeGreaterThanOrEqual(12);
    expect(findings).toEqual([]);
  });
});
