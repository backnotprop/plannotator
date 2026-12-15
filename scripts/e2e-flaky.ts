/**
 * Browser tests that failed and then passed on their one retry in CI, written
 * down, and the heavy run's rule on them (the owner, 2026-12-15, "Yes, retry
 * once": "a test that passes the second time is listed as flaky and the run
 * stays green; the same test flaky twice in a row turns it red").
 *
 *   bun run scripts/e2e-flaky.ts record <label> <report dir> <out.json>  # a shard, or the smoke
 *   bun run scripts/e2e-flaky.ts heavy <records dir> <out.json>          # heavy.yml's heavy-ci job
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
 * `heavy-flaky-<attempt>` artifact, the latest attempt) fails the step, and
 * with it `Heavy CI (all green)`: the step is FLAKY_STEP (scripts/ci-heavy.ts),
 * whose conclusion the release gate reads (scripts/release-gate-rerun.ts). A previous record that cannot
 * be read is said, never turned red. Every run writes its own record; only a
 * full run's is read later (a partial run, `lanes`, is never "the previous
 * full run", but is judged against one like any other run). A re-run attempt
 * is judged against the same previous run as its first attempt.
 *
 * scripts/e2e-flaky.test.ts checks the decisions.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HEAVY_GATE, isPartial, pagedJobs, type Job, type Run } from './ci-heavy';

/** How many heavy runs on main are read, newest first, for the previous finished full run. */
export const PREVIOUS_LOOKBACK = 50;

export type Flaky = { id: string; error: string };
/** One shard's (or the smoke's) record. */
export type ShardRecord = { label: string; attempt: number; tests: Flaky[]; note: string };
/** A heavy run's record, kept for the next run. */
export type HeavyRecord = { run: number; attempt: number; sha: string; partial: boolean; tests: Flaky[]; notes: string[] };
export type Previous = { run: number; tests: Flaky[] } | { error: string };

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

/** The record with the highest attempt among a run's `heavy-flaky-<attempt>` records. */
export function latestHeavy(records: HeavyRecord[]): HeavyRecord | null {
  return records.reduce<HeavyRecord | null>((best, r) => (!best || r.attempt > best.attempt ? r : best), null);
}

const md = (text: string) => text.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!);

/**
 * The heavy run's verdict on its flaky tests. `records`: this run's shard and
 * smoke records (null when they could not be read). Red only when a test is
 * flaky now and in the previous record, which was read.
 */
export function judge(records: ShardRecord[] | null, previous: Previous, self: { run: number; attempt: number; sha: string; partial: boolean }): { red: boolean; twice: Flaky[]; lines: string[]; record: HeavyRecord } {
  const latest = latestRecords(records ?? []);
  const notes = latest.filter((r) => r.note).map((r) => `${r.label}: ${r.note}`);
  if (records === null) notes.push("this run's flaky records could not be read");
  const tests = latest.flatMap((r) => r.tests.map((t) => ({ ...t, label: r.label })));
  const record: HeavyRecord = { ...self, tests: tests.map(({ id, error }) => ({ id, error })), notes };
  const lines = [`### Flaky: passed on the second try (${tests.length})`, ''];
  if (!tests.length) lines.push(records === null ? 'Not known: the records could not be read.' : latest.length ? 'None.' : 'No browser suite ran in this run.');
  for (const t of tests) lines.push(`- ${md(t.id)} (${t.label}): ${md(t.error)}`);
  for (const n of notes) lines.push('', `Note: ${md(n)}.`);
  lines.push('');
  if ('error' in previous) {
    lines.push(`The previous full heavy run's flaky record could not be read (${md(previous.error)}), so no test is judged flaky twice in a row.`);
    return { red: false, twice: [], lines, record };
  }
  const before = new Set(previous.tests.map((t) => t.id));
  const twice = record.tests.filter((t) => before.has(t.id));
  if (!twice.length) {
    lines.push(`None of them was flaky in the previous full heavy run on main (run ${previous.run}).`);
    return { red: false, twice, lines, record };
  }
  lines.push(`**Flaky twice in a row** (also in heavy run ${previous.run}), so this run is red:`, '', ...twice.map((t) => `- **${md(t.id)}**`), '', 'Fix the test, or quarantine it (tests/e2e/quarantine.json). Re-running only this job gives the same verdict.');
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

/** The previous finished full heavy run on main and its record, or why it cannot be read. */
function readPrevious(repo: string, selfId: number, dir: string): Previous {
  try {
    const runs = (JSON.parse(gh(['api', `repos/${repo}/actions/workflows/heavy.yml/runs?branch=main&status=completed&per_page=${PREVIOUS_LOOKBACK}`])) as { workflow_runs: Run[] }).workflow_runs;
    const jobsOf = (id: number) => pagedJobs((n) => JSON.parse(gh(['api', `repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100&page=${n}`])) as { jobs: Job[] });
    const prev = previousFullRun(runs, selfId, jobsOf);
    if (!prev) return { error: `no finished full heavy run on main among the last ${runs.length}` };
    const into = join(dir, String(prev.id));
    try {
      gh(['run', 'download', String(prev.id), '-R', repo, '-p', 'heavy-flaky-*', '-D', into]);
    } catch (e) {
      return { error: `heavy run ${prev.id} has no flaky record (${String(e).split('\n')[0]})` };
    }
    const rec = latestHeavy(jsonFiles<HeavyRecord>(into));
    return rec ? { run: prev.id, tests: rec.tests } : { error: `heavy run ${prev.id} has no flaky record` };
  } catch (e) {
    return { error: String(e).split('\n')[0]! };
  }
}

/** `heavy`: the list across the run, its record, and the twice-in-a-row verdict (exit 1 when red). */
function heavy(recordsDir: string, out: string): number {
  const env = process.env;
  const self = { run: Number(env.GITHUB_RUN_ID), attempt: Number(env.GITHUB_RUN_ATTEMPT ?? 1), sha: env.GITHUB_SHA ?? '', partial: Boolean(env.LANES?.trim()) };
  let records: ShardRecord[] | null;
  try {
    records = jsonFiles<ShardRecord>(recordsDir);
  } catch {
    records = null;
  }
  // A browser suite ran but left no record here: the download failed, not "nothing was flaky".
  const needs = JSON.parse(env.NEEDS ?? '{}') as Record<string, { result?: string }>;
  if (records?.length === 0 && ['inbox-e2e', 'browser-smoke'].some((id) => ['success', 'failure'].includes(needs[id]?.result ?? ''))) records = null;
  const previous = readPrevious(env.GITHUB_REPOSITORY ?? '', self.run, join(dirname(out), 'previous'));
  const v = judge(records, previous, self);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(v.record, null, 1)}\n`);
  write(v.lines);
  if (v.red) console.log(`::error title=Flaky twice in a row::${v.twice.length} browser test(s) flaky in this run and the previous full heavy run; see this job's summary.`);
  return v.red ? 1 : 0;
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'record' && rest.length === 3) record(rest[0]!, rest[1]!, rest[2]!);
  else if (cmd === 'heavy' && rest.length === 2) process.exit(heavy(rest[0]!, rest[1]!));
  else {
    console.error('usage: bun run scripts/e2e-flaky.ts record <label> <report dir> <out.json> | heavy <records dir> <out.json>');
    process.exit(2);
  }
}
