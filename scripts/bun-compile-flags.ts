/**
 * The flags every `bun build --compile` of a Plannotator binary carries, so
 * the binary takes its settings only from the real environment and its own
 * code. Without them a compiled Bun binary reads `.env`, `.env.local`,
 * `.env.<NODE_ENV>` and `bunfig.toml` from the folder it starts in, and
 * Plannotator starts in project folders. The tsconfig.json and package.json
 * switches are off by default on Bun 1.4; they are spelled out so a change of
 * default cannot turn them on.
 *
 * Each compile site spells the flags out right after `--compile` (workflows,
 * scripts, tests, package.json, docs). tests/compile-no-autoload-guard.test.ts
 * fails on a site that lacks one, and tests/compile-no-autoload.test.ts
 * compiles a probe to show they work on the Bun in use.
 */
export const COMPILE_NO_AUTOLOAD_FLAGS = [
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-bunfig",
  "--no-compile-autoload-tsconfig",
  "--no-compile-autoload-package-json",
] as const;
