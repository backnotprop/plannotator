/**
 * The heavy run (.github/workflows/heavy.yml): its verdict, and the gate a
 * release puts on it.
 *
 *   bun run scripts/ci-heavy.ts summary   # heavy.yml's heavy-ci job
 *   bun run scripts/ci-heavy.ts gate      # did a heavy run pass on this commit?
 *
 * `summary`: passes when every suite the run called succeeded. Otherwise it
 * fails, and its job summary names the first failing job (the suites in
 * heavy.yml's order, then the failed job inside it, `<suite> / <job>`) and, on
 * main, main's first-parent commits since the last green heavy run (at most
 * RANGE_LIMIT of them, with the count): the range the breaking merge is in.
 *
 * `gate`: passes when a heavy run passed on this commit (GITHUB_SHA peeled to
 * its commit): a run on main, scheduled or by hand, or a run dispatched by
 * hand on the release tag itself (`gh workflow run heavy.yml --ref vX.Y.Z`;
 * once main has moved past the tagged commit, that is the only way to get a
 * heavy run on it). A run counts only when its `Heavy CI (all green)` job
 * succeeded in its latest attempt: a cancelled run, a scheduled run that
 * skipped, and a run on any other branch never count. While a heavy run on
 * the commit is still going, it waits for it (HEAVY_GATE_WAIT_MINUTES, 60 by
 * default) instead of failing at once.
 *
 * scripts/ci-heavy.test.ts checks both decisions.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** heavy.yml's one check; a run counts as a heavy run only when it succeeded. */
export const HEAVY_GATE = 'Heavy CI (all green)';
/** The events of heavy runs on main. */
export const HEAVY_EVENTS = ['schedule', 'workflow_dispatch'];
/** The most commits the red summary lists. */
export const RANGE_LIMIT = 200;

export type Run = { id: number; event: string; head_branch: string; head_sha: string; status: string; conclusion: string | null; path?: string };
export type Job = { name: string; status: string; conclusion: string | null; started_at?: string | null };
export type Needs = Record<string, { result: string }>;
export type Git = (args: string[]) => { ok: boolean; out: string; err: string };

const isHeavyFile = (run: Run) => !run.path || run.path.split('@')[0] === '.github/workflows/heavy.yml';

/** A heavy run on main, or one dispatched on the release tag `tag`. */
function onGateRef(run: Run, tag?: string): boolean {
  if (run.head_branch === 'main') return HEAVY_EVENTS.includes(run.event);
  return !!tag && run.head_branch === tag && run.event === 'workflow_dispatch';
}

/** A completed heavy run (on main, or on the release tag `tag`) whose heavy-ci job passed. */
export function greenHeavy(run: Run, jobsOf: (id: number) => Job[], tag?: string): boolean {
  if (!onGateRef(run, tag) || !isHeavyFile(run)) return false;
  if (run.status !== 'completed' || run.conclusion !== 'success') return false;
  return jobsOf(run.id).some((job) => job.name === HEAVY_GATE && job.conclusion === 'success');
}

/** The release gate: the green heavy run on `sha`, or null. */
export function gateRun(runs: Run[], sha: string, jobsOf: (id: number) => Job[], tag?: string): Run | null {
  return runs.find((run) => run.head_sha === sha && greenHeavy(run, jobsOf, tag)) ?? null;
}

/** The gate's answer now: a green run, a run still going that may turn green, or neither. */
export function gateVerdict(runs: Run[], sha: string, jobsOf: (id: number) => Job[], tag?: string): { green: Run } | { going: Run } | { none: true } {
  const green = gateRun(runs, sha, jobsOf, tag);
  if (green) return { green };
  const going = runs.find((run) => run.head_sha === sha && onGateRef(run, tag) && isHeavyFile(run) && run.status !== 'completed');
  return going ? { going } : { none: true };
}

/** The newest green heavy run on main older than this one, or null. */
export function lastGreenHeavy(runs: Run[], selfId: number, jobsOf: (id: number) => Job[]): Run | null {
  return runs.find((run) => run.id < selfId && run.head_branch === 'main' && greenHeavy(run, jobsOf)) ?? null;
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

/**
 * The red summary's commit list: main's first-parent commits after `green`
 * up to HEAD, newest first, at most RANGE_LIMIT with the count. A git failure
 * says so; it never reads as "no commits".
 */
export function rangeLines(green: Run, git: Git): string[] {
  const from = green.head_sha;
  const where = `the last green heavy run (run ${green.id}, ${from.slice(0, 9)})`;
  const count = git(['rev-list', '--count', '--first-parent', `${from}..HEAD`]);
  const log = count.ok ? git(['log', '--first-parent', `-n${RANGE_LIMIT}`, '--format=- %h %s', `${from}..HEAD`]) : count;
  const n = Number(count.out.trim());
  if (!count.ok || !log.ok || !Number.isInteger(n)) {
    return [`The commits since ${where} could not be listed (git: ${(log.err || count.err).trim().split('\n')[0] || 'no output'}). Run \`git log --first-parent ${from.slice(0, 9)}..${(process.env.GITHUB_SHA ?? 'HEAD').slice(0, 9)}\` to see them.`];
  }
  if (n === 0) return [`No commits since ${where}: this run tested the same commit, so no merge is to blame. Re-run the failed jobs to tell a flaky test from a cause outside the code.`];
  const lines = log.out.trim().split('\n').filter(Boolean);
  if (n > lines.length) lines.push(`- … and ${n - lines.length} older commits`);
  return [`${n} commit${n === 1 ? '' : 's'} on main since ${where}; the merge that broke it is among them:`, '', ...lines];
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

const git: Git = (args) => {
  const r = Bun.spawnSync(['git', ...args]);
  return { ok: r.exitCode === 0, out: r.stdout.toString(), err: r.stderr.toString() };
};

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
      lines.push('', ...(green ? rangeLines(green, git) : ['No green heavy run on main in the last 50 to compare with.']));
    } catch (e) {
      lines.push('', `(The last green heavy run could not be read: ${(e as Error).message}.)`);
    }
  }
  write(lines);
  console.log(`::error title=Heavy run red::${failed.join(', ')} failed; see this job's summary for the first failing job and the commits since the last green heavy run.`);
  return 1;
}

/** The commit to gate: GITHUB_SHA peeled to a commit (an annotated tag's object is not the commit). */
function gateSha(): string {
  const sha = process.env.GITHUB_SHA ?? '';
  const peeled = git(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`]);
  return peeled.ok && peeled.out.trim() ? peeled.out.trim() : sha;
}

async function gate(): Promise<number> {
  const sha = gateSha();
  const tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined;
  const waitMinutes = Number(process.env.HEAVY_GATE_WAIT_MINUTES ?? 60);
  const deadline = Date.now() + (Number.isFinite(waitMinutes) ? waitMinutes : 60) * 60_000;
  const rerun = `gh workflow run heavy.yml --ref ${tag ?? '<the tag>'}`;
  for (;;) {
    let verdict: ReturnType<typeof gateVerdict>;
    try {
      verdict = gateVerdict(heavyRuns(`head_sha=${sha}&per_page=50`), sha, jobsFetcher(), tag);
    } catch (e) {
      write([`The heavy runs could not be read (${(e as Error).message}): the release does not publish. Re-run this job.`]);
      return 1;
    }
    if ('green' in verdict) {
      write([`Heavy run ${verdict.green.id} (${verdict.green.event} on ${verdict.green.head_branch}) passed on ${sha.slice(0, 9)}: the release may publish.`]);
      return 0;
    }
    if ('going' in verdict && Date.now() < deadline) {
      console.log(`Heavy run ${verdict.going.id} on ${sha.slice(0, 9)} is ${verdict.going.status}; checking again in a minute.`);
      await Bun.sleep(60_000);
      continue;
    }
    write([
      'going' in verdict
        ? `Heavy run ${verdict.going.id} on ${sha.slice(0, 9)}, the tagged commit, has not finished after ${waitMinutes} minutes: the release does not publish yet. When its \`${HEAVY_GATE}\` check has passed, choose "Re-run failed jobs" on this release run.`
        : `No heavy run passed on ${sha.slice(0, 9)}, the tagged commit: the release does not publish.`,
      ...('going' in verdict ? [] : [`Start one on the tag (\`${rerun}\`). When its \`${HEAVY_GATE}\` check has passed, choose "Re-run failed jobs" on this release run.`]),
    ]);
    return 1;
  }
}

if (import.meta.main) {
  const cmd = process.argv[2];
  if (cmd === 'summary') process.exit(summary());
  else if (cmd === 'gate') process.exit(await gate());
  else {
    console.error('usage: bun run scripts/ci-heavy.ts summary | gate');
    process.exit(2);
  }
}
