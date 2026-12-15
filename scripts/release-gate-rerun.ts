/**
 * The release gate's second rule (scripts/ci-heavy.ts gate): a red full heavy
 * run, fixed by a commit that changes only test files, is proven by re-running
 * the one suite of its failed jobs, not the whole run. The owner was asked on
 * 2026-12-14 (Inbox) "When a full run fails in one lane and the fix touches
 * only test files, may I re-run just that lane and release?" and answered "Yes".
 *
 * The tagged commit T passes when ALL of these hold:
 *  - T's runs: no heavy run on T (on main, or dispatched on the tag) is still
 *    going (the gate waits, as for a full run), and none has a failed,
 *    timed-out or cancelled job in its latest attempt.
 *  - Base: X is the nearest proper ancestor of T among the commits with a
 *    finished full heavy run on main (its summary job concluded; a partial or
 *    skipped run never makes one). The diff X..T is not empty and holds test
 *    files only (`isTestOnlyPath`) that no code reaches by import
 *    (`importer`, `runtimeTestImports`). X's newest finished full run is red
 *    only in failed jobs (failure or timed_out) inside ONE suite, its summary
 *    job failing with them. Any other job cancelled, skipped unexpectedly or
 *    not finished, a second failed suite, or a run still going on X refuses.
 *  - Proof: a finished heavy run on T passed every job X ran in that suite. A
 *    partial run (heavy.yml's `lanes` input) does this by re-running the whole
 *    suite.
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
 * tsconfig, bunfig or `*.config.*` file, nor `tests/e2e/quarantine.json` (it
 * hides failing specs). A path that matches still counts only when no code
 * outside the tests imports it (`importer`).
 */
export function isTestOnlyPath(path: string): boolean {
  if (path.startsWith('.github/') || path.startsWith('scripts/') || path === 'tests/e2e/quarantine.json') return false;
  const base = path.slice(path.lastIndexOf('/') + 1);
  if (/^(package\.json|bun\.lockb?|bunfig\.toml|tsconfig.*\.json)$/.test(base) || /\.config\.[cm]?[jt]sx?$/.test(base)) return false;
  return /\.(test\.tsx?|spec\.ts)$/.test(base) || path.startsWith('tests/');
}

/** What an import of `path` ends in: its file name without the last extension, and for an index file its folder's name too. */
export function stemsOf(path: string): string[] {
  const parts = path.split('/');
  const base = parts[parts.length - 1]!;
  const stem = base.includes('.') ? base.slice(0, base.lastIndexOf('.')) : base;
  return stem === 'index' && parts.length > 1 ? [stem, parts[parts.length - 2]!] : [stem];
}

export type Referrer = { file: string; text: string };
const CODE = /\.[cm]?[jt]sx?$/;
/** Tests (any test file, those in scripts/ too, the quarantine list), Markdown and CI (workflows, scripts/ci-*, this file): they may name a test file. */
const mayName = (file: string) =>
  isTestOnlyPath(file) || /\.(test\.tsx?|spec\.ts|mdx?)$/.test(file) || file === 'tests/e2e/quarantine.json' || file.startsWith('.github/workflows/') || file.startsWith('scripts/ci-') || file === 'scripts/release-gate-rerun.ts';
/** A quoted import specifier ending in `stem` (with an extension or a trailing slash). */
const specifier = (stem: string) => new RegExp(`['"\`](?:[^'"\`\\n]*/)?${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.\\w+|/)?['"\`]`);

/**
 * The first file found that makes `path` more than a test file, or null.
 * Code outside the tests may not import it, directly or through code under
 * tests/ that imports it (a quoted specifier ending in a stem, `stemsOf`); any
 * other file (configs, manifests, data) may not name it at all; tests,
 * Markdown and CI may. `grep(needle)` gives the tracked files whose text holds
 * `needle`.
 */
export function importer(path: string, grep: (needle: string) => Referrer[]): string | null {
  const reached = [path];
  for (let i = 0; i < reached.length; i++) {
    for (const stem of stemsOf(reached[i]!)) {
      const spec = specifier(stem);
      for (const { file, text } of grep(stem)) {
        if (reached.includes(file)) continue;
        if (file.startsWith('tests/') && isTestOnlyPath(file)) {
          if (CODE.test(file) && spec.test(text)) reached.push(file);
        } else if (!mayName(file) && (CODE.test(file) ? spec.test(text) : text.includes(stem))) return file;
      }
    }
  }
  return null;
}

/** A dynamic import or require whose argument is not one plain string. */
const DYNAMIC = /(?<![\w$.])(?:import|require)\s*\((?!\s*(?:'[^'\n]*'|"[^"\n]*"|`[^`$\n]*`)\s*[,)])/;
/** A string that names the tests/ folder or a path in it. */
const NAMES_TESTS = /['"`](?:[^'"`\n]*\/)?tests(?:\/|['"`])/;

/**
 * Code outside the tests that imports a path it builds at run time (a template
 * string, a variable) and names tests/, comment lines left out: it may load
 * any file there, so no change under tests/ is test-only while one exists.
 */
export function runtimeTestImports(grep: (needle: string) => Referrer[]): string[] {
  const files = new Map<string, string>();
  for (const needle of ['import(', 'require(']) for (const { file, text } of grep(needle)) files.set(file, text);
  const code = (text: string) => text.split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
  return [...files].filter(([file, text]) => CODE.test(file) && !mayName(file) && DYNAMIC.test(code(text)) && NAMES_TESTS.test(code(text))).map(([file]) => file);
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
  /** Every heavy run whose head SHA is `sha` (the API's head_sha filter); throws rather than return part of them. */
  runsOn(sha: string): Run[];
  /** Recent heavy runs on main, newest first (several pages). */
  mainRuns(): Run[];
  /** A run's jobs, latest attempt. */
  jobsOf(id: number): Job[];
  isAncestor(ancestor: string, of: string): boolean;
  /** `git diff --name-only --no-renames from to`. */
  changedFiles(from: string, to: string): string[];
  /** The tracked files at the tagged commit whose text holds `needle`, with their text. */
  referrers(needle: string): Referrer[];
}

export type Rerun = { ok: true; base: Run; failed: string[]; proof: Run } | { ok: false; why: string; going?: Run };

const heavyRun = (run: Run, repo: string) =>
  (run.path ?? '').split('@')[0] === HEAVY_PATH && run.repository?.full_name === repo && run.head_repository?.full_name === repo && HEAVY_EVENTS.includes(run.event);
const onMain = (run: Run) => run.head_branch === 'main';
const onGateRef = (run: Run, tag?: string) => onMain(run) || (!!tag && run.head_branch === tag && run.event === 'workflow_dispatch');
const short = (sha: string) => sha.slice(0, 9);
/** A full run whose summary job concluded (a partial run's pick job ran; a skipped scheduled run's summary skipped). */
const finishedFull = (jobs: Job[]) => !isPartial(jobs) && jobs.some((job) => job.name === HEAVY_GATE && (job.conclusion === 'success' || job.conclusion === 'failure'));

/** The red full run on the base commit `x`: its failed jobs, all in one suite, or why it does not qualify. */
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
  const red = [...new Set(failed.map((name) => suiteOfJob(name, suites)!.name))];
  if (red.length > 1) return { why: `heavy run ${run.id} on ${short(run.head_sha)} failed in more than one suite (${red.join(', ')}): run the full heavy run` };
  return { failed };
}

/** Whether `run` on T re-ran every job the base ran in the suite of `failed`, with no job failed or cancelled; or why not. */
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
  // Every heavy run on T counts: one still going is waited for, and a failed,
  // timed-out or cancelled job in any (its latest attempt) outweighs a green re-run.
  const onT = reads.runsOn(t).filter((run) => run.head_sha === t && heavyRun(run, repo) && onGateRef(run, tag)).sort((a, b) => b.id - a.id);
  const going = onT.find((run) => run.status !== 'completed');
  if (going) return { ok: false, why: `heavy run ${going.id} on the tagged commit is still going`, going };
  for (const run of onT) {
    const red = reads.jobsOf(run.id).filter((job) => job.conclusion === 'failure' || job.conclusion === 'timed_out' || job.conclusion === 'cancelled');
    if (red.length) return { ok: false, why: `heavy run ${run.id} on the tagged commit has ${red.map((job) => `${job.name} (${job.conclusion})`).join(', ')}` };
  }

  // X: the nearest earlier commit on main with a finished full heavy run. Runs
  // on main follow main forward, so the commit of the newest such run is it,
  // provided every commit with only older runs is its ancestor.
  const byCommit = new Map<string, Run[]>();
  for (const run of reads.mainRuns()) {
    if (heavyRun(run, repo) && onMain(run) && run.head_sha !== t) byCommit.set(run.head_sha, [...(byCommit.get(run.head_sha) ?? []), run]);
  }
  const newest = (sha: string) => Math.max(...byCommit.get(sha)!.map((run) => run.id));
  const commits = [...byCommit.keys()].sort((a, b) => newest(b) - newest(a)).filter((sha) => reads.isAncestor(sha, t));
  const full = (run: Run) => run.status === 'completed' && finishedFull(reads.jobsOf(run.id));
  const at = commits.findIndex((sha) => byCommit.get(sha)!.some(full));
  if (at < 0) return { ok: false, why: 'no earlier commit on main has a finished full heavy run' };
  const x = commits[at]!;
  const off = commits.slice(at + 1).find((sha) => !reads.isAncestor(sha, x));
  if (off) return { ok: false, why: `${short(off)} has older heavy runs on main but is not an ancestor of ${short(x)}: run the full heavy run` };

  const changed = reads.changedFiles(x, t);
  let notTest = changed.filter((path) => !isTestOnlyPath(path));
  // Only a diff of test paths alone is searched for code that reaches them.
  if (!notTest.length) {
    const cache = new Map<string, Referrer[]>();
    const grep = (needle: string) => cache.get(needle) ?? cache.set(needle, reads.referrers(needle)).get(needle)!;
    notTest = changed.flatMap((path) => {
      const by = importer(path, grep);
      return by ? [`${path} (imported or named by ${by})`] : [];
    });
    const runtime = !notTest.length && changed.some((path) => path.startsWith('tests/')) ? runtimeTestImports(grep) : [];
    if (runtime.length) notTest = [`tests/ (${runtime.slice(0, 3).join(', ')} import a path built at run time and name tests/)`];
  }
  if (!changed.length || notTest.length) {
    return { ok: false, why: `the nearest earlier commit with a finished full heavy run on main, ${short(x)}, ${changed.length ? `differs from the tagged commit in ${notTest.slice(0, 5).join(', ')}` : 'has the same files as the tagged commit'}` };
  }

  const runs = byCommit.get(x)!;
  const goingX = runs.find((run) => run.status !== 'completed');
  if (goingX) return { ok: false, why: `heavy run ${goingX.id} on ${short(x)} is still going` };
  const base = runs.filter(full).sort((a, b) => b.id - a.id)[0]!;
  const baseJobs = reads.jobsOf(base.id);
  const shape = baseShape(base, baseJobs, suites);
  if ('why' in shape) return { ok: false, why: shape.why };

  const reasons: string[] = [];
  for (const run of onT) {
    const why = proofShape(run, reads.jobsOf(run.id), baseJobs, shape.failed, suites);
    if (!why) return { ok: true, base, failed: shape.failed, proof: run };
    reasons.push(why);
  }
  const suite = suiteOfJob(shape.failed[0]!, suites)!.name;
  return { ok: false, why: `heavy run ${base.id} on ${short(x)} failed only in ${shape.failed.join(', ')}, and no heavy run on the tagged commit re-ran ${suite} green${reasons.length ? ` (${reasons[0]})` : ''}` };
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
