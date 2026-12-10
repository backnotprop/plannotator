/**
 * The heavy run (.github/workflows/heavy.yml): its verdict, and the release's
 * gate on it.
 *
 *   bun run scripts/ci-heavy.ts summary   # heavy.yml's heavy-ci job
 *   bun run scripts/ci-heavy.ts gate      # release.yml's heavy-gate job
 *
 * `summary`: passes when every suite the run called succeeded. Otherwise it
 * fails, and its job summary names the first failing job (the suites in
 * heavy.yml's order, then the failed job inside it) and main's first-parent
 * commits since the last green heavy run: the range the breaking merge is in.
 *
 * `gate`: passes when a heavy run on main passed on this commit (GITHUB_SHA,
 * the tag's commit). A heavy run counts only when its heavy-ci job succeeded:
 * a scheduled run that skipped (main's head already had one) succeeds with
 * that job skipped.
 *
 * scripts/ci-heavy.test.ts checks both decisions.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** heavy.yml's one check; a run counts as a heavy run only when it succeeded. */
export const HEAVY_GATE = 'Heavy CI (all green)';
/** The events of heavy runs on main. */
export const HEAVY_EVENTS = ['schedule', 'workflow_dispatch'];

export type Run = { id: number; event: string; head_branch: string; head_sha: string; status: string; conclusion: string | null; path?: string };
export type Job = { name: string; status: string; conclusion: string | null; started_at?: string | null };
export type Needs = Record<string, { result: string }>;

/** A completed heavy run on main whose heavy-ci job passed. */
export function greenHeavy(run: Run, jobsOf: (id: number) => Job[]): boolean {
  if (run.head_branch !== 'main' || !HEAVY_EVENTS.includes(run.event)) return false;
  if (run.status !== 'completed' || run.conclusion !== 'success') return false;
  if (run.path && run.path.split('@')[0] !== '.github/workflows/heavy.yml') return false;
  return jobsOf(run.id).some((job) => job.name === HEAVY_GATE && job.conclusion === 'success');
}

/** The release gate: the green heavy run on `sha`, or null. */
export function gateRun(runs: Run[], sha: string, jobsOf: (id: number) => Job[]): Run | null {
  return runs.find((run) => run.head_sha === sha && greenHeavy(run, jobsOf)) ?? null;
}

/** The newest green heavy run on main older than this one, or null. */
export function lastGreenHeavy(runs: Run[], selfId: number, jobsOf: (id: number) => Job[]): Run | null {
  return runs.find((run) => run.id < selfId && greenHeavy(run, jobsOf)) ?? null;
}

/** The suites that did not succeed, in heavy.yml's order (the head job is not a suite). */
export function failedSuites(needs: Needs, order: string[]): string[] {
  const ids = [...order.filter((id) => id in needs), ...Object.keys(needs).filter((id) => !order.includes(id))];
  return ids.filter((id) => id !== 'head' && needs[id]!.result !== 'success');
}

/** The first failed job inside the run, by start time ("Test / Unit tests (unit-3)"), or null. */
export function firstFailedJob(jobs: Job[]): string | null {
  const failed = jobs.filter((job) => job.conclusion === 'failure' || job.conclusion === 'timed_out');
  failed.sort((a, b) => String(a.started_at ?? '').localeCompare(String(b.started_at ?? '')));
  return failed[0]?.name ?? null;
}

/** The suites' order in heavy.yml (its jobs, the head and heavy-ci jobs left out). */
export function suiteOrder(yaml: string): string[] {
  const wf = Bun.YAML.parse(yaml) as { jobs: Record<string, unknown> };
  return Object.keys(wf.jobs).filter((id) => id !== 'head' && id !== 'heavy-ci');
}

function api(path: string): unknown {
  const env = process.env;
  const r = Bun.spawnSync(['gh', 'api', `repos/${env.GITHUB_REPOSITORY}/${path}`], { env });
  if (r.exitCode !== 0) throw new Error(`gh api ${path.split('?')[0]}: ${r.stderr.toString().trim().split('\n')[0]}`);
  return JSON.parse(r.stdout.toString());
}

function jobsFetcher(): (id: number) => Job[] {
  const cache = new Map<number, Job[]>();
  return (id) => {
    if (!cache.has(id)) cache.set(id, (api(`actions/runs/${id}/jobs?filter=latest&per_page=100`) as { jobs: Job[] }).jobs);
    return cache.get(id)!;
  };
}

const heavyRuns = (query: string) => (api(`actions/workflows/heavy.yml/runs?${query}`) as { workflow_runs: Run[] }).workflow_runs;

function write(lines: string[]): void {
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

function summary(): number {
  const needs = JSON.parse(process.env.NEEDS ?? '{}') as Needs;
  const order = suiteOrder(readFileSync(join(import.meta.dir, '..', '.github/workflows/heavy.yml'), 'utf8'));
  const failed = failedSuites(needs, order);
  if (!failed.length) {
    write([`### Heavy run: all green`, '', `Every suite passed on ${(process.env.GITHUB_SHA ?? '').slice(0, 9)}.`]);
    return 0;
  }
  const lines = ['### Heavy run: RED', '', `Failed: ${failed.map((id) => `${id} (${needs[id]!.result})`).join(', ')}.`];
  const selfId = Number(process.env.GITHUB_RUN_ID);
  try {
    const first = firstFailedJob(jobsFetcher()(selfId));
    if (first) lines.push(`First failing job: **${first}**.`);
  } catch (e) {
    lines.push(`(The failing jobs could not be listed: ${(e as Error).message}.)`);
  }
  if (process.env.GITHUB_REF === 'refs/heads/main') {
    try {
      const green = lastGreenHeavy(heavyRuns('branch=main&status=success&per_page=50'), selfId, jobsFetcher());
      if (!green) lines.push('', 'No green heavy run on main in the last 50 to compare with.');
      else {
        const log = Bun.spawnSync(['git', 'log', '--first-parent', '--format=- %h %s', `${green.head_sha}..HEAD`]).stdout.toString().trim();
        lines.push('', `Commits on main since the last green heavy run (run ${green.id}, ${green.head_sha.slice(0, 9)}); the merge that broke it is among them:`, '', log || '- (none: the same commit; a flaky or outside failure?)');
      }
    } catch (e) {
      lines.push('', `(The last green heavy run could not be read: ${(e as Error).message}.)`);
    }
  }
  write(lines);
  console.log(`::error title=Heavy run red::${failed.join(', ')} failed; see this job's summary for the first failing job and the commits since the last green heavy run.`);
  return 1;
}

function gate(): number {
  const sha = process.env.GITHUB_SHA ?? '';
  try {
    const run = gateRun(heavyRuns(`head_sha=${sha}&status=success&per_page=50`), sha, jobsFetcher());
    if (run) {
      write([`Heavy run ${run.id} (${run.event}) passed on ${sha.slice(0, 9)}: the release may publish.`]);
      return 0;
    }
    write([
      `No heavy run on main passed on ${sha.slice(0, 9)}, the tagged commit: the release does not publish.`,
      'Run it on main at this commit (`gh workflow run heavy.yml --ref main`), wait for it to pass, then "Re-run failed jobs" on this release run.',
    ]);
  } catch (e) {
    write([`The heavy runs could not be read (${(e as Error).message}): the release does not publish. Re-run this job.`]);
  }
  return 1;
}

if (import.meta.main) {
  const cmd = process.argv[2];
  if (cmd === 'summary') process.exit(summary());
  else if (cmd === 'gate') process.exit(gate());
  else {
    console.error('usage: bun run scripts/ci-heavy.ts summary | gate');
    process.exit(2);
  }
}
