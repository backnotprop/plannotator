/**
 * Browser tests that failed and then passed on their one retry in CI, written
 * down, and the heavy run's rule on them (the owner, 2026-12-15, "Yes, retry
 * once": "a test that passes the second time is listed as flaky and the run
 * stays green; the same test flaky twice in a row turns it red").
 *
 *   bun run scripts/e2e-flaky.ts record <label> <report dir> <out.json>  # a shard, or the smoke
 *   bun run scripts/e2e-flaky.ts heavy <records dir> <own dir> <out.json> # heavy.yml's heavy-ci job
 *
 * Only the full run's shards (inbox-e2e.yml) and Browser smoke retry
 * (`--retries=1`, scripts/ci-e2e-shard.ts); playwright.config.ts keeps 0, so a
 * local run and the hunt's probes (scripts/ci-e2e-main.ts) see the raw result.
 *
 * `record`: the flaky tests of every Playwright JSON report in the folder
 * (the shard's run, and shard 1's update specs), each with the first line of
 * its first error. Printed to the log and the step summary, on a green shard
 * too, and kept as the shard's `e2e-flaky-<label>-<attempt>` artifact.
 *
 * `heavy`: one "Flaky: passed on the second try" list across every shard
 * (each shard's latest attempt), in the heavy-ci job's summary. A test flaky
 * in this run and in the previous finished full heavy run on main (its
 * `heavy-flaky-<attempt>` artifacts, every attempt's list together) fails the step, and
 * with it `Heavy CI (all green)`: the step is FLAKY_STEP (scripts/ci-heavy.ts),
 * whose conclusion the release gate reads (scripts/release-gate-rerun.ts). A previous record that cannot
 * be read is said, never turned red. Every run writes its own record; only a
 * full run's is read later (a partial run, `lanes`, is never "the previous
 * full run", but is judged against one like any other run). A re-run attempt
 * is judged against the run its first attempt read (`previousRun` in this
 * run's own earlier record), so re-running only the heavy-ci job gives the
 * same verdict. A record is `complete` only when every shard and smoke job
 * that ran left one with a report; what is missing is named, never read as
 * "not flaky".
 *
 * scripts/e2e-flaky.test.ts checks the decisions.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HEAVY_GATE, isPartial, isShardJob, pagedJobs, type Job, type Run } from './ci-heavy';

/** Browser smoke's job, as browser-smoke.yml names it (`Browser smoke / …` in a heavy run). */
export const SMOKE_JOB = 'Browser smoke (Inbox core paths against the compiled binary)';
/** How many heavy runs on main are read, newest first, for the previous finished full run. */
export const PREVIOUS_LOOKBACK = 50;

export type Flaky = { id: string; error: string };
/** One shard's (or the smoke's) record. */
export type ShardRecord = { label: string; attempt: number; tests: Flaky[]; note: string };
/** A heavy run's record, kept for the next run. */
/** `previousRun`: the run it was judged against, null when there was none, absent when the lookup failed. */
export type HeavyRecord = { run: number; attempt: number; sha: string; partial: boolean; previousRun?: number | null; complete: boolean; tests: Flaky[]; notes: string[] };
/** The previous full run's flaky tests (every attempt's), or why they cannot be read (`run`: the run when found, null when there is none). */
export type Previous = { run: number; tests: Flaky[]; complete: boolean; notes: string[] } | { error: string; run?: number | null };

type Result = { status?: string; error?: { message?: string }; errors?: { message?: string }[] };
type Test = { projectName?: string; status?: string; results?: Result[] };
type Spec = { title?: string; file?: string; tests?: Test[] };
type Suite = { title?: string; file?: string; specs?: Spec[]; suites?: Suite[] };
export type Report = { suites?: Suite[] };

const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/** The first non-empty line of a failed attempt's error, without colour codes, at most 200 characters. */
export function firstErrorLine(result: Result | undefined): string {
  const message = result?.error?.message ?? result?.errors?.[0]?.message ?? '';
  const line = message.replace(ANSI, '').split('\n').map((l) => l.trim()).find(Boolean);
  if (!line) return `(${result?.status ?? 'failed'}, no error message)`;
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** The tests of a Playwright JSON report that failed and then passed on a retry (`flaky`), by `[project] file › describe › title`. */
export function flakyTests(report: Report): Flaky[] {
  const out: Flaky[] = [];
  const walk = (suite: Suite, path: string[], file: string) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        if (t.status !== 'flaky') continue;
        const failed = (t.results ?? []).find((r) => r.status !== 'passed' && r.status !== 'skipped');
        out.push({ id: `[${t.projectName ?? '?'}] ${[spec.file ?? file, ...path, spec.title ?? ''].join(' › ')}`, error: firstErrorLine(failed) });
      }
    }
    for (const child of suite.suites ?? []) walk(child, [...path, child.title ?? ''], child.file ?? file);
  };
  // A top-level suite is a spec file; its title is the file's path.
  for (const suite of report.suites ?? []) walk(suite, [], suite.file ?? suite.title ?? '?');
  return out;
}

/** Each label's latest attempt: a shard re-run in a later attempt replaces its earlier record. */
export function latestRecords(records: ShardRecord[]): ShardRecord[] {
  const by = new Map<string, ShardRecord>();
  for (const r of records) if ((by.get(r.label)?.attempt ?? 0) < r.attempt) by.set(r.label, r);
  return [...by.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

/** The previous finished full heavy run on main: completed before `selfId`, not partial, its `Heavy CI (all green)` passed or failed. */
export function previousFullRun(runs: Run[], selfId: number, jobsOf: (id: number) => Job[]): Run | null {
  for (const run of [...runs].sort((a, b) => b.id - a.id)) {
    if (run.id >= selfId || run.head_branch !== 'main' || !['schedule', 'workflow_dispatch'].includes(run.event) || run.status !== 'completed') continue;
    const jobs = jobsOf(run.id);
    if (!isPartial(jobs) && jobs.some((j) => j.name === HEAVY_GATE && (j.conclusion === 'success' || j.conclusion === 'failure'))) return run;
  }
  return null;
}

/**
 * The labels whose record this run must hold: each browser suite shard (`shard-<k>`) and the smoke job that ran (not
 * skipped). A job that ran and left no record (timed out, its record step failed) makes the run's list incomplete.
 */
export function expectedLabels(jobs: Job[]): string[] {
  const out: string[] = [];
  for (const job of jobs) {
    if (job.conclusion === null || job.conclusion === 'skipped') continue;
    const k = isShardJob(job.name) ? /, (\d+)\/\d+\)$/.exec(job.name)?.[1] : undefined;
    if (k) out.push(`shard-${k}`);
    else if (job.name === SMOKE_JOB || job.name.endsWith(` / ${SMOKE_JOB}`)) out.push('smoke');
  }
  return [...new Set(out)];
}

/** A run's records, every attempt: the union of their flaky tests. Complete when one attempt's list was. */
export function previousOf(run: number, records: HeavyRecord[]): Previous {
  if (!records.length) return { error: `heavy run ${run} has no flaky record` };
  const tests = new Map<string, Flaky>();
  for (const r of records) for (const t of r.tests) if (!tests.has(t.id)) tests.set(t.id, t);
  const complete = records.some((r) => r.complete === true);
  return { run, tests: [...tests.values()], complete, notes: complete ? [] : [...new Set(records.flatMap((r) => r.notes))] };
}

/**
 * The previous run a re-run attempt is judged against: the one its first attempt read (`previousRun` in this run's
 * earliest record), so a later run or a re-run of that one cannot change the verdict. `undefined`: not pinned (a first
 * attempt, or no earlier record of this run), look it up.
 */
export function pinnedPrevious(own: HeavyRecord[], attempt: number): number | null | undefined {
  const earlier = own.filter((r) => r.attempt < attempt && r.previousRun !== undefined).sort((a, b) => a.attempt - b.attempt);
  return earlier[0]?.previousRun;
}

const md = (text: string) => text.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!);

type Self = { run: number; attempt: number; sha: string; partial: boolean };

/**
 * The heavy run's verdict on its flaky tests. `records`: this run's shard and smoke records (null when they could not
 * be read); `expected`: the labels that must have one (null when the jobs could not be read). Red only when a test is
 * flaky now and in the previous record; a record that is missing or incomplete is said, never turned red.
 */
export function judge(records: ShardRecord[] | null, expected: string[] | null, previous: Previous, self: Self): { red: boolean; twice: Flaky[]; lines: string[]; record: HeavyRecord } {
  const latest = latestRecords(records ?? []);
  const notes = latest.filter((r) => r.note).map((r) => `${r.label}: ${r.note}`);
  if (records === null) notes.push("this run's flaky records could not be read");
  else if (expected === null) notes.push("this run's jobs could not be read, so a shard with no record would not be noticed");
  else for (const label of expected) if (!latest.some((r) => r.label === label)) notes.push(`${label}: no record`);
  // One entry per test: the smoke and a shard may both report it.
  const byId = new Map<string, Flaky & { labels: string[] }>();
  for (const r of latest) for (const t of r.tests) byId.has(t.id) ? byId.get(t.id)!.labels.push(r.label) : byId.set(t.id, { ...t, labels: [r.label] });
  const tests = [...byId.values()];
  const record: HeavyRecord = {
    ...self,
    previousRun: previous.run,
    complete: notes.length === 0,
    tests: tests.map(({ id, error }) => ({ id, error })),
    notes,
  };
  const lines = [`### Flaky: passed on the second try (${tests.length})`, ''];
  if (!tests.length) lines.push(records === null ? 'Not known: the records could not be read.' : latest.length || notes.length ? 'None.' : 'No browser suite ran in this run.');
  for (const t of tests) lines.push(`- ${md(t.id)} (${t.labels.join(', ')}): ${md(t.error)}`);
  for (const n of notes) lines.push('', `Note: ${md(n)}.`);
  lines.push('');
  if ('error' in previous) {
    lines.push(`The previous full heavy run's flaky record could not be read (${md(previous.error)}), so no test is judged flaky twice in a row.`);
    return { red: false, twice: [], lines, record };
  }
  const before = new Set(previous.tests.map((t) => t.id));
  const twice = record.tests.filter((t) => before.has(t.id));
  const gap = previous.complete ? '' : `Heavy run ${previous.run}'s record is incomplete (${md(previous.notes.join('; ') || 'not marked complete')}): a test flaky there but not listed cannot be judged.`;
  if (!twice.length) {
    lines.push(gap ? `None of them is in heavy run ${previous.run}'s record. ${gap}` : `None of them was flaky in the previous full heavy run on main (run ${previous.run}).`);
    return { red: false, twice, lines, record };
  }
  lines.push(`**Flaky twice in a row** (also in heavy run ${previous.run}), so this run is red:`, '', ...twice.map((t) => `- **${md(t.id)}**`), '', 'Fix the test, or quarantine it (tests/e2e/quarantine.json). Re-running only this job gives the same verdict.', ...(gap ? ['', gap] : []));
  return { red: true, twice, lines, record };
}

/** Every `*.json` file under `dir` (two levels: an artifact per folder), parsed. Throws on a file that does not parse. */
function jsonFiles<T>(dir: string): T[] {
  if (!existsSync(dir)) return [];
  const out: T[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...jsonFiles<T>(path));
    else if (name.endsWith('.json')) out.push(JSON.parse(readFileSync(path, 'utf8')) as T);
  }
  return out;
}

function write(lines: string[]): void {
  // Each line starts with text of ours, never `::`, so a title cannot be read as a workflow command.
  console.log(lines.map((l) => (l.startsWith('::') ? ` ${l}` : l)).join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

/** `record`: the flaky tests of the reports in `reportDir`; never fails the shard. */
function record(label: string, reportDir: string, out: string): void {
  const attempt = Number(process.env.GITHUB_RUN_ATTEMPT ?? 1);
  const rec: ShardRecord = { label, attempt, tests: [], note: '' };
  try {
    const reports = jsonFiles<Report>(reportDir);
    rec.tests = reports.flatMap(flakyTests);
    if (!reports.length) rec.note = 'no Playwright report: the specs did not run to the end';
  } catch (e) {
    rec.note = `a report could not be read: ${String(e).split('\n')[0]}`;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(rec, null, 1)}\n`);
  write([`### Flaky: passed on the second try, ${label} (${rec.tests.length})`, '', ...(rec.tests.length ? rec.tests.map((t) => `- ${md(t.id)}: ${md(t.error)}`) : ['None.']), ...(rec.note ? ['', `Note: ${md(rec.note)}.`] : [])]);
}

function gh(args: string[]): string {
  const r = Bun.spawnSync(['gh', ...args], { stdin: 'ignore' });
  if (r.exitCode !== 0) throw new Error(`gh ${args[0]} ${args[1] ?? ''}: ${r.stderr.toString().trim().split('\n')[0]}`);
  return r.stdout.toString();
}

const api = (repo: string, path: string) => JSON.parse(gh(['api', `repos/${repo}/${path}`]));
const jobsOf = (repo: string) => (id: number) => pagedJobs((n) => api(repo, `actions/runs/${id}/jobs?filter=latest&per_page=100&page=${n}`) as { jobs: Job[] });

/** The previous full heavy run (`pin`, or the newest finished one before this run) and every attempt's record of it. */
function readPrevious(repo: string, selfId: number, pin: number | null | undefined, dir: string): Previous {
  if (pin === null) return { error: "this run's first attempt found no finished full heavy run on main before it", run: null };
  let id = pin;
  try {
    if (id === undefined) {
      const runs = (api(repo, `actions/workflows/heavy.yml/runs?branch=main&status=completed&per_page=${PREVIOUS_LOOKBACK}`) as { workflow_runs: Run[] }).workflow_runs;
      const prev = previousFullRun(runs, selfId, jobsOf(repo));
      if (!prev) return { error: `no finished full heavy run on main among the last ${runs.length}`, run: null };
      id = prev.id;
    }
    const into = join(dir, String(id));
    try {
      gh(['run', 'download', String(id), '-R', repo, '-p', 'heavy-flaky-*', '-D', into]);
    } catch (e) {
      return { error: `heavy run ${id} has no flaky record (${String(e).split('\n')[0]})`, run: id };
    }
    const p = previousOf(id, jsonFiles<HeavyRecord>(into));
    return 'error' in p ? { ...p, run: id } : p;
  } catch (e) {
    return { error: String(e).split('\n')[0]!, ...(id !== undefined ? { run: id } : {}) };
  }
}

/** `heavy`: the list across the run, its record, and the twice-in-a-row verdict (exit 1 when red, `verdict=twice` out). */
function heavy(recordsDir: string, ownDir: string, out: string): number {
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY ?? '';
  const self: Self = { run: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT ?? 1), sha: env.GITHUB_SHA ?? '', partial: Boolean(env.LANES?.trim()) };
  let records: ShardRecord[] | null;
  try {
    records = jsonFiles<ShardRecord>(recordsDir);
  } catch {
    records = null;
  }
  let expected: string[] | null;
  try {
    expected = expectedLabels(jobsOf(repo)(self.run));
  } catch {
    expected = null;
  }
  let pin: number | null | undefined;
  try {
    pin = pinnedPrevious(jsonFiles<HeavyRecord>(ownDir), self.attempt);
  } catch {
    pin = undefined;
  }
  const previous = readPrevious(repo, self.run, pin, join(dirname(out), 'previous'));
  const v = judge(records, expected, previous, self);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(v.record, null, 1)}\n`);
  write(v.lines);
  if (v.red) {
    console.log(`::error title=Flaky twice in a row::${v.twice.length} browser test(s) flaky in this run and the previous full heavy run; see this job's summary.`);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, 'verdict=twice\n');
  }
  return v.red ? 1 : 0;
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'record' && rest.length === 3) record(rest[0]!, rest[1]!, rest[2]!);
  else if (cmd === 'heavy' && rest.length === 3) process.exit(heavy(rest[0]!, rest[1]!, rest[2]!));
  else {
    console.error('usage: bun run scripts/e2e-flaky.ts record <label> <report dir> <out.json> | heavy <records dir> <own records dir> <out.json>');
    process.exit(2);
  }
}
