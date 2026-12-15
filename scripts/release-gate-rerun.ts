/**
 * The release gate's second rule (scripts/ci-heavy.ts gate): a full heavy run
 * red in one lane (one failed job), fixed by a commit that changes only test
 * files, is proven by re-running that lane's suite, not the whole run. The
 * owner was asked on 2026-12-14 (Inbox) "When a full run fails in one lane and
 * the fix touches only test files, may I re-run just that lane and release?"
 * and answered "Yes".
 *
 * The tagged commit T passes when ALL of these hold:
 *  - Base: X is the nearest proper ancestor of T among the commits with a
 *    finished full heavy run on main (its summary job concluded; a partial or
 *    skipped run never makes one). X's newest finished full run B failed in
 *    exactly one job (failure or timed_out), its summary job failing with it.
 *    A second failed job (even in the same suite), or any other job
 *    cancelled, skipped unexpectedly or unfinished, refuses.
 *  - Since B: every other heavy run on main on X or on a commit between X and
 *    T has finished; and each one newer than B was not cancelled (the run or
 *    a job) and, unless it is a partial run, has no failed or timed-out job.
 *  - Diff: X..T is not empty and holds test files only (`isTestOnlyPath`)
 *    that no code reaches by an import: see `importer` and `runtimeTestImports`.
 *  - T's runs: no heavy run on T, on any branch or tag, has a failed,
 *    timed-out or cancelled job in its latest attempt, and none is still
 *    going (the gate waits for it, as for a full run).
 *  - Proof: a finished heavy run on T (on main, or dispatched on the tag)
 *    passed every job B ran in that lane's suite. A partial run (heavy.yml's
 *    `lanes` input) does this by re-running the whole suite.
 *
 * Only a run still going on T makes the gate wait; every other reason is
 * given at once. Runs are matched by GitHub's facts only: workflow file path,
 * repository, event, branch or tag, exact head SHA, and job names and
 * conclusions. A failed read refuses. scripts/release-gate-rerun.test.ts
 * checks it.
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
/** Test code: test files anywhere and everything under tests/. */
const isTestCode = (file: string) => isTestOnlyPath(file) || /\.(test\.tsx?|spec\.ts)$/.test(file);
/** Tests (test code, the quarantine list), Markdown and CI (workflows, scripts/ci-*, this file): they may name a test file. */
const mayName = (file: string) =>
  isTestCode(file) || /\.mdx?$/.test(file) || file === 'tests/e2e/quarantine.json' || file.startsWith('.github/workflows/') || file.startsWith('scripts/ci-') || file === 'scripts/release-gate-rerun.ts';
/** A quoted import specifier ending in `stem` (with an extension or a trailing slash). */
const specifier = (stem: string) => new RegExp(`['"\`](?:[^'"\`\\n]*/)?${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.\\w+|/)?['"\`]`);

/**
 * The first file found that makes `path` more than a test file, or null.
 * Code outside the tests may not import it, directly or through other code
 * that imports it (a quoted specifier ending in a stem, `stemsOf`); any other
 * file (configs, manifests, data) may not name it at all. Tests, Markdown and
 * CI may name it, but code among them that imports it is followed: whatever
 * reaches that code reaches it. `grep(needle)` gives the tracked files whose
 * text holds `needle`. `byCode`: only an import counts, a file naming it does not.
 */
export function importer(path: string, grep: (needle: string) => Referrer[], byCode = false): string | null {
  const reached = [path];
  for (let i = 0; i < reached.length; i++) {
    for (const stem of stemsOf(reached[i]!)) {
      const spec = specifier(stem);
      for (const { file, text } of grep(stem)) {
        if (reached.includes(file)) continue;
        if (mayName(file)) {
          if (CODE.test(file) && spec.test(text)) reached.push(file);
        } else if (CODE.test(file) ? spec.test(text) : !byCode && text.includes(stem)) return file;
      }
    }
  }
  return null;
}

/** A dynamic import or require whose argument is not one plain string. */
const DYNAMIC = /(?<![\w$.])(?:import|require)\s*\((?!\s*(?:'[^'\n]*'|"[^"\n]*"|`[^`$\n]*`)\s*[,)])/;
/** A string that names the tests/ folder (`'tests'`, `'../tests'`). */
const NAMES_TESTS = /['"`](?:[^'"`\n]*\/)?tests['"`]/;

/**
 * Code that may load a file under tests/ by a path it builds at run time (a
 * template string, a variable): code outside the tests with such a dynamic
 * import that mentions tests/ anywhere, and test code with one that code
 * outside the tests reaches by an import, see `importer`. While one exists no
 * change under tests/ is test-only. Only lines that are wholly a `//` comment
 * are left out. The first three found, code outside the tests first.
 */
export function runtimeTestImports(grep: (needle: string) => Referrer[]): string[] {
  const files = new Map<string, string>();
  for (const needle of ['import', 'require']) for (const { file, text } of grep(needle)) files.set(file, text);
  const code = (text: string) => text.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
  const dynamic = [...files].filter(([file, text]) => CODE.test(file) && DYNAMIC.test(code(text)));
  const found: string[] = [];
  for (const [file, text] of [...dynamic.filter(([f]) => !isTestCode(f)), ...dynamic.filter(([f]) => isTestCode(f))]) {
    if (found.length === 3) break;
    if (isTestCode(file) ? importer(file, grep, true) !== null : text.includes('tests/') || NAMES_TESTS.test(text)) found.push(file);
  }
  return found;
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

/** `lane`: the one job that failed on the base run. `going`: the only reason left is a heavy run on T still going. */
export type Rerun = { ok: true; base: Run; lane: string; proof: Run } | { ok: false; why: string; going?: Run };

const heavyFile = (run: Run) => (run.path ?? '').split('@')[0] === HEAVY_PATH;
const heavyRun = (run: Run, repo: string) => heavyFile(run) && run.repository?.full_name === repo && run.head_repository?.full_name === repo && HEAVY_EVENTS.includes(run.event);
const onMain = (run: Run) => run.head_branch === 'main';
const onGateRef = (run: Run, tag?: string) => onMain(run) || (!!tag && run.head_branch === tag && run.event === 'workflow_dispatch');
const short = (sha: string) => sha.slice(0, 9);
const failedJob = (job: Job) => job.conclusion === 'failure' || job.conclusion === 'timed_out';
/** A full run whose summary job concluded (a partial run's pick job ran; a skipped scheduled run's summary skipped). */
const finishedFull = (jobs: Job[]) => !isPartial(jobs) && jobs.some((job) => job.name === HEAVY_GATE && (job.conclusion === 'success' || job.conclusion === 'failure'));

/** The red full run on the base commit: its one failed job, or why it does not qualify. */
function baseShape(run: Run, jobs: Job[], suites: Suite[]): { lane: string } | { why: string } {
  if (isPartial(jobs)) return { why: `heavy run ${run.id} on ${short(run.head_sha)} was a partial run` };
  const failed: string[] = [];
  const odd: string[] = [];
  let summaryJob: Job | undefined;
  for (const job of jobs) {
    if (job.name === HEAVY_GATE) summaryJob = job;
    else if (job.conclusion === 'success' || (job.conclusion === 'skipped' && EXPECTED_SKIPS.includes(job.name))) continue;
    else if (failedJob(job) && suiteOfJob(job.name, suites)) failed.push(job.name);
    else odd.push(`${job.name} (${job.conclusion ?? job.status})`);
  }
  // Its summary job fails with the failed jobs (and passes only without them).
  if (summaryJob?.conclusion !== (failed.length ? 'failure' : 'success')) odd.push(`${HEAVY_GATE} (${summaryJob?.conclusion ?? summaryJob?.status ?? 'missing'})`);
  const missing = suites.filter((s) => !jobs.some((job) => suiteOfJob(job.name, [s])));
  if (missing.length) return { why: `heavy run ${run.id} on ${short(run.head_sha)} has no job of ${missing.map((s) => s.name).join(', ')}` };
  if (odd.length) return { why: `heavy run ${run.id} on ${short(run.head_sha)} is not red only in failed jobs: ${odd.join(', ')}` };
  if (!failed.length) return { why: `heavy run ${run.id} on ${short(run.head_sha)} has no failed job` };
  if (failed.length > 1) return { why: `heavy run ${run.id} on ${short(run.head_sha)} failed in more than one lane (${failed.join(', ')}): run the full heavy run` };
  return { lane: failed[0]! };
}

/** Whether `run` on T passed every job the base ran in the suite of `lane`, none of them skipped; or why not. */
function proofShape(run: Run, jobs: Job[], baseJobs: Job[], lane: string, suites: Suite[]): string | null {
  const suite = suiteOfJob(lane, suites)!;
  const inSuite = (job: Job) => suiteOfJob(job.name, suites) === suite && !EXPECTED_SKIPS.includes(job.name);
  const passed = new Set(jobs.filter((job) => job.conclusion === 'success').map((job) => job.name));
  const missing = new Set([...baseJobs.filter(inSuite), ...jobs.filter((job) => inSuite(job) && job.conclusion === 'skipped')].map((job) => job.name).filter((name) => !passed.has(name)));
  return missing.size ? `heavy run ${run.id} on the tagged commit did not pass ${[...missing].join(', ')}` : null;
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
  // Reasons that waiting cannot change come first, so they are given at once.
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
  const base = byCommit.get(x)!.filter(full).sort((a, b) => b.id - a.id)[0]!;

  // Every other run on X or on a commit between X and T: one unfinished, or
  // newer than the base and cancelled or (a full run) failed, may hide a
  // failure the base does not show (a cancelled run never finishes as full).
  for (const run of commits.slice(0, at + 1).flatMap((sha) => byCommit.get(sha)!)) {
    if (run.id === base.id) continue;
    const where = `heavy run ${run.id} on ${short(run.head_sha)}`;
    if (run.status !== 'completed') return { ok: false, why: `${where} is still going` };
    if (run.id < base.id && run.head_sha === x) continue;
    const jobs = reads.jobsOf(run.id);
    if (run.conclusion === 'cancelled' || jobs.some((job) => job.conclusion === 'cancelled')) return { ok: false, why: `${where}, newer than heavy run ${base.id}, was cancelled: run the full heavy run` };
    if (!isPartial(jobs) && jobs.some(failedJob)) return { ok: false, why: `${where}, newer than heavy run ${base.id}, stopped with a failed job: run the full heavy run` };
  }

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
    if (runtime.length) notTest = [`tests/ (${runtime.join(', ')} may load a file there by a path built at run time)`];
  }
  if (!changed.length || notTest.length) {
    return { ok: false, why: `the nearest earlier commit with a finished full heavy run on main, ${short(x)}, ${changed.length ? `differs from the tagged commit in ${notTest.slice(0, 5).join(', ')}` : 'has the same files as the tagged commit'}` };
  }

  const baseJobs = reads.jobsOf(base.id);
  const shape = baseShape(base, baseJobs, suites);
  if ('why' in shape) return { ok: false, why: shape.why };

  // Every heavy run on T, on any branch or tag: a failed, timed-out or
  // cancelled job in any (its latest attempt, even while it runs) outweighs a
  // green re-run, and one still going is waited for. Only a run on main or on
  // the tag is the proof.
  const onT = reads.runsOn(t).filter((run) => run.head_sha === t && heavyFile(run)).sort((a, b) => b.id - a.id);
  for (const run of onT) {
    const red = reads.jobsOf(run.id).filter((job) => failedJob(job) || job.conclusion === 'cancelled');
    if (red.length) return { ok: false, why: `heavy run ${run.id} on the tagged commit has ${red.map((job) => `${job.name} (${job.conclusion})`).join(', ')}` };
  }
  const going = onT.find((run) => run.status !== 'completed');
  if (going) return { ok: false, why: `heavy run ${going.id} on the tagged commit is still going`, going };

  const reasons: string[] = [];
  for (const run of onT.filter((run) => heavyRun(run, repo) && onGateRef(run, tag))) {
    const why = proofShape(run, reads.jobsOf(run.id), baseJobs, shape.lane, suites);
    if (!why) return { ok: true, base, lane: shape.lane, proof: run };
    reasons.push(why);
  }
  const suite = suiteOfJob(shape.lane, suites)!.name;
  return { ok: false, why: `heavy run ${base.id} on ${short(x)} failed only in ${shape.lane}, and no heavy run on the tagged commit re-ran ${suite} green${reasons.length ? ` (${reasons[0]})` : ''}` };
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
