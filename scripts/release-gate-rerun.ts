/**
 * The release gate's second rule (scripts/ci-heavy.ts gate): a red full heavy
 * run, fixed by a commit that changes only test files, is proven by re-running
 * the suites of its failed jobs, not the whole run. The owner, 2026-12-14
 * (Inbox): "Yes — re-run only the failed lane when the fix is test files only".
 *
 * The tagged commit T passes when ALL of these hold:
 *  - Base: exactly one commit X, a proper ancestor of T whose diff to T is test
 *    files only (`isTestOnlyPath`, and no code imports them), has heavy runs on
 *    main. Its newest full run that finished (its summary job concluded) is red
 *    only in failed jobs (failure or timed_out) inside suites, the summary job
 *    failing with them. Any other job cancelled, skipped unexpectedly or not
 *    finished, a partial run, or a run still going on X refuses.
 *  - Proof: a finished heavy run on T (on main or dispatched on the tag) in
 *    which no job failed or was cancelled, and every job X ran in each suite
 *    that had a failed job passed again. A partial run (heavy.yml's `lanes`
 *    input) does this by re-running those whole suites. A job that failed in
 *    any heavy run on T (its latest attempt) refuses: re-run its failed jobs.
 *  - X's runs: the newest full run that finished counts (as "Re-run failed
 *    jobs" makes a flaky red run green), and only runs on main.
 *
 * Runs are matched by GitHub's facts only: workflow file path, repository,
 * event, branch or tag, exact head SHA, and job names and conclusions. A
 * failed read refuses. scripts/release-gate-rerun.test.ts checks it.
 */
import { EXPECTED_SKIPS, HEAVY_GATE, isPartial, type Job, type Run } from './ci-heavy';

export const HEAVY_PATH = '.github/workflows/heavy.yml';
const HEAVY_EVENTS = ['schedule', 'workflow_dispatch'];

/**
 * Test files, for the release gate: `*.test.ts`, `*.test.tsx`, `*.spec.ts`
 * anywhere, and everything under `tests/` (helpers, fixtures, the lane lists).
 * Never anything under `.github/` or `scripts/`, a package manifest, lockfile,
 * tsconfig, bunfig or `*.config.*` file. A path that matches still counts only
 * when no code outside the tests imports it (`importers`).
 */
export function isTestOnlyPath(path: string): boolean {
  if (path.startsWith('.github/') || path.startsWith('scripts/')) return false;
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (/^(package\.json|bun\.lockb?|bunfig\.toml|tsconfig.*\.json)$/.test(base) || /\.config\.[cm]?[jt]sx?$/.test(base)) return false;
  return /\.(test\.tsx?|spec\.ts)$/.test(base) || path.startsWith('tests/');
}

/** A path's file name without its last extension: what an import of it ends in. */
export function stemOf(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base.includes('.') ? base.slice(0, base.lastIndexOf('.')) : base;
}

/**
 * The files that make `path` more than a test file: `referrers` are the
 * tracked files whose text holds its stem. Tests (any test file, those in
 * scripts/ too), Markdown and CI (workflows, scripts/ci-*) may name it; code
 * elsewhere may not import it (a quoted
 * specifier ending in that name); any other file (configs, manifests, data)
 * may not name it at all.
 */
export function importers(path: string, referrers: { file: string; text: string }[]): string[] {
  const stem = stemOf(path);
  const esc = stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const specifier = new RegExp(`['"\`](?:[^'"\`\\n]*/)?${esc}(?:\\.\\w+)?['"\`]`);
  return referrers
    .filter(({ file, text }) => {
      if (file === path || isTestOnlyPath(file) || /\.(test\.tsx?|spec\.ts|mdx?)$/.test(file) || file.startsWith('.github/workflows/') || file.startsWith('scripts/ci-')) return false;
      return /\.[cm]?[jt]sx?$/.test(file) ? specifier.test(text) : text.includes(stem);
    })
    .map(({ file }) => file);
}

export type Suite = { id: string; name: string };

/** heavy.yml's suites (the jobs that call a workflow), with the names their jobs carry in a run (`<name> / <job>`). */
export function suitesOf(yaml: string): Suite[] {
  const wf = Bun.YAML.parse(yaml) as { jobs: Record<string, { name?: string; uses?: string }> };
  return Object.entries(wf.jobs).filter(([, job]) => job.uses).map(([id, job]) => ({ id, name: job.name ?? id }));
}

const suiteOfJob = (name: string, suites: Suite[]) => suites.find((s) => name === s.name || name.startsWith(`${s.name} / `)) ?? null;

/** What the gate reads; each may throw, which refuses. */
export interface Reads {
  /** Heavy runs whose head SHA is `sha` (the API's head_sha filter). */
  runsOn(sha: string): Run[];
  /** Recent heavy runs on main, newest first. */
  mainRuns(): Run[];
  /** A run's jobs, latest attempt. */
  jobsOf(id: number): Job[];
  isAncestor(ancestor: string, of: string): boolean;
  /** `git diff --name-only --no-renames from to`. */
  changedFiles(from: string, to: string): string[];
  /** The tracked files at the tagged commit whose text holds `needle`, with their text. */
  referrers(needle: string): { file: string; text: string }[];
}

export type Rerun = { ok: true; base: Run; failed: string[]; proof: Run } | { ok: false; why: string; going?: Run };

const heavyRun = (run: Run, repo: string) =>
  (run.path ?? '').split('@')[0] === HEAVY_PATH && run.repository?.full_name === repo && run.head_repository?.full_name === repo && HEAVY_EVENTS.includes(run.event);
const onMain = (run: Run) => run.head_branch === 'main';
const onGateRef = (run: Run, tag?: string) => onMain(run) || (!!tag && run.head_branch === tag && run.event === 'workflow_dispatch');
const short = (sha: string) => sha.slice(0, 9);

/** The red full run on the base commit `x`: its failed suite jobs, or why it does not qualify. */
function baseShape(run: Run, jobs: Job[], suites: Suite[]): { failed: string[] } | { why: string } {
  if (isPartial(jobs)) return { why: `heavy run ${run.id} on ${short(run.head_sha)} was a partial run` };
  const failed: string[] = [];
  const odd: string[] = [];
  let summaryJob: Job | undefined;
  for (const job of jobs) {
    if (job.name === HEAVY_GATE) summaryJob = job;
    else if (job.conclusion === 'success' || (job.conclusion === 'skipped' && EXPECTED_SKIPS.includes(job.name))) continue;
    else if ((job.conclusion === 'failure' || job.conclusion === 'timed_out') && suiteOfJob(job.name, suites)) failed.push(job.name);
    else odd.push(`${job.name} (${job.conclusion ?? job.status})`);
  }
  // Its summary job fails with the failed jobs (and passes only without them).
  if (summaryJob?.conclusion !== (failed.length ? 'failure' : 'success')) odd.push(`${HEAVY_GATE} (${summaryJob?.conclusion ?? summaryJob?.status ?? 'missing'})`);
  const missing = suites.filter((s) => !jobs.some((job) => suiteOfJob(job.name, [s])));
  if (missing.length) return { why: `heavy run ${run.id} on ${short(run.head_sha)} has no job of ${missing.map((s) => s.name).join(', ')}` };
  if (odd.length) return { why: `heavy run ${run.id} on ${short(run.head_sha)} is not red only in failed jobs: ${odd.join(', ')}` };
  if (!failed.length) return { why: `heavy run ${run.id} on ${short(run.head_sha)} has no failed job` };
  return { failed };
}

/** Whether `run` on T re-ran every job the base ran in each suite of `failed`, with no job failed or cancelled; or why not. */
function proofShape(run: Run, jobs: Job[], baseJobs: Job[], failed: string[], suites: Suite[]): string | null {
  const bad = jobs.filter((job) => job.conclusion !== 'success' && job.conclusion !== 'skipped');
  if (bad.length) return `heavy run ${run.id} on the tagged commit has ${bad.map((job) => `${job.name} (${job.conclusion ?? job.status})`).join(', ')}`;
  const need = [...new Set(failed.map((name) => suiteOfJob(name, suites)!))];
  const passed = new Set(jobs.filter((job) => job.conclusion === 'success').map((job) => job.name));
  const missing = baseJobs
    .filter((job) => need.includes(suiteOfJob(job.name, suites)!) && !EXPECTED_SKIPS.includes(job.name))
    .map((job) => job.name)
    .filter((name) => !passed.has(name));
  const skipped = jobs.filter((job) => job.conclusion === 'skipped' && !EXPECTED_SKIPS.includes(job.name) && need.includes(suiteOfJob(job.name, suites)!));
  if (missing.length || skipped.length) return `heavy run ${run.id} on the tagged commit did not pass ${[...missing, ...skipped.map((job) => job.name)].join(', ')}`;
  return null;
}

/** The second rule's verdict for the tagged commit `t` (see the header). A failed read refuses. */
export function rerunVerdict(t: string, suites: Suite[], reads: Reads, repo: string, tag?: string): Rerun {
  try {
    return verdict(t, suites, reads, repo, tag);
  } catch (e) {
    return { ok: false, why: `a read failed (${(e as Error).message.split('\n')[0]})` };
  }
}

function verdict(t: string, suites: Suite[], reads: Reads, repo: string, tag?: string): Rerun {
  const byCommit = new Map<string, Run[]>();
  for (const run of reads.mainRuns()) {
    if (!heavyRun(run, repo) || !onMain(run) || run.head_sha === t) continue;
    byCommit.set(run.head_sha, [...(byCommit.get(run.head_sha) ?? []), run]);
  }
  const bases: string[] = [];
  let nearest: string | null = null;
  for (const sha of byCommit.keys()) {
    if (!reads.isAncestor(sha, t)) continue;
    const changed = reads.changedFiles(sha, t);
    let notTest = changed.filter((path) => !isTestOnlyPath(path));
    // Only a diff of test paths alone is searched for code that imports them.
    if (!notTest.length) {
      notTest = changed.flatMap((path) => {
        const by = importers(path, reads.referrers(stemOf(path)));
        return by.length ? [`${path} (imported or named by ${by.slice(0, 3).join(', ')})`] : [];
      });
    }
    if (changed.length && !notTest.length) bases.push(sha);
    else nearest ??= `${short(sha)} differs in ${notTest.length ? notTest.slice(0, 5).join(', ') : 'nothing'}`;
  }
  if (bases.length > 1) return { ok: false, why: `more than one earlier commit differs from the tagged commit only in test files and has heavy runs (${bases.map(short).join(', ')}): run the whole heavy run on it` };
  if (!bases.length) return { ok: false, why: `no earlier commit with a heavy run on main differs from the tagged commit only in test files${nearest ? ` (the newest: ${nearest})` : ''}` };
  const x = bases[0]!;
  const runs = byCommit.get(x)!;
  const going = runs.find((run) => run.status !== 'completed');
  if (going) return { ok: false, why: `heavy run ${going.id} on ${short(x)} is still going` };
  const ran = runs.filter((run) => reads.jobsOf(run.id).some((job) => job.name === HEAVY_GATE && (job.conclusion === 'success' || job.conclusion === 'failure')));
  const base = ran.filter((run) => !isPartial(reads.jobsOf(run.id))).sort((a, b) => b.id - a.id)[0];
  if (!base) return { ok: false, why: `no full heavy run finished on ${short(x)}` };
  const baseJobs = reads.jobsOf(base.id);
  const shape = baseShape(base, baseJobs, suites);
  if ('why' in shape) return { ok: false, why: shape.why };
  const onT = reads.runsOn(t).filter((run) => run.head_sha === t && heavyRun(run, repo) && onGateRef(run, tag)).sort((a, b) => b.id - a.id);
  const done = onT.filter((r) => r.status === 'completed');
  // A job that failed on the tagged commit in any run (its latest attempt) outweighs a green re-run.
  for (const run of done) {
    const red = reads.jobsOf(run.id).filter((job) => job.conclusion === 'failure' || job.conclusion === 'timed_out');
    if (red.length) return { ok: false, why: `heavy run ${run.id} on the tagged commit failed in ${red.map((job) => job.name).join(', ')}` };
  }
  const reasons: string[] = [];
  for (const run of done) {
    const why = proofShape(run, reads.jobsOf(run.id), baseJobs, shape.failed, suites);
    if (!why) return { ok: true, base, failed: shape.failed, proof: run };
    reasons.push(why);
  }
  const need = [...new Set(shape.failed.map((name) => suiteOfJob(name, suites)!.name))];
  const why = `heavy run ${base.id} on ${short(x)} failed only in ${shape.failed.join(', ')}, and no heavy run on the tagged commit re-ran ${need.join(', ')} green${reasons.length ? ` (${reasons[0]})` : ''}`;
  const stillGoing = onT.find((run) => run.status !== 'completed');
  return stillGoing ? { ok: false, why, going: stillGoing } : { ok: false, why };
}

/** The `lanes` input of a partial heavy run: the suites (heavy.yml job ids) of the named jobs, or the names that match no suite. */
export function pickSuites(lanes: string, suites: Suite[]): { suites: string[] } | { unknown: string[] } {
  // A comma inside parentheses is part of a job name ("…compiled binary, 3/16)").
  const names: string[] = [];
  for (const piece of lanes.split(',')) {
    const last = names[names.length - 1];
    if (last !== undefined && last.split('(').length > last.split(')').length) names[names.length - 1] = `${last},${piece}`;
    else if (piece.trim()) names.push(piece.trim());
  }
  const unknown = names.filter((name) => !suiteOfJob(name, suites));
  if (unknown.length || !names.length) return { unknown: unknown.length ? unknown : [lanes] };
  return { suites: [...new Set(names.map((name) => suiteOfJob(name, suites)!.id))] };
}
