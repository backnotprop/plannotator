/**
 * One shard of the Inbox window e2e (.github/workflows/inbox-e2e.yml).
 *
 *   bun run scripts/ci-e2e-shard.ts <k>     # k = 1..E2E_SHARDS
 *
 * The Playwright specs ran as one job with one worker, about 67 min. They now
 * run as E2E_SHARDS jobs, each with one worker, as before: a shard is a set of
 * whole spec files. Playwright's own --shard splits by test count, and the
 * specs' times differ too much for that (one shard would take 17 min), so the
 * files are spread by their measured time instead (tests/e2e/shard-times.json,
 * seconds per spec from a CI run): longest first, each into the shard with the
 * least time so far. A spec with no time yet counts as the median, so a new
 * spec always runs somewhere, and shard 1's log names it in a notice (a
 * missing time is never a failure). Shard 1 also runs the update specs on the
 * release-numbered binary, so it starts with that time already counted.
 *
 * On a PR the plan job may leave out specs that passed in an earlier run of
 * the same change (scripts/ci-e2e-reuse.ts). Its plan (E2E_PLAN, a JSON file)
 * then gives the specs that remain and how many shards share them; with no
 * plan, or a full one, every spec runs over E2E_SHARDS shards as above. Each
 * shard also writes Playwright's JSON report (E2E_REPORT), from which the
 * workflow records the specs it passed for the next run.
 *
 *   bun run scripts/ci-e2e-shard.ts smoke   # the PR smoke (browser-smoke.yml)
 *
 * `smoke` runs SMOKE_SPECS only, the Inbox's core paths, in one job of about
 * five minutes (browser-smoke.yml); both it and the whole suite run in the
 * heavy run (heavy.yml), on main every 3 hours and before a release.
 *
 * scripts/ci-e2e-shard.test.ts checks that the shards together are every spec,
 * each once, that the workflow's matrix runs every shard, and that the smoke
 * specs exist and the smoke workflow runs them.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const repoRoot = resolve(import.meta.dir, '..');
export const E2E_SHARDS = 16;
export const E2E_CONFIG = 'tests/e2e/playwright.config.ts';
/** Seconds shard 1 spends on the release-numbered binary's update specs. */
export const SHARD_1_EXTRA_S = 90;

/**
 * The PR smoke: whole spec files, about 75 s together, that walk the Inbox's
 * core paths on the compiled binary. inbox.spec.ts: agents' threads land in the
 * list, a row opens the thread, picks and words go out with Send and the agent
 * reads them, Settings opens and saves. inbox-message-comments.spec.ts: a
 * comment on words in an agent's message, sent and read back by the agent.
 * Whole files, not single tests: both are serial specs whose tests build on
 * each other.
 */
// PROOF BRANCH ONLY (PR #5283): the throwaway retry proof. Never merge.
export const SMOKE_SPECS = ['tests/e2e/zz-retry-proof.spec.ts'];

/** Every spec Playwright's testMatch can find, relative to the repo root, sorted. */
export function specFiles(): string[] {
  return [...new Bun.Glob('tests/e2e/**/*.spec.ts').scanSync({ cwd: repoRoot })].map((f) => f.replaceAll('\\', '/')).sort();
}

/** Measured seconds per spec, by file name. */
export function specTimes(): Record<string, number> {
  return JSON.parse(readFileSync(join(repoRoot, 'tests/e2e/shard-times.json'), 'utf8')) as Record<string, number>;
}

/**
 * The specs with no measured time (each counted as the median). Not a failure: shard 1 names them in a notice, so a
 * spec merged without a time never turns main red; an entry for a spec that is gone is never read.
 */
export function untimedSpecs(files = specFiles(), times = specTimes()): string[] {
  return files.filter((file) => times[file.split('/').pop()!] === undefined);
}

/** The spec files of each shard (index 0 is shard 1). */
export function shards(files = specFiles(), times = specTimes(), n = E2E_SHARDS): string[][] {
  const timeOf = (file: string): number | undefined => times[file.split('/').pop()!];
  // The median of these files' own times: an entry for a spec that is gone is never read.
  const known = files.map(timeOf).filter((t): t is number => t !== undefined).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 1;
  const weight = (file: string) => timeOf(file) ?? median;
  const ordered = [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
  const load = Array.from({ length: n }, (_, i) => (i === 0 ? SHARD_1_EXTRA_S : 0));
  const out: string[][] = Array.from({ length: n }, () => []);
  for (const file of ordered) {
    const k = load.indexOf(Math.min(...load));
    out[k].push(file);
    load[k] += weight(file);
  }
  return out.map((list) => list.sort());
}

/** The specs of shard k (1-based) and the shard count, from the reuse plan when it leaves specs out. */
export function shardOf(k: number, plan: { count: number; specs: string[] | null } | null): { count: number; files: string[] } {
  if (!plan || plan.specs === null) return { count: E2E_SHARDS, files: shards()[k - 1] ?? [] };
  return { count: plan.count, files: shards(plan.specs, specTimes(), plan.count)[k - 1] ?? [] };
}

/** A Playwright file filter that matches this one file only. */
export function fileFilter(file: string): string {
  return `${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`;
}

/**
 * How many times the full run's shards and Browser smoke run a failed test again (the owner, 2026-12-15: "Yes, retry
 * once"). Only they pass it: playwright.config.ts keeps 0, so a local run, the PR slice (which retries a failed spec
 * file itself) and the hunt's probes (scripts/ci-e2e-main.ts) see the raw result. A test that passes on its retry is
 * listed as flaky (scripts/e2e-flaky.ts). A serial spec is retried from its first test, in a fresh worker.
 */
export const CI_RETRIES = 1;

/** Playwright's arguments for these spec files, with the JSON report the workflow reads. */
export function playwrightArgs(files: string[], passWithNoTests: boolean, retries: number): string[] {
  const noTests = passWithNoTests ? ['--pass-with-no-tests'] : [];
  return ['bunx', 'playwright', 'test', '-c', E2E_CONFIG, '--reporter=list,json', `--retries=${retries}`, ...noTests, ...files.map(fileFilter)];
}

/** Runs Playwright on these spec files, with the JSON report the workflow reads. Returns its exit code. Also the PR slice's runner (scripts/e2e-slice.ts). */
export function runSpecs(files: string[], passWithNoTests: boolean, reportPath?: string, retries = 0): number {
  const report = resolve(reportPath ?? process.env.E2E_REPORT ?? join(repoRoot, '.local/e2e-report/report.json'));
  const child = Bun.spawnSync(playwrightArgs(files, passWithNoTests, retries), {
    cwd: repoRoot,
    env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: report },
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  return child.exitCode ?? 1;
}

if (import.meta.main && process.argv[2] === 'smoke') {
  console.log(`e2e smoke: ${SMOKE_SPECS.length} specs\n  ${SMOKE_SPECS.join('\n  ')}`);
  process.exit(runSpecs(SMOKE_SPECS, false, undefined, CI_RETRIES));
} else if (import.meta.main) {
  const planFile = process.env.E2E_PLAN;
  // A missing plan would mean the 16-shard split on a smaller matrix, which drops specs: fail instead.
  if (planFile && !existsSync(planFile)) {
    console.error(`e2e shard: no plan at ${planFile}`);
    process.exit(2);
  }
  const plan = planFile ? (JSON.parse(readFileSync(planFile, 'utf8')) as { count: number; specs: string[] | null }) : null;
  const k = Number(process.argv[2]);
  const count = plan?.specs ? plan.count : E2E_SHARDS;
  if (!Number.isInteger(k) || k < 1 || k > count) {
    console.error(`usage: bun run scripts/ci-e2e-shard.ts <1..${count}> | smoke`);
    process.exit(2);
  }
  const { files } = shardOf(k, plan);
  console.log(`e2e shard ${k}/${count}: ${files.length} specs\n  ${files.join('\n  ')}`);
  const untimed = k === 1 ? untimedSpecs() : [];
  if (untimed.length) {
    const names = untimed.map((f) => f.split('/').pop()).join(', ');
    console.log(`::notice title=Specs with no measured time::${names}: each counted as the median; add its seconds to tests/e2e/shard-times.json`);
  }
  // No file filter would run every spec: a shard the plan left empty runs nothing.
  if (files.length === 0) process.exit(0);
  // A planned shard may hold only specs whose every test is quarantined in CI.
  process.exit(runSpecs(files, Boolean(plan?.specs), undefined, CI_RETRIES));
}
