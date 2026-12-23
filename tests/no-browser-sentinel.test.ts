/**
 * No test or script may set PLANNOTATOR_BROWSER to a no-op sentinel.
 *
 * A current build opens nothing for PLANNOTATOR_BROWSER=none
 * (packages/shared/browser-intent.ts), but a binary from before it read
 * `none`, `true`, `false`, `:`, `0` and `1` as "no browser configured" (#756)
 * and fell through to the system default: a real tab on the developer's
 * screen. Tests can reach such binaries, so they set NO_BROWSER from
 * tests/helpers/no-browser.ts instead: a program that exits at once.
 *
 * Also checked here: NO_BROWSER itself is an executable that opens nothing,
 * and the bun test preload gives every test that value.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { isNoOpBrowserSentinel } from "../packages/server/browser";
import { isBrowserNoneValue } from "../packages/shared/browser-intent";
import { NO_BROWSER } from "./helpers/no-browser";
import {
  SENTINEL_UNDER_TEST_MARK,
  clearedBrowserFindings,
  sentinelBrowserFindings,
  shorthandNoBrowserFindings,
  standInOpenersFirstOnPathBefore,
  startsChild,
} from "./helpers/no-browser-scan";
import { realProcessTimeout } from "./helpers/real-process-timeout";
realProcessTimeout();

const repoRoot = resolve(import.meta.dir, "..");

/** Folders never scanned: dependencies, build output, git metadata and worktrees, the pre-monorepo reference code. */
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".git", ".claude", ".local", "legacy", "coverage", "playwright-report", "test-results"]);

/**
 * A file a test run or a dev reads its environment from: a *.test / *.spec
 * file anywhere, any source or shell/PowerShell script under tests/ or
 * scripts/ or a testing/ folder, a package.json (its scripts), and the CI
 * workflows.
 */
function isGuarded(rel: string): boolean {
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(rel)) return true;
  if (/(?:^|\/)package\.json$/.test(rel)) return true;
  if (/\.(?:test|spec)\.(?:ts|tsx|mts|js|mjs)$/.test(rel)) return true;
  if (!/\.(?:ts|tsx|mts|js|mjs|cjs|sh|bash|ps1|cmd)$/.test(rel)) return false;
  return /^(?:tests|scripts)\//.test(rel) || /(?:^|\/)(?:testing|test-setup|test-fixtures)\//.test(rel);
}

function sources(dir = repoRoot, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relative(repoRoot, join(dir, entry.name)).split("\\").join("/");
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      // Dot folders are skipped, except the workflows CI runs.
      if (entry.name.startsWith(".") && rel !== ".github" && rel !== ".github/workflows") continue;
      sources(join(dir, entry.name), found);
    } else if (entry.isFile() && isGuarded(rel)) {
      found.push(rel);
    }
  }
  return found;
}

/** The scan's own module and this file hold its fixtures. */
const SCANNER_FILES = new Set(["tests/helpers/no-browser-scan.ts", "tests/no-browser-sentinel.test.ts"]);

/** Every guarded file, walked once for both describes below. */
const guardedFiles = sources();

/** Each guarded file is read once, however many scans look at it; dropped after the last test. */
const texts = new Map<string, string>();
afterAll(() => texts.clear());
function textOf(file: string): string {
  let text = texts.get(file);
  if (text === undefined) {
    text = readFileSync(join(repoRoot, file), "utf8");
    texts.set(file, text);
  }
  return text;
}

const isJsLike = (file: string) => /\.(?:ts|tsx|mts|js|mjs|cjs)$/.test(file);

/**
 * The files that clear PLANNOTATOR_BROWSER on purpose, each with why and a
 * check that the why still holds. Add one only for a child that cannot open a
 * real browser without it (stand-in openers first on PATH), or for fixtures
 * that never reach a child.
 */
const CLEARS_BROWSER_ON_PURPOSE = new Map<string, { reason: string; holds: (source: string) => boolean }>([
  [
    "apps/hook/server/inbox-cli.test.ts",
    {
      reason: "the SSH test removes the browser to prove no system opener runs; just before, it writes stand-ins for open and xdg-open first on the child's PATH",
      holds: (source) => clearedBrowserFindings(source).every((finding) => standInOpenersFirstOnPathBefore(source, Number.parseInt(finding, 10))),
    },
  ],
  [
    "packages/shared/browser-intent.test.ts",
    {
      reason: "in-process fixtures for resolveBrowserIntent; the file starts no child",
      holds: (source) => !startsChild(source),
    },
  ],
]);

describe("PLANNOTATOR_BROWSER in tests and scripts", () => {
  const files = guardedFiles;

  test("finds the files it guards", () => {
    // Sentinels: if the walk stops reaching these, the scan proves nothing.
    for (const known of ["tests/helpers/inbox-world.ts", "tests/e2e/inbox-order.spec.ts", "tests/e2e/playwright.config.ts", "apps/hook/server/annotate-cli.test.ts", "scripts/dast/target.ts", "tests/manual/local/test-sessions.sh", ".github/workflows/test.yml", "package.json"]) {
      expect(files).toContain(known);
    }
  });

  test("no test or script sets PLANNOTATOR_BROWSER (or --browser) to a no-op sentinel", () => {
    const findings = files
      .filter((file) => !SCANNER_FILES.has(file))
      .flatMap((file) => sentinelBrowserFindings(textOf(file), file).map((finding) => `${file}:${finding}`));
    // A sentinel (none, true, false, 0, 1, :) was read as "unset" by every
    // binary before browser-intent (#756), which then opened the SYSTEM
    // DEFAULT browser: real tabs on the developer's screen. Use NO_BROWSER from
    // tests/helpers/no-browser.ts. A line that tests the sentinel handling
    // itself (in process, or in a child whose PATH holds only stand-in
    // openers) may carry `${SENTINEL_UNDER_TEST_MARK}`.
    expect(findings).toEqual([]);
  });

  test("the scan catches what it is for (fixtures in memory)", () => {
    const one = (source: string, file?: string) => sentinelBrowserFindings(source, file);
    // TypeScript.
    expect(one("const env = { PLANNOTATOR_BROWSER: 'none' };")).toHaveLength(1);
    expect(one('const env = { PLANNOTATOR_BROWSER: "None" };')).toHaveLength(1);
    expect(one('const env = { PLANNOTATOR_BROWSER: " true " };')).toHaveLength(1);
    expect(one('const env = { "PLANNOTATOR_BROWSER": "0" };')).toHaveLength(1);
    expect(one("const env = { PLANNOTATOR_BROWSER: `:` };")).toHaveLength(1);
    expect(one('process.env.PLANNOTATOR_BROWSER = "false";')).toHaveLength(1);
    expect(one('process.env["PLANNOTATOR_BROWSER"] = "1";')).toHaveLength(1);
    expect(one('spawn(bin, ["plan", "--browser", "none"]);')).toHaveLength(1);
    expect(one("execSync(`PLANNOTATOR_BROWSER=none ${bin} review`);")).toHaveLength(1);
    // Shell, YAML, PowerShell.
    expect(one("PLANNOTATOR_BROWSER=none plannotator review\n", "x.sh")).toHaveLength(1);
    expect(one("export PLANNOTATOR_BROWSER=true\n", "x.sh")).toHaveLength(1);
    expect(one("plannotator review --browser=none\n", "x.sh")).toHaveLength(1);
    expect(one("        env:\n          PLANNOTATOR_BROWSER: none\n", "x.yml")).toHaveLength(1);
    expect(one('$env:PLANNOTATOR_BROWSER = "none"\n', "x.ps1")).toHaveLength(1);
    expect(one('{ "scripts": { "e2e": "PLANNOTATOR_BROWSER=none playwright test" } }', "package.json")).toHaveLength(1);
    // Not sentinels, or not a setting.
    expect(one("const env = { PLANNOTATOR_BROWSER: NO_BROWSER };")).toEqual([]);
    expect(one("const env = { PLANNOTATOR_BROWSER: '/usr/bin/true' };")).toEqual([]);
    expect(one("const env = { PLANNOTATOR_BROWSER: 'nonexistent-browser' };")).toEqual([]);
    expect(one("const env = { PLANNOTATOR_BROWSER: '10' };")).toEqual([]);
    expect(one("PLANNOTATOR_BROWSER=/usr/bin/true plannotator\n", "x.sh")).toEqual([]);
    expect(one('if (process.env.PLANNOTATOR_BROWSER === "none") skip();')).toEqual([]);
    expect(one('expect(process.env.PLANNOTATOR_BROWSER !== "none").toBe(true);')).toEqual([]);
    expect(one("// never PLANNOTATOR_BROWSER: 'none', it opens a real tab")).toEqual([]);
    expect(one("# never PLANNOTATOR_BROWSER=none\n", "x.sh")).toEqual([]);
    expect(one(`// ${SENTINEL_UNDER_TEST_MARK}\nprocess.env.PLANNOTATOR_BROWSER = "none";`)).toEqual([]);
  });

  test("every value the scan matches is one browser.ts reads as unset", () => {
    for (const value of ["none", "None", " true ", "false", "0", "1", ":"]) {
      expect(isNoOpBrowserSentinel(value)).toBe(true);
    }
    // If browser.ts gains a sentinel, add it to tests/helpers/no-browser-scan.ts too.
    expect(isNoOpBrowserSentinel(NO_BROWSER)).toBe(false);
    // NO_BROWSER is a real program that runs; a "none" value never launches.
    expect(isBrowserNoneValue(NO_BROWSER)).toBe(false);
  });
});

describe("a child env keeps the no-op browser", () => {
  const files = guardedFiles.filter((file) => isJsLike(file) && !SCANNER_FILES.has(file));

  test("no test clears PLANNOTATOR_BROWSER for a child", () => {
    const findings = files
      .filter((file) => !CLEARS_BROWSER_ON_PURPOSE.has(file))
      .flatMap((file) => clearedBrowserFindings(textOf(file)).map((finding) => `${file}:${finding}`));
    if (findings.length > 0) {
      throw new Error(
        "These lines take the no-op browser away from a child, which then opens the SYSTEM DEFAULT browser: a real tab on the developer's screen. " +
          "Give the child PLANNOTATOR_BROWSER: NO_BROWSER (tests/helpers/no-browser.ts), or leave it inherited from process.env. " +
          "If a test must clear it on purpose, add its file to CLEARS_BROWSER_ON_PURPOSE in this file with the reason and a check that the reason holds:\n" +
          findings.join("\n"),
      );
    }
  });

  test("each file that clears it on purpose still has its reason", () => {
    const broken = [...CLEARS_BROWSER_ON_PURPOSE].flatMap(([file, { reason, holds }]) => {
      const source = textOf(file);
      if (clearedBrowserFindings(source).length === 0) return [`${file}: clears nothing any more; remove it from CLEARS_BROWSER_ON_PURPOSE`];
      if (!holds(source)) return [`${file}: no longer true: ${reason}`];
      return [];
    });
    expect(broken).toEqual([]);
  });

  test("no test sets NO_BROWSER (shorthand or as a key) in an env without PLANNOTATOR_BROWSER", () => {
    const findings = files.flatMap((file) => shorthandNoBrowserFindings(textOf(file)).map((finding) => `${file}:${finding}`));
    if (findings.length > 0) {
      throw new Error(
        "These objects set a variable named NO_BROWSER, which nothing reads; the child's browser is PLANNOTATOR_BROWSER. " +
          "Give the object PLANNOTATOR_BROWSER: NO_BROWSER:\n" +
          findings.join("\n"),
      );
    }
  });

  test("the scans catch what they are for (fixtures in memory)", () => {
    // Cleared for a child.
    expect(clearedBrowserFindings("Bun.spawn([bin], { env: { ...process.env, PLANNOTATOR_BROWSER: undefined } });")).toHaveLength(1);
    expect(clearedBrowserFindings('const env = {\n  ...process.env,\n  "PLANNOTATOR_BROWSER": "",\n};')).toHaveLength(1);
    expect(clearedBrowserFindings("const env = { PLANNOTATOR_BROWSER: null, HOME: h };")).toHaveLength(1);
    expect(clearedBrowserFindings("env.PLANNOTATOR_BROWSER = undefined;")).toHaveLength(1);
    expect(clearedBrowserFindings('env["PLANNOTATOR_BROWSER"] = "";')).toHaveLength(1);
    expect(clearedBrowserFindings("delete box.env.PLANNOTATOR_BROWSER;")).toHaveLength(1);
    expect(clearedBrowserFindings('delete env["PLANNOTATOR_BROWSER"];')).toHaveLength(1);
    // Kept, restored, or only read.
    expect(clearedBrowserFindings("const env = { ...process.env, PLANNOTATOR_BROWSER: NO_BROWSER };")).toEqual([]);
    expect(clearedBrowserFindings("if (saved === undefined) delete process.env.PLANNOTATOR_BROWSER;")).toEqual([]);
    expect(clearedBrowserFindings("if (env.PLANNOTATOR_BROWSER === undefined) fail();")).toEqual([]);
    expect(clearedBrowserFindings("const saved = { PLANNOTATOR_BROWSER: process.env.PLANNOTATOR_BROWSER };")).toEqual([]);
    expect(clearedBrowserFindings("// never PLANNOTATOR_BROWSER: undefined, it opens a real tab")).toEqual([]);
    // The shorthand.
    expect(shorthandNoBrowserFindings("const env = {\n  ...process.env,\n  PLANNOTATOR_DATA_DIR: d,\n  NO_BROWSER,\n};")).toEqual(["4: NO_BROWSER"]);
    expect(shorthandNoBrowserFindings("Bun.spawn([bin], { env: { HOME: h, NO_BROWSER } });")).toHaveLength(1);
    expect(shorthandNoBrowserFindings("const env = { NO_BROWSER, nested: { PLANNOTATOR_BROWSER: x } };")).toHaveLength(1);
    expect(shorthandNoBrowserFindings("const env = { HOME: h, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER };")).toEqual([]);
    expect(shorthandNoBrowserFindings("const env = { HOME: h, PLANNOTATOR_BROWSER: NO_BROWSER };")).toEqual([]);
    expect(shorthandNoBrowserFindings('import { NO_BROWSER } from "./helpers/no-browser";')).toEqual([]);
    expect(shorthandNoBrowserFindings('import { join, NO_BROWSER } from "./x";\nexport { NO_BROWSER };')).toEqual([]);
    expect(shorthandNoBrowserFindings("const { NO_BROWSER } = await import(helper);")).toEqual([]);
    // The same mistake as a key.
    expect(shorthandNoBrowserFindings('Bun.spawn([bin], { env: { ...process.env, NO_BROWSER: "1" } });')).toHaveLength(1);
    expect(shorthandNoBrowserFindings("const env = {\n  HOME: h,\n  NO_BROWSER: NO_BROWSER,\n};")).toEqual(["3: NO_BROWSER"]);
    expect(shorthandNoBrowserFindings("const env = { HOME: h, \"NO_BROWSER\": '1' };")).toHaveLength(1);
    expect(shorthandNoBrowserFindings("const env = { 'NO_BROWSER': NO_BROWSER, nested: { PLANNOTATOR_BROWSER: x } };")).toHaveLength(1);
    expect(shorthandNoBrowserFindings('const env = { NO_BROWSER: "1", PLANNOTATOR_BROWSER: NO_BROWSER };')).toEqual([]);
    expect(shorthandNoBrowserFindings("const env = { \"PLANNOTATOR_BROWSER\": NO_BROWSER, \"NO_BROWSER\": NO_BROWSER };")).toEqual([]);
    expect(shorthandNoBrowserFindings("const { NO_BROWSER: noBrowser } = await import(helper);")).toEqual([]);
    expect(shorthandNoBrowserFindings("const browser = ok ? NO_BROWSER : other;")).toEqual([]);
    // The reasons the allow-list checks.
    const openers = 'for (const name of ["open", "xdg-open"]) write(name);\n';
    expect(standInOpenersFirstOnPathBefore(`${openers}box.env.PATH = \`\${bin}:\${box.env.PATH}\`;\ndelete box.env.PLANNOTATOR_BROWSER;`, 3)).toBe(true);
    expect(standInOpenersFirstOnPathBefore(`${openers}box.env.PATH = \`\${box.env.PATH}\`;\ndelete box.env.PLANNOTATOR_BROWSER;`, 3)).toBe(false);
    expect(standInOpenersFirstOnPathBefore(`${openers}box.env.PATH = \`\${bin}:\${box.env.PATH}\`;${"\n".repeat(20)}delete box.env.PLANNOTATOR_BROWSER;`, 23)).toBe(false);
    expect(startsChild("const run = spawnSync(bin, []);")).toBe(true);
    expect(startsChild("expect(resolveBrowserIntent(env)).toEqual(x);")).toBe(false);
    expect(startsChild("const proc = Bun.spawn([bin], { env });")).toBe(true);
    expect(startsChild('exec("ls", done);')).toBe(true);
    expect(startsChild("cp.exec(command);")).toBe(true);
    // A RegExp's exec starts nothing.
    expect(startsChild("const m = /x/.exec(s);")).toBe(false);
    expect(startsChild("const m = pattern.exec(line);")).toBe(false);
  });
});

describe("NO_BROWSER", () => {
  test("is an absolute path to a program that exits 0 with a URL argument", () => {
    expect(NO_BROWSER === resolve(NO_BROWSER)).toBe(true);
    const run = spawnSync(NO_BROWSER, ["http://127.0.0.1:9/never-opened"], { encoding: "utf8", timeout: 10_000 });
    // whoami.exe on Windows refuses the argument (cmd.exe's `start` still returns 0).
    if (process.platform !== "win32") expect(run.status).toBe(0);
    expect(run.error).toBeUndefined();
  });

  test("is not a path openBrowser would hand to `open -a` on macOS (no .app, has a slash)", () => {
    expect(NO_BROWSER.endsWith(".app")).toBe(false);
    expect(NO_BROWSER.includes("/") || NO_BROWSER.includes("\\")).toBe(true);
  });

  test("is what the bun test preload sets, so every test and every child that inherits the env opens no browser", () => {
    // tests/setup/feedback-archive-off.ts. A test of the browser launch may
    // change it in its body, but must restore it before the next test.
    expect(process.env.PLANNOTATOR_BROWSER).toBe(NO_BROWSER);
  });
});
