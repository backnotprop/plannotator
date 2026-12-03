/**
 * The no-autoload compile flags (scripts/bun-compile-flags.ts) work on the Bun
 * in use: a small probe compiled with them, started in a folder that holds
 * `.env`, `.env.local`, `.env.development` and a `bunfig.toml` with a preload,
 * sees none of them and still sees its real environment. The same probe
 * compiled without the flags does read them, so this fails if Bun changes what
 * the flags do or a flag stops existing. tests/compile-no-autoload-guard.test.ts
 * holds every compile site to the same flags. A third probe, without the flags,
 * shows which `.env` files Bun reads for each NODE_ENV, and in what precedence,
 * so the CLI's own loader (packages/shared/project-env.ts) stays in step.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectEnvFiles } from "../packages/shared/project-env";
import { COMPILE_NO_AUTOLOAD_FLAGS } from "../scripts/bun-compile-flags";

const PROBE = `console.log(JSON.stringify({
  env: process.env.PROBE_FROM_ENV ?? null,
  local: process.env.PROBE_FROM_ENV_LOCAL ?? null,
  development: process.env.PROBE_FROM_ENV_DEVELOPMENT ?? null,
  preload: process.env.PROBE_PRELOAD_RAN ?? null,
  real: process.env.PROBE_REAL ?? null,
}));
`;

let root = "";
let source = "";
let project = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "compile-no-autoload-"));
  source = join(root, "source");
  project = join(root, "project");
  mkdirSync(source);
  mkdirSync(project);
  mkdirSync(join(root, "home"));
  writeFileSync(join(source, "probe.ts"), PROBE);
  writeFileSync(join(project, ".env"), "PROBE_FROM_ENV=from-file\nPROBE_REAL=from-file\n");
  writeFileSync(join(project, ".env.local"), "PROBE_FROM_ENV_LOCAL=from-file\n");
  writeFileSync(join(project, ".env.development"), "PROBE_FROM_ENV_DEVELOPMENT=from-file\n");
  writeFileSync(join(project, "bunfig.toml"), 'preload = ["./preload.js"]\n');
  writeFileSync(join(project, "preload.js"), 'process.env.PROBE_PRELOAD_RAN = "yes";\n');
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** A clean environment: PATH, a scratch HOME, and the one variable the real environment sets. */
function cleanEnv(): Record<string, string> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: join(root, "home"), PROBE_REAL: "from-real-env" };
  for (const key of ["SYSTEMROOT", "SystemRoot", "TEMP", "TMP"]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

function compileAndRun(name: string, flags: readonly string[]): Record<string, string | null> {
  const outfile = join(root, `${name}${process.platform === "win32" ? ".exe" : ""}`);
  // Host target only: the compile uses this Bun's own runtime, no download.
  const build = Bun.spawnSync([process.execPath, "build", "probe.ts", "--compile", ...flags, "--outfile", outfile], { cwd: source, env: cleanEnv() });
  expect(build.exitCode, build.stderr.toString()).toBe(0);
  const run = Bun.spawnSync([outfile], { cwd: project, env: cleanEnv() });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return JSON.parse(run.stdout.toString().trim());
}

describe("a compiled binary reads settings only from its real environment", () => {
  test("with the no-autoload flags, .env files and bunfig.toml in its folder are ignored", () => {
    expect(compileAndRun("with-flags", COMPILE_NO_AUTOLOAD_FLAGS)).toEqual({
      env: null,
      local: null,
      development: null,
      preload: null,
      real: "from-real-env",
    });
  }, 60_000);

  test("without them, the same probe reads them (so the flags are what keeps them out)", () => {
    expect(compileAndRun("without-flags", [])).toEqual({
      env: "from-file",
      local: "from-file",
      development: "from-file",
      preload: "yes",
      real: "from-real-env",
    });
  }, 60_000);
});

describe("the CLI's own .env loader picks the files Bun picks", () => {
  const FILES = [".env", ".env.local", ".env.development", ".env.development.local", ".env.production", ".env.production.local", ".env.test", ".env.test.local", ".env.staging", ".env.staging.local"];

  test("for each NODE_ENV, the same files in the same precedence as a compiled binary without the flags", () => {
    const parity = join(root, "parity");
    mkdirSync(parity);
    // Each file marks itself (PROBE_FILE_<n>) and names itself as PROBE_WINNER: Bun keeps the highest-precedence one.
    FILES.forEach((name, n) => writeFileSync(join(parity, name), `PROBE_FILE_${n}=1\nPROBE_WINNER=${name}\n`));
    writeFileSync(join(source, "files.ts"), `console.log(JSON.stringify({ read: ${JSON.stringify(FILES)}.filter((_, n) => process.env["PROBE_FILE_" + n]), winner: process.env.PROBE_WINNER ?? null }));\n`);
    const outfile = join(root, `files-probe${process.platform === "win32" ? ".exe" : ""}`);
    const build = Bun.spawnSync([process.execPath, "build", "files.ts", "--compile", "--outfile", outfile], { cwd: source, env: cleanEnv() });
    expect(build.exitCode, build.stderr.toString()).toBe(0);
    for (const nodeEnv of [undefined, "", "development", "production", "test", "staging", "Production"]) {
      const env = nodeEnv === undefined ? cleanEnv() : { ...cleanEnv(), NODE_ENV: nodeEnv };
      const run = Bun.spawnSync([outfile], { cwd: parity, env });
      expect(run.exitCode, run.stderr.toString()).toBe(0);
      const bun = JSON.parse(run.stdout.toString().trim()) as { read: string[]; winner: string | null };
      const ours = projectEnvFiles(nodeEnv);
      expect([...bun.read].sort(), `NODE_ENV=${nodeEnv}`).toEqual([...ours].sort());
      expect(bun.winner, `NODE_ENV=${nodeEnv}`).toBe(ours[0]);
    }
  }, 60_000);
});
