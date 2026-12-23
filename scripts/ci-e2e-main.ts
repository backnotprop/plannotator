/**
 * The full browser suite's runs on main: inbox-e2e.yml as the heavy run
 * (.github/workflows/heavy.yml) calls it, so the runs listed are heavy.yml's
 * and the e2e jobs' names carry the caller's prefix ("Inbox window e2e / ...").
 *
 *   bun run scripts/ci-e2e-main.ts head                          # the head job of a scheduled run
 *   bun run scripts/ci-e2e-main.ts failed <k> <report.json> <out> # a shard that failed, on main
 *   bun run scripts/ci-e2e-main.ts hunt                          # e2e-blame.yml: is there a merge to hunt?
 *   bun run scripts/ci-e2e-main.ts blame                         # e2e-blame.yml: the hunt itself
 *
 * The whole suite runs only in the heavy run: on main every 3 hours, by hand,
 * and before a release.
 *
 * `head` (heavy.yml's head job): a scheduled heavy run skips only when an
 * earlier scheduled or manual heavy run on main's head is still going or
 * passed. After a red one it runs again, so a flaky red verdict is retried
 * every 3 hours instead of standing until the next merge. Any failure in the
 * lookup lets it go on.
 *
 * `failed`: the spec files a failed shard did not pass: those with a failed
 * test in its Playwright report, or all of the shard's specs when there is no
 * report (the shard died or a step before the specs failed).
 *
 * `hunt` and `blame` run in .github/workflows/e2e-blame.yml, a workflow of its
 * own that starts when a heavy run on main ends, so the heavy run's verdict and
 * a re-run of its failed jobs never wait for the hunt. `hunt` reads the heavy
 * run (RED_RUN) and says whether to hunt (`huntOf`); `blame` hunts it.
 *
 * `blame`: when a run on main is red, finds the merge that turned it red. It
 * takes the newest earlier run on main that ran its specs and passed (the green
 * one), lists main's first-parent commits after it up to the red one, and
 * reruns only the failed spec files on them, each commit built as the e2e build
 * job builds it, the specs in the Playwright image the shards use
 * (scripts/ci-e2e-in-image.sh): first on the red commit (a spec that passes
 * there is flaky and is left out), then a bisection for the first commit where
 * any of them fails. When that commit fails only some of them, the search goes
 * on from there for the rest, so two breaks give two commits. The result goes
 * to the run summary and to blame.json:
 *
 *   { verdict, pr, sha, specs, culprits, flaky, green, red, note }
 *
 * `verdict` is `pinned` (one merge: `pr` and `sha` name it, `specs` are the
 * specs it turned red), `several` (more than one merge broke specs: see
 * `culprits`), `flaky` (no failed spec fails again on the red commit) or
 * `unpinned` (no green run to start from, a commit that cannot be built, no
 * failed spec file to rerun; `note` says which). It never comments on a PR or
 * opens an issue.
 *
 * scripts/ci-e2e-main.test.ts checks the head check, which runs are hunted,
 * the green run lookup, the report reading, the PR numbers and the search.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { E2E_CONFIG, fileFilter, repoRoot, shardOf } from './ci-e2e-shard';
import { HEAVY_GATE, SHARD_JOB, e2eFailed, isPartial, isShardJob, pagedJobs, titledPartial } from './ci-heavy';
import type { Report } from './ci-e2e-reuse';

/** The workflow's build job: a run in which it did not run (a scheduled run that skipped) ran no specs. */
export const BUILD_JOB = 'Inbox window (build the apps)';
/** The workflow whose runs on main are the full suite's: the heavy run, which calls inbox-e2e.yml. */
export const MAIN_WORKFLOW = 'heavy.yml';
/** The build job by its name in a run of MAIN_WORKFLOW (`<caller job> / <job>`), or of inbox-e2e.yml run alone. */
export const isBuildJob = (name: string) => name === BUILD_JOB || name.endsWith(` / ${BUILD_JOB}`);
/** How many of main's runs the green run lookup reads, newest first. */
export const LOOKBACK_RUNS = 100;
/** The events of main's full runs. */
export const MAIN_EVENTS = ['schedule', 'workflow_dispatch'];

export type Run = {
  id: number;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  display_title?: string;
  path?: string;
  run_attempt?: number;
  head_repository?: { full_name: string };
};
export type Job = { name: string; status: string; conclusion: string | null };

/** What the script needs from GitHub: a REST call. */
export interface GitHub {
  api(path: string): unknown;
}

/**
 * A heavy run on main that settles its commit: one still going, or one that
 * finished green (its `Heavy CI (all green)` job passed). A red run does not:
 * the next scheduled run tries the same commit again, so a flaky red verdict
 * does not stand until the next merge. A cancelled run and a scheduled run
 * that skipped (its heavy-ci job skipped) do not either, nor a partial run
 * (heavy.yml's `lanes`), going or passed: one going is known by its title
 * before its pick job ends.
 */
function settled(run: Run, jobsOf: (id: number) => Job[]): boolean {
  if (run.status !== 'completed') return !titledPartial(run) && !isPartial(jobsOf(run.id));
  if (run.conclusion !== 'success') return false;
  const jobs = jobsOf(run.id);
  return !isPartial(jobs) && jobs.some((job) => job.name === HEAVY_GATE && job.conclusion === 'success');
}

/** Whether main's head already had a heavy run: an earlier scheduled or manual run on it that is going or passed (settled). */
export function headCovered(runs: Run[], sha: string, selfId: number, jobsOf: (id: number) => Job[]): Run | null {
  for (const run of runs) {
    if (run.id === selfId || run.head_sha !== sha || run.head_branch !== 'main' || !MAIN_EVENTS.includes(run.event)) continue;
    if (settled(run, jobsOf)) return run;
  }
  return null;
}

export { SHARD_JOB };

/**
 * The run's browser suite passed: its build job and every shard succeeded.
 * The rest of a heavy run (DAST, Windows, a unit lane) may have failed: that
 * says nothing about the specs, so it does not move the blame's start back.
 */
export function e2eGreen(run: Run, jobsOf: (id: number) => Job[]): boolean {
  if (run.status !== 'completed') return false;
  const jobs = jobsOf(run.id);
  const shards = jobs.filter((job) => isShardJob(job.name));
  return jobs.some((job) => isBuildJob(job.name) && job.conclusion === 'success') && shards.length > 0 && shards.every((job) => job.conclusion === 'success');
}

/**
 * Whether e2e-blame.yml hunts the merge that turned heavy run `red` red: a
 * finished heavy run on main of `repo` whose browser suite failed. Started by
 * the run's end, it hunts only once per red commit: not a re-run of the run
 * (its first attempt's hunt covers it), and not when an earlier heavy run on
 * the same commit (`sameCommit`) failed its browser suite too (that run's hunt
 * covers the same range). Started by hand, it hunts the run's latest attempt.
 * `red` is the attempt that ended, and `jobsOf(red.id)` that attempt's jobs.
 */
export function huntOf(red: Run, repo: string, jobsOf: (id: number) => Job[], sameCommit: Run[], byHand: boolean): { hunt: true } | { hunt: false; why: string } {
  const heavy = (red.path ?? '').split('@')[0] === `.github/workflows/${MAIN_WORKFLOW}`;
  if (!heavy || red.head_branch !== 'main' || !MAIN_EVENTS.includes(red.event) || red.head_repository?.full_name !== repo) return { hunt: false, why: `run ${red.id} is not a heavy run on main` };
  if (red.status !== 'completed') return { hunt: false, why: `heavy run ${red.id} is still going` };
  if (!e2eFailed(jobsOf(red.id))) return { hunt: false, why: `heavy run ${red.id}'s browser suite did not fail` };
  if (byHand) return { hunt: true };
  if ((red.run_attempt ?? 1) > 1) return { hunt: false, why: `heavy run ${red.id} attempt ${red.run_attempt} is a re-run: the hunt for its first attempt covers it` };
  const first = sameCommit.find((run) => run.id < red.id && run.head_sha === red.head_sha && run.head_branch === 'main' && MAIN_EVENTS.includes(run.event) && e2eFailed(jobsOf(run.id)));
  if (first) return { hunt: false, why: `heavy run ${first.id} on the same commit failed its browser suite first: the hunt for it covers this range` };
  return { hunt: true };
}

/** The newest run on main before this one whose browser suite passed (e2eGreen), whose commit `isAncestor` of the red one. */
export function lastGreen(runs: Run[], selfId: number, jobsOf: (id: number) => Job[], isAncestor: (sha: string) => boolean): Run | null {
  for (const run of runs) {
    if (run.id >= selfId || run.head_branch !== 'main' || !MAIN_EVENTS.includes(run.event)) continue;
    if (run.status !== 'completed' || !isAncestor(run.head_sha) || !e2eGreen(run, jobsOf)) continue;
    return run;
  }
  return null;
}

type ReportTest = { status?: string };
type ReportSpec = { file?: string; tests?: ReportTest[] };
type ReportSuite = { file?: string; specs?: ReportSpec[]; suites?: ReportSuite[] };

/** The spec files of a Playwright JSON report with a test that failed (every try), relative to `root`. */
export function failedSpecs(report: Report, root = repoRoot): string[] {
  const real = (path: string) => (existsSync(path) ? realpathSync(path) : path);
  root = real(root);
  const rootDir = real(report.config?.rootDir ?? join(root, 'tests/e2e'));
  const failed = new Set<string>();
  const walk = (suite: ReportSuite, file: string | undefined) => {
    const here = suite.file ?? file;
    for (const spec of suite.specs ?? []) {
      const f = spec.file ?? here;
      if (!f) continue;
      // A test that failed and passed on its retry (`flaky`) is no break: the hunt's probes run once, so it could blame a merge for it.
      if ((spec.tests ?? []).some((t) => t.status === 'unexpected')) failed.add(relative(root, resolve(rootDir, f)).replaceAll('\\', '/'));
    }
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const suite of (report.suites ?? []) as ReportSuite[]) walk(suite, undefined);
  return [...failed].sort();
}

/** The PR a commit on main's first-parent line merged, from its subject: a merge, a train merge or a squash. */
export function prOfSubject(subject: string): number | null {
  const m = /^Merge pull request #(\d+)\b/.exec(subject) ?? /^Merge #(\d+)\b/.exec(subject) ?? /\(#(\d+)\)\s*$/.exec(subject);
  return m ? Number(m[1]) : null;
}

export type ProbeResult = { failing: string[] } | { error: string };
export interface Culprit {
  sha: string;
  specs: string[];
}
export interface Search {
  /** The failed specs that fail again on the red commit. */
  confirmed: string[];
  /** The failed specs that pass on the red commit. */
  flaky: string[];
  /** Each first commit where some of the confirmed specs fail, oldest first. */
  culprits: Culprit[];
  /** Specs whose first failing commit could not be told apart, and the commits that could hold it. */
  unpinned: { shas: string[]; specs: string[]; why: string } | null;
}

const minus = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));
const both = (a: string[], b: string[]) => a.filter((x) => b.includes(x));

/**
 * The first commits that turn `specs` red. `commits` are main's first-parent
 * commits after the green one, oldest first, the red one last. `probe` reruns
 * specs on a commit: the specs that failed, or an error when the commit could
 * not be built or run.
 */
export function findCulprits(commits: string[], specs: string[], probe: (sha: string, specs: string[]) => ProbeResult): Search {
  const out: Search = { confirmed: [], flaky: [], culprits: [], unpinned: null };
  const n = commits.length;
  if (n === 0 || specs.length === 0) return out;
  const atRed = probe(commits[n - 1]!, specs);
  if ('error' in atRed) {
    out.unpinned = { shas: commits, specs, why: `the red commit could not be rebuilt: ${atRed.error}` };
    return out;
  }
  out.confirmed = both(specs, atRed.failing);
  out.flaky = minus(specs, out.confirmed);
  let remaining = out.confirmed;
  // Every spec in `remaining` passes at `lo` (the green commit at first) and fails on the red commit.
  let lo = -1;
  while (remaining.length > 0) {
    let good = lo;
    let bad = n - 1;
    let badFailing = remaining;
    const untestable = new Set<number>();
    for (;;) {
      const open: number[] = [];
      for (let i = good + 1; i < bad; i++) if (!untestable.has(i)) open.push(i);
      if (open.length === 0) break;
      const mid = open[Math.floor((open.length - 1) / 2)]!;
      const result = probe(commits[mid]!, remaining);
      if ('error' in result) {
        untestable.add(mid);
        continue;
      }
      const failing = both(remaining, result.failing);
      if (failing.length > 0) {
        bad = mid;
        badFailing = failing;
      } else good = mid;
    }
    if (bad - good > 1) {
      out.unpinned = { shas: commits.slice(good + 1, bad + 1), specs: remaining, why: 'commits between them could not be built or run' };
      break;
    }
    out.culprits.push({ sha: commits[bad]!, specs: badFailing });
    remaining = minus(remaining, badFailing);
    lo = bad;
  }
  return out;
}

export interface Blame {
  verdict: 'pinned' | 'several' | 'flaky' | 'unpinned';
  pr: number | null;
  sha: string | null;
  specs: string[];
  culprits: { pr: number | null; sha: string; subject: string; specs: string[] }[];
  flaky: string[];
  green: { run: number; sha: string } | null;
  red: { run: number; sha: string };
  note: string;
}

/** The blame of a search. */
export function blameOf(search: Search, failed: string[], describe: (sha: string) => { pr: number | null; subject: string }, green: Blame['green'], red: Blame['red']): Blame {
  const culprits = search.culprits.map((c) => ({ ...describe(c.sha), sha: c.sha, specs: c.specs }));
  const base = { culprits, flaky: search.flaky, green, red };
  if (search.unpinned) {
    const shas = search.unpinned.shas.map((s) => s.slice(0, 9)).join(', ');
    return { ...base, verdict: 'unpinned', pr: null, sha: null, specs: failed, note: `${search.unpinned.why}; the break is in one of ${shas}` };
  }
  if (search.confirmed.length === 0) {
    return { ...base, verdict: 'flaky', pr: null, sha: null, specs: failed, note: 'every failed spec passed when rerun on the red commit: flaky, no merge to blame' };
  }
  if (culprits.length === 1) {
    const [c] = culprits;
    const flaky = search.flaky.length ? ` (flaky, passed on a rerun: ${search.flaky.join(', ')})` : '';
    return { ...base, verdict: 'pinned', pr: c!.pr, sha: c!.sha, specs: c!.specs, note: `${c!.pr ? `#${c!.pr}` : c!.sha.slice(0, 9)} turned them red${flaky}` };
  }
  return { ...base, verdict: 'several', pr: null, sha: null, specs: failed, note: `${culprits.length} merges each turned some of the specs red: no single PR to blame` };
}

export function unpinned(note: string, failed: string[], green: Blame['green'], red: Blame['red']): Blame {
  return { verdict: 'unpinned', pr: null, sha: null, specs: failed, culprits: [], flaky: [], green, red, note };
}

/** The run summary of a blame. */
export function summaryOf(blame: Blame, repo: string): string {
  const link = (sha: string) => `[${sha.slice(0, 9)}](https://github.com/${repo}/commit/${sha})`;
  const prLink = (pr: number | null) => (pr ? `#${pr}` : 'no PR found');
  const runLink = (id: number) => `[run ${id}](https://github.com/${repo}/actions/runs/${id})`;
  const lines = [`## Which merge turned the browser suite red`, '', `**${blame.verdict}**: ${blame.note}`, ''];
  lines.push(`${blame.green ? `Green: ${runLink(blame.green.run)} on ${link(blame.green.sha)}. ` : ''}Red: heavy ${runLink(blame.red.run)} on ${link(blame.red.sha)}.`, '');
  for (const c of blame.culprits) lines.push(`- ${prLink(c.pr)} (${link(c.sha)}, ${c.subject}): ${c.specs.join(', ')}`);
  if (blame.flaky.length) lines.push(`- flaky, passed on a rerun on the red commit: ${blame.flaky.join(', ')}`);
  if (!blame.culprits.length && blame.specs.length) lines.push(`- failed specs: ${blame.specs.join(', ')}`);
  return `${lines.join('\n')}\n`;
}

function ghCli(): GitHub {
  return {
    api: (path) => {
      const r = Bun.spawnSync(['gh', 'api', path], { cwd: repoRoot, stdin: 'ignore' });
      if (r.exitCode !== 0) throw new Error(`gh api ${path}: ${r.stderr.toString().trim()}`);
      return JSON.parse(r.stdout.toString());
    },
  };
}

function git(args: string[], cwd = repoRoot): { ok: boolean; out: string } {
  const r = Bun.spawnSync(['git', ...args], { cwd, stdin: 'ignore' });
  return { ok: r.exitCode === 0, out: r.stdout.toString().trim() };
}

function jobsFetcher(github: GitHub, repo: string): (id: number) => Job[] {
  const cache = new Map<number, Job[]>();
  return (id) => {
    if (!cache.has(id)) cache.set(id, pagedJobs((n) => github.api(`repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100&page=${n}`) as { jobs: Job[]; total_count?: number }));
    return cache.get(id)!;
  };
}

function report(lines: string): void {
  console.log(lines);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines}\n`);
}

function head(): void {
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const sha = process.env.GITHUB_SHA ?? '';
  let run = true;
  try {
    const github = ghCli();
    const runs = (github.api(`repos/${repo}/actions/workflows/${MAIN_WORKFLOW}/runs?branch=main&head_sha=${sha}&per_page=50`) as { workflow_runs: Run[] }).workflow_runs;
    const covered = headCovered(runs, sha, Number(process.env.GITHUB_RUN_ID), jobsFetcher(github, repo));
    if (covered) {
      run = false;
      report(`heavy: main's head ${sha.slice(0, 9)} already had a heavy run (run ${covered.id}, ${covered.event}); this run skips.`);
      // GitHub shows a run whose jobs skipped as green; this notice on the run says that nothing was tested.
      console.log(`::notice title=Heavy run skipped: nothing was tested::main's head ${sha.slice(0, 9)} already had heavy run ${covered.id}; read that run for the verdict.`);
    } else report(`heavy: main's head ${sha.slice(0, 9)} has had no heavy run yet; this run runs every suite.`);
  } catch (err) {
    report(`heavy: the lookup failed (${String(err).split('\n')[0]}); this run runs every suite.`);
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}

/**
 * Reads heavy run `id` and whether to hunt it (`huntOf`). With `attempt` (the
 * one whose end started e2e-blame.yml) it reads that attempt and its jobs, not
 * the latest: a re-run started before this step must not hide the red one.
 */
export function readHunt(github: GitHub, repo: string, id: string, attempt: string, byHand: boolean): { red: Run; verdict: ReturnType<typeof huntOf> } {
  if (!/^\d+$/.test(id)) throw new Error(`RED_RUN is not a run id: ${JSON.stringify(id)}`);
  if (attempt && !/^\d+$/.test(attempt)) throw new Error(`RED_ATTEMPT is not an attempt number: ${JSON.stringify(attempt)}`);
  const at = attempt ? `/attempts/${attempt}` : '';
  const red = github.api(`repos/${repo}/actions/runs/${id}${at}`) as Run;
  const latest = jobsFetcher(github, repo);
  const jobsOf = (runId: number) =>
    attempt && runId === red.id ? pagedJobs((n) => github.api(`repos/${repo}/actions/runs/${id}${at}/jobs?per_page=100&page=${n}`) as { jobs: Job[]; total_count?: number }) : latest(runId);
  // The same-commit runs are read only when they can decide it.
  const sameCommit = byHand ? [] : (github.api(`repos/${repo}/actions/workflows/${MAIN_WORKFLOW}/runs?branch=main&head_sha=${red.head_sha}&per_page=100`) as { workflow_runs: Run[] }).workflow_runs;
  return { red, verdict: huntOf(red, repo, jobsOf, sameCommit, byHand) };
}

/** e2e-blame.yml's first step: whether to hunt heavy run RED_RUN, attempt RED_ATTEMPT (`readHunt`), and if so its commit and attempt as outputs. */
function hunt(): void {
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  let verdict: ReturnType<typeof huntOf>;
  let red: Run | null = null;
  try {
    ({ red, verdict } = readHunt(ghCli(), repo, process.env.RED_RUN ?? '', process.env.RED_ATTEMPT ?? '', process.env.GITHUB_EVENT_NAME === 'workflow_dispatch'));
  } catch (err) {
    verdict = { hunt: false, why: `the heavy run could not be read: ${String(err).split('\n')[0]}; re-run this job` };
    process.exitCode = 1;
  }
  if (verdict.hunt && red) {
    report(`e2e blame: heavy run ${red.id} on ${red.head_sha.slice(0, 9)} failed its browser suite; hunting the merge that turned it red.`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `hunt=true\nrun=${red.id}\nsha=${red.head_sha}\nattempt=${red.run_attempt ?? 1}\n`);
  } else {
    report(`e2e blame: nothing to hunt (${'why' in verdict ? verdict.why : 'no run'}).`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'hunt=false\n');
  }
}

/** Records the spec files a failed shard did not pass, for the blame job. Never fails the shard. */
function failed(shard: string, reportPath: string, outPath: string): void {
  let out: { shard: number; specs: string[]; note: string } = { shard: Number(shard), specs: [], note: '' };
  try {
    const rep = existsSync(reportPath) ? (JSON.parse(readFileSync(reportPath, 'utf8')) as Report) : null;
    if (!rep || (rep.errors ?? []).length > 0) {
      const planFile = process.env.E2E_PLAN;
      const plan = planFile && existsSync(planFile) ? (JSON.parse(readFileSync(planFile, 'utf8')) as { count: number; specs: string[] | null }) : null;
      out = { ...out, specs: shardOf(Number(shard), plan).files, note: rep ? 'the report has a top-level error: every spec of the shard' : 'no report: every spec of the shard' };
    } else {
      out.specs = failedSpecs(rep);
      if (!out.specs.length) out.note = 'no failed spec in the report: the shard failed outside its spec run';
    }
  } catch (err) {
    out.note = `could not read the report: ${String(err).split('\n')[0]}`;
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(out, null, 1)}\n`);
  console.log(`e2e: shard ${shard} failed ${out.specs.length} spec files${out.note ? ` (${out.note})` : ''}.`);
}

/**
 * A probe's command: the specs in the shards' image, with no retry. The full run retries a failed test once
 * (scripts/ci-e2e-shard.ts CI_RETRIES); a probe must see the raw result, or a flaky pass would move the bisection to the
 * wrong merge. `--retries=0` is given, not left to the config, so a probe of any commit runs once.
 */
export function probeArgs(helper: string, dir: string, specs: string[]): string[] {
  return ['bash', helper, dir, 'bunx', 'playwright', 'test', '-c', E2E_CONFIG, '--reporter=list,json', '--retries=0', ...specs.map(fileFilter)];
}

/** Reruns specs on a commit in a worktree of its own: built as the build job builds it, run in the shards' image. */
function realProbe(dir: string): (sha: string, specs: string[]) => ProbeResult {
  const helper = join(repoRoot, 'scripts/ci-e2e-in-image.sh');
  let count = 0;
  return (sha, specs) => {
    count++;
    console.log(`::group::rerun ${specs.length} specs on ${sha.slice(0, 9)}`);
    try {
      const step = (cmd: string[], env?: Record<string, string>) => Bun.spawnSync(cmd, { cwd: dir, stdin: 'ignore', stdout: 'inherit', stderr: 'inherit', env: { ...process.env, ...env } }).exitCode === 0;
      if (!step(['git', 'checkout', '--detach', '--force', sha])) return { error: `git checkout ${sha} failed` };
      // A spec added after this commit has nothing to fail here.
      const present = specs.filter((f) => existsSync(join(dir, f)));
      if (present.length === 0) return { failing: [] };
      const build: string[][] = [
        ['bun', 'install', '--frozen-lockfile'],
        ['bun', 'run', 'build:review'],
        ['bun', 'run', 'build:hook'],
        ['bun', 'build', 'apps/hook/server/index.ts', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', '--no-compile-autoload-tsconfig', '--no-compile-autoload-package-json', '--define', '__CLI_VERSION__="0.0.0-dev"', '--outfile', '.local/plannotator'],
      ];
      for (const cmd of build) if (!step(cmd)) return { error: `${cmd.slice(0, 3).join(' ')} failed` };
      const out = join(dir, '.local/e2e-blame', `report-${count}-${sha.slice(0, 9)}.json`);
      step(probeArgs(helper, dir, present), { PLAYWRIGHT_JSON_OUTPUT_NAME: out });
      if (!existsSync(out)) return { error: 'Playwright wrote no report' };
      const rep = JSON.parse(readFileSync(out, 'utf8')) as Report;
      // A spec that does not load (or a global setup that fails) is a break too.
      if ((rep.errors ?? []).length > 0) return { failing: present };
      return { failing: both(present, failedSpecs(rep, dir)) };
    } finally {
      console.log('::endgroup::');
    }
  };
}

/** The hunt for heavy run RED_RUN on commit RED_SHA (from `hunt`), in e2e-blame.yml beside the heavy run. */
function blame(): void {
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const red = { run: Number(process.env.RED_RUN), sha: process.env.RED_SHA ?? '' };
  const outDir = resolve(process.env.BLAME_OUT ?? join(repoRoot, '.local/e2e-blame'));
  const failedDir = resolve(process.env.E2E_FAILED_DIR ?? join(repoRoot, '.local/e2e-failed'));
  mkdirSync(outDir, { recursive: true });
  let failedFiles: string[] = [];
  let result: Blame;
  try {
    const records = existsSync(failedDir) ? readdirSync(failedDir).filter((f) => f.endsWith('.json')) : [];
    const notes: string[] = [];
    for (const f of records) {
      const rec = JSON.parse(readFileSync(join(failedDir, f), 'utf8')) as { shard: number; specs: string[]; note: string };
      failedFiles.push(...rec.specs);
      if (rec.note) notes.push(`shard ${rec.shard}: ${rec.note}`);
    }
    failedFiles = [...new Set(failedFiles)].sort();
    const github = ghCli();
    const jobsOf = jobsFetcher(github, repo);
    const runs = (github.api(`repos/${repo}/actions/workflows/${MAIN_WORKFLOW}/runs?branch=main&per_page=${LOOKBACK_RUNS}`) as { workflow_runs: Run[] }).workflow_runs;
    const isAncestor = (sha: string) => git(['merge-base', '--is-ancestor', sha, red.sha]).ok;
    const greenRun = lastGreen(runs, red.run, jobsOf, isAncestor);
    const green = greenRun ? { run: greenRun.id, sha: greenRun.head_sha } : null;
    if (failedFiles.length === 0) {
      result = unpinned(`no failed spec file to rerun${notes.length ? ` (${notes.join('; ')})` : ''}`, failedFiles, green, red);
    } else if (!green) {
      result = unpinned(`no green full run on main in the last ${LOOKBACK_RUNS} runs to start from`, failedFiles, green, red);
    } else if (green.sha === red.sha) {
      result = { ...unpinned('', failedFiles, green, red), verdict: 'flaky', note: `the same commit passed in run ${green.run}: flaky, no merge to blame` };
    } else {
      const commits = git(['rev-list', '--first-parent', '--reverse', `${green.sha}..${red.sha}`]).out.split('\n').filter(Boolean);
      const probeDir = join(process.env.RUNNER_TEMP ?? join(repoRoot, '.local'), 'e2e-probe');
      if (!existsSync(probeDir) && !git(['worktree', 'add', '--detach', probeDir, red.sha]).ok) throw new Error('git worktree add failed');
      const search = findCulprits(commits, failedFiles, realProbe(probeDir));
      const describe = (sha: string) => {
        const subject = git(['log', '-1', '--format=%s', sha]).out;
        let pr = prOfSubject(subject);
        if (pr === null) {
          try {
            const pulls = github.api(`repos/${repo}/commits/${sha}/pulls`) as { number: number }[];
            pr = pulls[0]?.number ?? null;
          } catch {
            pr = null;
          }
        }
        return { pr, subject };
      };
      result = blameOf(search, failedFiles, describe, green, red);
    }
  } catch (err) {
    result = unpinned(`the blame failed: ${String(err).split('\n')[0]}`, failedFiles, null, red);
  }
  writeFileSync(join(outDir, 'blame.json'), `${JSON.stringify(result, null, 1)}\n`);
  report(summaryOf(result, repo));
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'head') head();
  else if (cmd === 'failed' && rest.length === 3) failed(rest[0]!, rest[1]!, rest[2]!);
  else if (cmd === 'hunt') hunt();
  else if (cmd === 'blame') blame();
  else {
    console.error('usage: bun run scripts/ci-e2e-main.ts head | failed <shard> <report.json> <out.json> | hunt | blame');
    process.exit(2);
  }
}
