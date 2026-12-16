/**
 * The heavy run (.github/workflows/heavy.yml): its verdict, and the gate a
 * release puts on it.
 *
 *   bun run scripts/ci-heavy.ts summary   # heavy.yml's heavy-ci job
 *   bun run scripts/ci-heavy.ts gate      # did a heavy run pass on this commit?
 *   bun run scripts/ci-heavy.ts pick      # heavy.yml's pick job: the suites a partial run runs
 *
 * A partial run (heavy.yml dispatched with `lanes`) runs only the suites of
 * the named jobs. Its pick job runs (it skips in a full run), its summary job
 * is named for a partial run, and it never counts as a green heavy run: not
 * here, not for the 3-hourly skip, not for release-test reuse.
 *
 * `summary`: passes when every suite the run called succeeded, no job in
 * the run skipped beyond EXPECTED_SKIPS (a suite whose jobs all skipped still
 * reports success to its caller) and the job's FLAKY_STEP passed (no browser
 * test flaky twice in a row: scripts/e2e-flaky.ts). Otherwise it
 * fails, and its job summary names the first failing job (the suites in
 * heavy.yml's order, then the failed job inside it, `<suite> / <job>`) and, on
 * main, main's first-parent commits since the last green heavy run (at most
 * RANGE_LIMIT of them, with the count): the range the breaking merge is in.
 * When the browser suite failed on main it also names the run that will hunt
 * that merge (e2e-blame.yml, started when this run ends: never waited for).
 *
 * `gate`: passes when a heavy run passed on this commit (GITHUB_SHA peeled to
 * its commit): a run on main, scheduled or by hand, or a run dispatched by
 * hand on the release tag itself (`gh workflow run heavy.yml --ref vX.Y.Z`;
 * once main has moved past the tagged commit, that is the only way to get a
 * heavy run on it). A run counts only when its `Heavy CI (all green)` job
 * succeeded in its latest attempt: a cancelled run, a scheduled run that
 * skipped, and a run on any other branch never count. While a heavy run on
 * the commit is still going, it waits for it (HEAVY_GATE_WAIT_MINUTES, 60 by
 * default, checking every 5 minutes) instead of failing at once. Without one it also passes on its
 * second rule: a full run on an earlier commit red in one lane, a test-only
 * diff since, and that lane's suite re-run green on this commit
 * (scripts/release-gate-rerun.ts).
 *
 * scripts/ci-heavy.test.ts checks both decisions.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** heavy.yml's one check; a run counts as a heavy run only when it succeeded. */
export const HEAVY_GATE = 'Heavy CI (all green)';
/**
 * The step of the heavy-ci job that fails when a browser test was flaky (failed, then passed on its retry) in this run
 * and in the previous full heavy run on main (scripts/e2e-flaky.ts). It turns only the heavy-ci job red, so the
 * release gate's test-only fix rule reads it by this name (scripts/release-gate-rerun.ts).
 */
export const FLAKY_STEP = 'No browser test flaky twice in a row';
/** The events of heavy runs on main. */
export const HEAVY_EVENTS = ['schedule', 'workflow_dispatch'];
/** The most commits the red summary lists. */
export const RANGE_LIMIT = 200;
/** How many passed heavy runs on main the red summary reads, newest first, for the last green one (skipped scheduled runs are among them: 8 a day on an idle main). */
export const GREEN_LOOKBACK = 300;

export type Run = {
  id: number;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  path?: string;
  display_title?: string;
  repository?: { full_name: string };
  head_repository?: { full_name: string };
};
export type Job = { name: string; status: string; conclusion: string | null; started_at?: string | null; steps?: { name: string; conclusion: string | null }[] };
export type Needs = Record<string, { result: string; outputs?: Record<string, string> }>;
export type Git = (args: string[]) => { ok: boolean; out: string; err: string };

const isHeavyFile = (run: Run) => !run.path || run.path.split('@')[0] === '.github/workflows/heavy.yml';

/** A heavy run on main, or one dispatched on the release tag `tag`. */
function onGateRef(run: Run, tag?: string): boolean {
  if (run.head_branch === 'main') return HEAVY_EVENTS.includes(run.event);
  return !!tag && run.head_branch === tag && run.event === 'workflow_dispatch';
}

/** heavy.yml's pick job: it runs only in a partial run (`lanes` given). */
export const PICK_JOB = 'Heavy (partial run: which suites?)';

/** A partial run: its pick job passed (in a full run it skips; runs from before it have none). Until it has, a run counts as full: a just-started full run is waited for, never taken for a partial one. */
export const isPartial = (jobs: Job[]) => jobs.some((job) => job.name === PICK_JOB && job.conclusion === 'success');

/** How heavy.yml's run-name titles a partial run. The title is set when the run is created, before its pick job ends. */
export const PARTIAL_TITLE = 'Heavy (partial: ';
/** A run dispatched as a partial run, known from its title from the start. */
export const titledPartial = (run: { event: string; display_title?: string }) => run.event === 'workflow_dispatch' && (run.display_title ?? '').startsWith(PARTIAL_TITLE);

/** A completed full heavy run (on main, or on the release tag `tag`) whose heavy-ci job passed. */
export function greenHeavy(run: Run, jobsOf: (id: number) => Job[], tag?: string): boolean {
  if (!onGateRef(run, tag) || !isHeavyFile(run)) return false;
  if (run.status !== 'completed' || run.conclusion !== 'success') return false;
  const jobs = jobsOf(run.id);
  return !isPartial(jobs) && jobs.some((job) => job.name === HEAVY_GATE && job.conclusion === 'success');
}

/** The release gate: the green heavy run on `sha`, or null. */
export function gateRun(runs: Run[], sha: string, jobsOf: (id: number) => Job[], tag?: string): Run | null {
  return runs.find((run) => run.head_sha === sha && greenHeavy(run, jobsOf, tag)) ?? null;
}

/** The gate's answer now: a green run, a run still going that may turn green (a partial run never does), or neither. */
export function gateVerdict(runs: Run[], sha: string, jobsOf: (id: number) => Job[], tag?: string): { green: Run } | { going: Run } | { none: true } {
  const green = gateRun(runs, sha, jobsOf, tag);
  if (green) return { green };
  const going = runs.find((run) => run.head_sha === sha && onGateRef(run, tag) && isHeavyFile(run) && run.status !== 'completed' && !isPartial(jobsOf(run.id)));
  return going ? { going } : { none: true };
}

/** The newest green heavy run on main older than this one, or null. */
export function lastGreenHeavy(runs: Run[], selfId: number, jobsOf: (id: number) => Job[]): Run | null {
  return runs.find((run) => run.id < selfId && run.head_branch === 'main' && greenHeavy(run, jobsOf)) ?? null;
}

/** The newest green heavy run on main older than `selfId`, read page by page (100 a page) up to GREEN_LOOKBACK runs, and how many were read. */
export function findLastGreen(page: (n: number) => Run[], selfId: number, jobsOf: (id: number) => Job[]): { green: Run | null; read: number } {
  let read = 0;
  for (let n = 1; read < GREEN_LOOKBACK; n++) {
    const runs = page(n);
    read += runs.length;
    const green = lastGreenHeavy(runs, selfId, jobsOf);
    if (green) return { green, read };
    if (runs.length < 100) break;
  }
  return { green: null, read };
}

/**
 * The suites that did not succeed, in heavy.yml's order (the head job is not a
 * suite). A suite heavy.yml calls that is missing from heavy-ci's `needs` is
 * one the verdict never saw, so it counts as failed (`resultOf` says
 * `missing`): a suite added without its line in `needs` cannot pass silently.
 */
export function failedSuites(needs: Needs, order: string[]): string[] {
  const ids = [...order, ...Object.keys(needs).filter((id) => !order.includes(id))];
  return ids.filter((id) => !NOT_SUITES.includes(id) && resultOf(needs, id) !== 'success');
}

/** heavy.yml's jobs that are not suites. */
const NOT_SUITES = ['head', 'pick', 'apps', 'heavy-ci'];

/** A suite's result in `needs`, or `missing` when heavy-ci does not need it. */
export const resultOf = (needs: Needs, id: string): string => needs[id]?.result ?? 'missing';

/**
 * The e2e blame job as heavy runs from before it moved to e2e-blame.yml show
 * it (it ran there only when a shard failed). The gate still reads such runs.
 */
export const OLD_BLAME_JOB = 'Inbox window e2e / Inbox window (which merge turned main red?)';

/**
 * The jobs a heavy run skips by design: the head check (it runs only in a
 * scheduled run), the pick job (only in a partial run) and, in older runs,
 * the e2e blame. Any other skipped job means a suite's gate or plan left work
 * out, which its suite still reports as `success`: the verdict counts that as
 * red.
 */
export const EXPECTED_SKIPS = ["Heavy (has main's head had a heavy run?)", PICK_JOB, OLD_BLAME_JOB];

/** How e2e-blame.yml titles its run for heavy run <id>; a red summary names it. */
export const HUNT_TITLE = 'Inbox window e2e blame: heavy run ';

/** A browser suite shard job's name, as inbox-e2e.yml names it, or with the heavy run's prefix (`Inbox window e2e / ...`). */
export const SHARD_JOB = 'Inbox window (Playwright against the compiled binary, ';
export const isShardJob = (name: string) => name.startsWith(SHARD_JOB) || name.includes(` / ${SHARD_JOB}`);
/** The run's browser suite failed: a shard failed or timed out (not its build or plan job: then there is nothing to hunt). */
export const e2eFailed = (jobs: Job[]) => jobs.some((job) => isShardJob(job.name) && (job.conclusion === 'failure' || job.conclusion === 'timed_out'));

/** On main, when a browser suite shard failed (`jobs`: this run's): where the hunt for the merge that turned it red will appear. */
export function huntLines(needs: Needs, jobs: Job[]): string[] {
  if (process.env.GITHUB_REF !== 'refs/heads/main' || resultOf(needs, 'inbox-e2e') !== 'failure' || !e2eFailed(jobs)) return [];
  const where = `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/workflows/e2e-blame.yml`;
  return ['', `The browser suite failed: when this run ends, [Inbox window e2e blame](${where}) starts "${HUNT_TITLE}${process.env.GITHUB_RUN_ID}": its summary names the merge that turned it red, or the earlier hunt that covers this commit. Nothing here waits for it: re-run the failed jobs at any time.`];
}

/** The jobs of this run that skipped and should not have, by name. */
export function unexpectedSkips(jobs: Job[]): string[] {
  return jobs.filter((job) => job.conclusion === 'skipped' && !EXPECTED_SKIPS.includes(job.name)).map((job) => job.name);
}

/** A jobs list read page by page (the API gives at most 100 a page); `page` reads page n, from 1. Only a short page ends it (a count in the reply is not trusted); more than 20 pages throws rather than hide a job. */
export function pagedJobs(page: (n: number) => { jobs: Job[]; total_count?: number }): Job[] {
  const all: Job[] = [];
  for (let n = 1; n <= 20; n++) {
    const body = page(n);
    all.push(...body.jobs);
    if (body.jobs.length < 100) return all;
  }
  throw new Error('a run has more than 2000 jobs, too many to read');
}

/** The first failed job inside the run, by start time ("Test / Unit tests (unit-3)"), or null. */
export function firstFailedJob(jobs: Job[]): string | null {
  const failed = jobs.filter((job) => job.conclusion === 'failure' || job.conclusion === 'timed_out');
  failed.sort((a, b) => String(a.started_at ?? '').localeCompare(String(b.started_at ?? '')));
  return failed[0]?.name ?? null;
}

/** The suites' order in heavy.yml (its jobs, the head, pick and heavy-ci jobs left out). */
export function suiteOrder(yaml: string): string[] {
  const wf = Bun.YAML.parse(yaml) as { jobs: Record<string, unknown> };
  return Object.keys(wf.jobs).filter((id) => !NOT_SUITES.includes(id));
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
    if (!cache.has(id)) cache.set(id, pagedJobs((n) => api(`actions/runs/${id}/jobs?filter=latest&per_page=100&page=${n}`) as { jobs: Job[]; total_count?: number }));
    return cache.get(id)!;
  };
}

/** One page of heavy runs; `total_count` counts every run the query matches. */
export type RunPage = { workflow_runs: Run[]; total_count?: number };
const heavyRuns = (query: string) => api(`actions/workflows/heavy.yml/runs?${query}`) as RunPage;

const git: Git = (args) => {
  const r = Bun.spawnSync(['git', ...args]);
  return { ok: r.exitCode === 0, out: r.stdout.toString(), err: r.stderr.toString() };
};

function write(lines: string[]): void {
  console.log(lines.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

const heavyYaml = () => readFileSync(join(import.meta.dir, '..', '.github/workflows/heavy.yml'), 'utf8');

/** The run's flaky step (FLAKY_STEP) failed: a test flaky twice in a row (its `verdict` output), or the step broke before it could judge. */
const flakyRed = () => process.env.FLAKY_OUTCOME === 'failure';
const flakyRedLine = () =>
  process.env.FLAKY_VERDICT === 'twice'
    ? `A browser test was flaky (passed only on its retry) in this run and in the previous full heavy run on main: see "Flaky: passed on the second try" above (${FLAKY_STEP}).`
    : `The flaky tests could not be judged: the step ${FLAKY_STEP} failed before a verdict (see its log). Re-run this job.`;

/** A partial run's verdict: did every suite it ran pass, with no job skipped beyond the expected ones? Never a full green run. */
async function partialSummary(needs: Needs): Promise<number> {
  const { suitesOf } = await import('./release-gate-rerun');
  const suites = suitesOf(heavyYaml());
  let picked: string[] = [];
  try {
    picked = needs.pick?.result === 'success' ? (JSON.parse(needs.pick.outputs?.suites ?? '[]') as string[]) : [];
  } catch {}
  const ran = suites.filter((s) => picked.includes(s.id));
  const names = ran.map((s) => s.name).join(', ');
  const note = 'A partial run never counts as a full green heavy run. A release takes it only as the re-run of the one failed lane\'s suite of a red full run after a commit that changed only test files (scripts/release-gate-rerun.ts).';
  if (!ran.length) {
    write(['### Partial heavy run: nothing ran', '', 'The `lanes` input named no suite of heavy.yml; the pick job says which name.', '', note]);
    return 1;
  }
  const failed = ran.filter((s) => resultOf(needs, s.id) !== 'success').map((s) => `${s.name} (${resultOf(needs, s.id)})`);
  let skipped: string[];
  let jobs: Job[];
  try {
    jobs = jobsFetcher()(Number(process.env.GITHUB_RUN_ID));
    skipped = unexpectedSkips(jobs).filter((name) => ran.some((s) => name === s.name || name.startsWith(`${s.name} / `)));
  } catch (e) {
    write([`### Partial heavy run (${names}): not proven`, '', `This run's jobs could not be read (${(e as Error).message}). Re-run this job.`, '', note]);
    return 1;
  }
  if (!failed.length && !skipped.length && flakyRed()) {
    write([`### Partial heavy run (${names}): RED`, '', flakyRedLine(), '', note]);
    return 1;
  }
  if (!failed.length && !skipped.length) {
    write([`### Partial heavy run (${names}): green`, '', `Every job of ${names} passed on ${(process.env.GITHUB_SHA ?? '').slice(0, 9)}. No other suite ran.`, '', note]);
    return 0;
  }
  write([`### Partial heavy run (${names}): RED`, '', ...(failed.length ? [`Failed: ${failed.join(', ')}.`] : []), ...(skipped.length ? [`Skipped, so their tests did not run: ${skipped.join(', ')}.`] : []), ...huntLines(needs, jobs), '', note]);
  return 1;
}

async function summary(): Promise<number> {
  const needs = JSON.parse(process.env.NEEDS ?? '{}') as Needs;
  if (process.env.LANES?.trim()) return partialSummary(needs);
  const order = suiteOrder(heavyYaml());
  const failed = failedSuites(needs, order);
  const selfId = Number(process.env.GITHUB_RUN_ID);
  if (!failed.length) {
    let skipped: string[];
    try {
      skipped = unexpectedSkips(jobsFetcher()(selfId));
    } catch (e) {
      write([`### Heavy run: not proven`, '', `Every suite reported success, but this run's jobs could not be read to check that none was skipped (${(e as Error).message}). Re-run this job.`]);
      return 1;
    }
    if (!skipped.length && !flakyRed()) {
      write([`### Heavy run: all green`, '', `Every suite passed on ${(process.env.GITHUB_SHA ?? '').slice(0, 9)}.`]);
      return 0;
    }
    if (!skipped.length) {
      write(['### Heavy run: RED', '', flakyRedLine()]);
      return 1;
    }
    write(['### Heavy run: RED', '', `Every suite reported success, but these jobs skipped, so their tests did not run: ${skipped.join(', ')}.`]);
    console.log(`::error title=Heavy run red::${skipped.length} job(s) skipped in a heavy run; see this job's summary.`);
    return 1;
  }
  const lines = ['### Heavy run: RED', '', `Failed: ${failed.map((id) => `${id} (${resultOf(needs, id)})`).join(', ')}.`, ...(flakyRed() ? [flakyRedLine()] : [])];
  let jobs: Job[] = [];
  try {
    jobs = jobsFetcher()(selfId);
    const first = firstFailedJob(jobs);
    if (first) lines.push(`First failing job: **${first}**.`);
  } catch (e) {
    lines.push(`(The failing jobs could not be listed: ${(e as Error).message}.)`);
  }
  lines.push(...huntLines(needs, jobs));
  if (process.env.GITHUB_REF === 'refs/heads/main') {
    try {
      const { green, read } = findLastGreen((page) => heavyRuns(`branch=main&status=success&per_page=100&page=${page}`).workflow_runs, selfId, jobsFetcher());
      lines.push('', ...(green ? rangeLines(green, git) : [`No earlier green heavy run on main among the ${read} passed runs read (scheduled runs that skipped do not count), so the commits that broke it cannot be narrowed: read the first failing job above.`]));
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

const repoRoot = join(import.meta.dir, '..');

/** How many pages of 100 heavy runs on one commit the gate reads, newest first. */
export const RUN_PAGES = 10;

/**
 * The gate's reads, from the API (`runs` gives a page of heavy runs for a
 * query) and the checkout of the tagged commit in `cwd` (fetched in full). A
 * commit's runs are read page by page up to RUN_PAGES, and only a short page
 * ends the list (the reply's count is not trusted): `runsOn` throws when there
 * are more (rather than hide a run), `newestRunsOn` (the first rule's, which
 * needs only a green one) gives the newest. Main's runs are read up to 3
 * pages back.
 */
export function gateReads(jobsOf: (id: number) => Job[], runs: (query: string) => RunPage = heavyRuns, cwd = repoRoot): import('./release-gate-rerun').Reads & { newestRunsOn(sha: string): Run[] } {
  const run = (args: string[], ok: number[]) => {
    const r = Bun.spawnSync(args, { cwd, stdin: 'ignore' });
    if (!ok.includes(r.exitCode)) throw new Error(`${args.slice(0, 2).join(' ')}: ${r.stderr.toString().trim().split('\n')[0] || `exit ${r.exitCode}`}`);
    return { code: r.exitCode, out: r.stdout.toString() };
  };
  const read = new Map<string, { runs: Run[]; all: boolean }>();
  const runsOf = (sha: string) => {
    if (!read.has(sha)) {
      const all: Run[] = [];
      let done = false;
      for (let n = 1; n <= RUN_PAGES && !done; n++) {
        const page = runs(`head_sha=${sha}&per_page=100&page=${n}`);
        all.push(...page.workflow_runs);
        done = page.workflow_runs.length < 100;
      }
      read.set(sha, { runs: all, all: done });
    }
    return read.get(sha)!;
  };
  return {
    newestRunsOn: (sha) => runsOf(sha).runs,
    runsOn: (sha) => {
      const got = runsOf(sha);
      if (!got.all) throw new Error(`${sha.slice(0, 9)} has more than ${RUN_PAGES * 100} heavy runs, too many to read: dispatch the full heavy run on the tag`);
      return got.runs;
    },
    mainRuns: () => {
      const all: Run[] = [];
      for (let n = 1; n <= 3; n++) {
        const page = runs(`branch=main&per_page=100&page=${n}`).workflow_runs;
        all.push(...page);
        if (page.length < 100) break;
      }
      return all;
    },
    jobsOf,
    isAncestor: (a, b) => run(['git', 'merge-base', '--is-ancestor', a, b], [0, 1]).code === 0,
    between: (a, b) => run(['git', 'rev-list', `${a}..${b}`], [0]).out.split('\n').filter(Boolean),
    changedFiles: (a, b) => run(['git', 'diff', '--name-only', '--no-renames', '-z', a, b], [0]).out.split('\0').filter(Boolean),
    referrers: (needle) => {
      const files = run(['git', 'grep', '-l', '-I', '-z', '-F', '-e', needle], [0, 1]).out.split('\0').filter(Boolean);
      return files.map((file) => ({ file, text: readFileSync(join(cwd, file), 'utf8') }));
    },
  };
}

/** How often the gate checks again while a heavy run it reads is going. Each check reads every run and job list afresh (no cache across checks, so a re-run's new attempt is never missed), about 10 to 15 API calls: every 5 minutes keeps an hour's wait far inside the token's 1000 calls an hour. */
const GATE_POLL_MINUTES = 5;

async function gate(): Promise<number> {
  const { rerunVerdict, suitesOf } = await import('./release-gate-rerun');
  const sha = gateSha();
  const tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined;
  const waitMinutes = Number(process.env.HEAVY_GATE_WAIT_MINUTES ?? 60);
  const deadline = Date.now() + (Number.isFinite(waitMinutes) ? waitMinutes : 60) * 60_000;
  const ref = tag ?? '<the tag>';
  for (;;) {
    let verdict: ReturnType<typeof gateVerdict>;
    let second: ReturnType<typeof rerunVerdict>;
    try {
      const jobsOf = jobsFetcher();
      const reads = gateReads(jobsOf);
      verdict = gateVerdict(reads.newestRunsOn(sha), sha, jobsOf, tag);
      if ('green' in verdict) {
        write([`Heavy run ${verdict.green.id} (${verdict.green.event} on ${verdict.green.head_branch}) passed on ${sha.slice(0, 9)}: the release may publish.`]);
        return 0;
      }
      second = rerunVerdict(sha, suitesOf(heavyYaml()), reads, process.env.GITHUB_REPOSITORY ?? '', tag);
    } catch (e) {
      write([`The heavy runs could not be read (${(e as Error).message}): the release does not publish. Re-run this job.`]);
      return 1;
    }
    if (second.ok) {
      write([
        `No full heavy run passed on ${sha.slice(0, 9)}, but heavy run ${second.base.id} on ${second.base.head_sha.slice(0, 9)} failed only in ${second.lane}, every change since is a test file, and heavy run ${second.proof.id} re-ran its suite green on ${sha.slice(0, 9)}: the release may publish.`,
      ]);
      return 0;
    }
    // Wait only for a full run on this commit that may still pass, or for the
    // test-only rule when a heavy run it reads is still going; any other
    // refusal is given now.
    const going = 'going' in verdict ? verdict.going : second.going;
    const on = going && `${going.head_sha.slice(0, 9)}${going.head_sha === sha ? ', the tagged commit,' : ''}`;
    if (going && Date.now() < deadline) {
      console.log(`Heavy run ${going.id} on ${on} is ${going.status}; checking again in ${GATE_POLL_MINUTES} minutes.${second.going ? '' : ` (Test-only fix rule: ${second.why}.)`}`);
      await Bun.sleep(GATE_POLL_MINUTES * 60_000);
      continue;
    }
    write([
      going
        ? `Heavy run ${going.id} on ${on} has not finished after ${waitMinutes} minutes: the release does not publish yet. When it has finished, choose "Re-run failed jobs" on this release run.`
        : `No heavy run passed on ${sha.slice(0, 9)}, the tagged commit: the release does not publish.`,
      '',
      `Test-only fix rule: ${second.why}.`,
      ...(going
        ? []
        : [
            '',
            `Start a full heavy run on the tag (\`gh workflow run heavy.yml --ref ${ref}\`), or, when an earlier full run failed in one lane only and every change since is a test file, re-run that lane's suite (\`gh workflow run heavy.yml --ref ${ref} -f lanes="<the failed job>"\`). When it has passed, choose "Re-run failed jobs" on this release run.`,
          ]),
    ]);
    return 1;
  }
}

/** heavy.yml's pick job: the suites of the jobs named in LANES, as a JSON list in the `suites` output. */
async function pick(): Promise<number> {
  const { pickSuites, suitesOf } = await import('./release-gate-rerun');
  const suites = suitesOf(heavyYaml());
  const picked = pickSuites(process.env.LANES ?? '', suites);
  if ('unknown' in picked) {
    // JSON.stringify keeps the input on one line, so it cannot start a workflow command.
    write([`No suite of heavy.yml matches ${picked.unknown.map((name) => JSON.stringify(name)).join(', ')}. Name jobs as a run shows them ("Test / Unit tests (unit-4)") or suites: ${suites.map((s) => s.name).join(', ')}.`]);
    return 1;
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `suites=${JSON.stringify(picked.suites)}\n`);
  write([`Partial heavy run: only ${suites.filter((s) => picked.suites.includes(s.id)).map((s) => s.name).join(', ')} run, each in full. It does not count as a full heavy run.`]);
  return 0;
}

if (import.meta.main) {
  const cmd = process.argv[2];
  if (cmd === 'summary') process.exit(await summary());
  else if (cmd === 'gate') process.exit(await gate());
  else if (cmd === 'pick') process.exit(await pick());
  else {
    console.error('usage: bun run scripts/ci-heavy.ts summary | gate | pick');
    process.exit(2);
  }
}
