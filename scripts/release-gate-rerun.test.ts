/**
 * The release gate's test-only fix rule (scripts/release-gate-rerun.ts). A
 * wrong "yes" publishes a release whose product code a full heavy run never
 * proved; a wrong "no" makes a one-test fix cost the whole heavy run again.
 */
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EXPECTED_SKIPS, FLAKY_STEP, HEAVY_GATE, OLD_BLAME_JOB, PICK_JOB, RUN_PAGES, gateReads, gateRun, gateVerdict, type Job, type Run } from './ci-heavy';
import { RANGE_COMMITS, importer, isTestOnlyPath, pickSuites, rerunVerdict, runtimeTestImports, suitesOf, type Reads, type Referrer } from './release-gate-rerun';
import { realProcessTimeout } from '../tests/helpers/real-process-timeout';
realProcessTimeout();

const REPO = 'acme/plannotator';
const T = 't'.repeat(40);
const X = 'x'.repeat(40);
const Y = 'y'.repeat(40);
const W = 'w'.repeat(40);
const F = 'f'.repeat(40);
const suites = suitesOf(readFileSync(join(resolve(import.meta.dir, '..'), '.github/workflows/heavy.yml'), 'utf8'));

const run = (id: number, sha: string, over: Partial<Run> = {}): Run => ({
  id, event: 'workflow_dispatch', head_branch: 'main', head_sha: sha, status: 'completed', conclusion: 'failure',
  path: '.github/workflows/heavy.yml', repository: { full_name: REPO }, head_repository: { full_name: REPO }, ...over,
});
const job = (name: string, conclusion: string | null): Job => ({ name, status: conclusion ? 'completed' : 'in_progress', conclusion });
const UNIT4 = 'Test / Unit tests (unit-4)';
const UNIT3 = 'Test / Unit tests (unit-3)';
const SHARD3 = 'Inbox window e2e / Inbox window (Playwright against the compiled binary, 3/16)';
const PARTIAL_GATE = 'Heavy CI (partial run)';

/** A full run's jobs: two per suite (Test's unit-3 and unit-4, e2e's shard 3), all passed unless `failed` names them; its summary job as `summary` says, else red with them. */
function fullJobs(failed: Record<string, string | null> = {}, summary?: string | null): Job[] {
  const names = suites.flatMap((s) => (s.id === 'test' ? [UNIT3, UNIT4] : s.id === 'inbox-e2e' ? [SHARD3, `${s.name} / build`] : [`${s.name} / a`, `${s.name} / b`]));
  const red = Object.keys(failed).length > 0;
  return [
    ...EXPECTED_SKIPS.map((name) => job(name, 'skipped')),
    ...names.map((name) => job(name, name in failed ? failed[name]! : 'success')),
    job(HEAVY_GATE, summary !== undefined ? summary : red ? 'failure' : 'success'),
  ];
}

/** A partial run's jobs: the picked suites in full, every other suite skipped; its summary as `summary` says, else red with `failed`. */
function partialJobs(picked: string[], failed: Record<string, string | null> = {}, summary?: string | null): Job[] {
  const full = fullJobs().filter((j) => j.name !== HEAVY_GATE && j.name !== PICK_JOB);
  const inPicked = (name: string) => picked.some((id) => name.startsWith(`${suites.find((s) => s.id === id)!.name} / `));
  return [
    job(PICK_JOB, 'success'),
    ...full.filter((j) => EXPECTED_SKIPS.includes(j.name) || inPicked(j.name)).map((j) => job(j.name, j.name in failed ? failed[j.name]! : j.conclusion)),
    ...suites.filter((s) => !picked.includes(s.id)).map((s) => job(s.name, 'skipped')),
    job(PARTIAL_GATE, summary !== undefined ? summary : Object.keys(failed).length ? 'failure' : 'success'),
  ];
}

/** `main`: the runs on main (the gate's list for X); `onT`: runs on T; `other`: runs on other branches or tags. `runsOn` gives a commit's runs from all three. `chain`: history, oldest first. */
type World = { main: Run[]; onT: Run[]; other?: Run[]; jobs: Record<number, Job[]>; chain?: string[]; changed?: Record<string, string[]>; files?: Referrer[] };

const grepIn = (files: Referrer[]) => (needle: string) => files.filter((f) => f.text.includes(needle));

function reads(w: World): Reads {
  const chain = w.chain ?? [W, X, T];
  const all = [...w.main, ...w.onT, ...(w.other ?? [])];
  return {
    runsOn: (sha) => all.filter((r) => r.head_sha === sha),
    mainRuns: () => w.main,
    jobsOf: (id) => w.jobs[id] ?? [],
    isAncestor: (a, b) => chain.includes(a) && chain.indexOf(a) <= chain.indexOf(b),
    between: (a, b) => chain.slice(chain.indexOf(a) + 1, chain.indexOf(b) + 1),
    changedFiles: (a) => w.changed?.[a] ?? (a === W ? ['package.json', 'packages/inbox/thing.test.tsx'] : ['packages/inbox/thing.test.tsx']),
    referrers: grepIn(w.files ?? []),
  };
}

/** The 2026-12-14 case: the bump X red only in unit-4, a test-only fix, Test re-run green on T. */
const base = (over: Partial<World> = {}): World => ({
  main: [run(20, X), run(10, W, { conclusion: 'success' })],
  onT: [run(30, T, { conclusion: 'success' })],
  jobs: { 20: fullJobs({ [UNIT4]: 'failure' }), 10: fullJobs(), 30: partialJobs(['test']) },
  ...over,
});
/** X, then Y, then T: `y` are runs on main on Y, `jobs` theirs. */
const between = (y: Run[], jobs: Record<number, Job[]>, over: Partial<World> = {}) =>
  base({ chain: [W, X, Y, T], main: [...y, run(20, X), run(10, W, { conclusion: 'success' })], jobs: { ...base().jobs, ...jobs }, ...over });
const verdict = (w: World, tag?: string) => rerunVerdict(T, suites, reads(w), REPO, tag);
const refused = (w: World, tag?: string) => {
  const v = verdict(w, tag);
  expect(v.ok).toBe(false);
  expect(v.ok === false && v.going, 'refused at once, not waited for').toBeUndefined();
  return v.ok ? '' : v.why;
};
const waited = (w: World) => {
  const v = verdict(w);
  return v.ok === false ? v.going?.id : undefined;
};

describe('test files, for the release gate', () => {
  test('test files, specs and tests/ count; CI, scripts, manifests, lockfiles, configs, the quarantine list and source never do', () => {
    for (const path of ['packages/inbox/thing.test.tsx', 'packages/server/a.test.ts', 'tests/e2e/inbox-x.spec.ts', 'tests/helpers/focus.ts', 'tests/e2e/shard-times.json', 'tests/dom-test-list.txt', 'tests/test-fixtures/a/b.json']) {
      expect(isTestOnlyPath(path), path).toBe(true);
    }
    for (const path of ['packages/inbox/thing.tsx', 'scripts/ci-affected.ts', 'scripts/ci-heavy.test.ts', '.github/workflows/heavy.yml', 'package.json', 'apps/hook/package.json', 'bun.lock', 'tests/bunfig.toml', 'tests/e2e/playwright.config.ts', 'tsconfig.json', 'packages/ui/test-setup/happy-dom.ts', 'packages/inbox/feedbackSearch.data.json', 'apps/x/thing.test.tsx.snap', 'tests/e2e/quarantine.json']) {
      expect(isTestOnlyPath(path), path).toBe(false);
    }
  });

  test('a test path that code reaches by import (directly, through tests/, or as a folder), or a config names, is not a test file', () => {
    const helper = 'tests/helpers/fake-clock.ts';
    const by = (files: Referrer[], path = helper) => importer(path, grepIn(files));
    expect(by([
      { file: 'packages/inbox/a.test.tsx', text: "import { clock } from '../../tests/helpers/fake-clock';" },
      { file: 'docs/agent-guides/x.md', text: 'use tests/helpers/fake-clock.ts' },
      { file: '.github/workflows/test.yml', text: 'bun test tests/helpers/fake-clock.ts' },
      { file: 'packages/server/clock.ts', text: '// see tests/helpers/fake-clock.ts for the stand-in' },
    ]), 'tests, docs and CI may name it').toBeNull();
    expect(by([{ file: 'packages/server/clock.ts', text: "export { clock } from '../../tests/helpers/fake-clock.ts';" }])).toBe('packages/server/clock.ts');
    expect(by([{ file: 'apps/hook/bunfig.toml', text: 'preload = ["../../tests/helpers/fake-clock.ts"]' }])).toBe('apps/hook/bunfig.toml');
    const indirect = [{ file: 'tests/helpers/time.ts', text: "export * from './fake-clock';" }, { file: 'packages/server/clock.ts', text: "import { at } from '../../tests/helpers/time';" }];
    expect(by(indirect), 'product -> tests/helpers/time.ts -> the helper').toBe('packages/server/clock.ts');
    expect(by([{ file: 'packages/server/agent.ts', text: "import { fake } from '../../tests/helpers/fake-pi';" }], 'tests/helpers/fake-pi/index.ts'), 'a folder import').toBe('packages/server/agent.ts');
    const throughCi = [{ file: 'scripts/ci-x.ts', text: "export * from '../tests/helpers/fake-clock';" }, { file: 'packages/server/run.ts', text: "import { at } from '../../scripts/ci-x';" }];
    expect(by(throughCi), 'product -> scripts/ci-x.ts (may name it, but is followed) -> the helper').toBe('packages/server/run.ts');
  });

  test('code that may load a file under tests/ by a path built at run time', () => {
    const rt = (...files: Referrer[]) => runtimeTestImports(grepIn(files));
    expect(rt({ file: 'packages/server/a.ts', text: 'const m = await import(`../../tests/helpers/${name}`);' })).toEqual(['packages/server/a.ts']);
    expect(rt({ file: 'packages/server/b.ts', text: "const p = join(root, 'tests', name);\nrequire(p);" })).toEqual(['packages/server/b.ts']);
    expect(rt({ file: 'packages/server/space.ts', text: 'const m = await import (`../../tests/helpers/${name}`);' }), 'a space before the paren').toEqual(['packages/server/space.ts']);
    expect(rt({ file: 'packages/server/comment.ts', text: '/* x */ await import(`../../tests/${name}`);' }), 'code after a block comment').toEqual(['packages/server/comment.ts']);
    const loader = { file: 'tests/helpers/loader.ts', text: 'export const load = (n: string) => import(`./fixtures/${n}`);' };
    expect(rt(loader, { file: 'packages/server/fixtures.ts', text: "import { load } from '../../tests/helpers/loader';" }), 'a tests/ helper that product code imports').toEqual(['tests/helpers/loader.ts']);
    expect(rt(
      loader,
      { file: 'packages/inbox/seam.ts', text: "const seam: string = '../guide/PlatformPost.tsx';\nawait import(seam);" },
      { file: 'packages/server/c.ts', text: "await import('../../tests/helpers/x');" },
      { file: 'packages/ui/m.ts', text: "// a fresh import(x); see tests/entry-assets.test.ts\nimport('mermaid');" },
      { file: 'packages/inbox/x.test.ts', text: 'await import(`../../tests/${f}`);' },
    ), 'no tests/ path, a plain string, a // comment, test code no product code reaches').toEqual([]);
  });
});

describe('the release gate: a test-only fix re-runs the failed lane\'s suite', () => {
  test('accepts a red run on the nearest earlier full run, a test-only diff since, and the failed job\'s suite re-run green on T', () => {
    expect(gateRun([run(31, T, { conclusion: 'success' })], T, () => fullJobs(), undefined)?.id, 'a full green run on T is the first rule').toBe(31);
    const v = verdict(base());
    expect(v).toMatchObject({ ok: true, lane: UNIT4 });
    expect(v.ok && [v.base.id, v.proof.id]).toEqual([20, 30]);
    expect(verdict(base({ onT: [run(30, T, { conclusion: 'success', head_branch: 'v1.2.3' })] }), 'v1.2.3').ok, 'the re-run dispatched on the tag').toBe(true);
    expect(gateRun(base().onT, T, (id) => base().jobs[id]!, undefined), 'the partial run is never a full green run').toBeNull();
    expect(verdict(base({ jobs: { ...base().jobs, 20: fullJobs({ [UNIT4]: 'timed_out' }) } })).ok, 'a timed-out job on X is a failed job').toBe(true);
    const secondFix = base({ main: [run(25, F), run(20, X), run(10, W, { conclusion: 'success' })], chain: [W, X, F, T], jobs: { ...base().jobs, 25: partialJobs(['test'], { [UNIT4]: 'failure' }) } });
    expect(verdict(secondFix).ok, 'a first fix whose partial run failed in the lane again: a second fix works').toBe(true);
  });

  test('the e2e blame moved out of the heavy run: a red base from before (its blame job ran there) still qualifies, and runs since need no blame job', () => {
    const withoutBlame = (jobs: Job[]) => jobs.filter((j) => j.name !== OLD_BLAME_JOB);
    const oldBase = fullJobs({ [SHARD3]: 'failure' }).map((j) => (j.name === OLD_BLAME_JOB ? job(j.name, 'success') : j));
    const rerun = withoutBlame(partialJobs(['inbox-e2e']));
    expect(verdict(base({ jobs: { ...base().jobs, 20: oldBase, 30: rerun } }))).toMatchObject({ ok: true, lane: SHARD3 });
    expect(verdict(base({ jobs: { ...base().jobs, 20: withoutBlame(fullJobs({ [SHARD3]: 'failure' })), 30: rerun } }))).toMatchObject({ ok: true, lane: SHARD3 });
    expect(refused(base({ jobs: { ...base().jobs, 20: oldBase.map((j) => (j.name === OLD_BLAME_JOB ? job(j.name, 'failure') : j)), 30: rerun } })), 'an old blame job that failed is still a second failed job').toContain('more than one lane');
  });

  test('refuses when anything since the red run is not a test file', () => {
    expect(refused(base({ changed: { [X]: ['packages/inbox/thing.test.tsx', 'packages/inbox/thing.tsx'] } }))).toContain('packages/inbox/thing.tsx');
    expect(refused(base({ changed: { [X]: ['packages/inbox/thing.test.tsx', 'scripts/ci-affected.ts'] } }))).toContain('scripts/ci-affected.ts');
    const imported = refused(base({ changed: { [X]: ['tests/helpers/clock.ts'] }, files: [{ file: 'packages/server/c.ts', text: "import '../../tests/helpers/clock'" }] }));
    expect(imported).toContain('packages/server/c.ts');
    const runtime = refused(base({ changed: { [X]: ['tests/helpers/clock.ts'] }, files: [{ file: 'packages/server/load.ts', text: 'await import(`../../tests/helpers/${name}`)' }] }));
    expect(runtime).toContain('packages/server/load.ts');
    expect(refused(base({ changed: { [X]: [] } })), 'the same files: re-run its failed jobs instead').toContain('the same files');
    expect(refused(base({ chain: [W, T] })), 'the red run\'s commit is not an ancestor of T: the nearest is W').toContain('package.json');
    expect(refused(base({ chain: [X, W, T] })), 'a commit with older runs that is not X\'s ancestor').toContain('not an ancestor');
  });

  test('refuses when a run on X or between X and T was cancelled or failed outside the lane, and waits while one is going', () => {
    expect(refused(between([run(25, Y, { event: 'schedule', status: 'in_progress', conclusion: null })], { 25: fullJobs({ 'Windows / a': 'failure', 'ZAP DAST / a': null }, null) })), 'Y going, a job already failed: refused at once').toContain('heavy run 25 on yyyyyyyyy has Windows / a (failure)');
    expect(waited(between([run(25, Y, { event: 'schedule', status: 'in_progress', conclusion: null })], { 25: fullJobs({ 'ZAP DAST / a': null }, null) })), 'Y going, nothing failed yet: waited for').toBe(25);
    expect(refused(between([run(25, Y, { conclusion: 'cancelled' })], { 25: fullJobs({ 'Windows / a': 'failure', 'ZAP DAST / a': 'cancelled' }, 'skipped') })), 'Y cancelled after a failed job (so never a finished full run)').toContain('heavy run 25 on yyyyyyyyy was cancelled');
    expect(refused(between([run(25, Y, { conclusion: 'cancelled' })], { 25: [] })), 'Y cancelled before any job').toContain('was cancelled');
    expect(refused(between([run(22, X, { conclusion: 'cancelled' })], { 22: fullJobs({ 'Windows / a': 'failure', 'ZAP DAST / a': 'cancelled' }, 'skipped') })), 'another run on X itself, cancelled').toContain('heavy run 22 on xxxxxxxxx was cancelled');
    const rerunning = base({ changed: { [W]: ['packages/inbox/thing.test.tsx'] }, main: [run(20, X, { status: 'in_progress', conclusion: null }), run(10, W)], jobs: { ...base().jobs, 20: fullJobs({ 'Windows / a': 'failure', 'Windows / b': null }, null), 10: fullJobs({ [UNIT4]: 'failure' }) } });
    expect(refused(rerunning), 'X\'s only full run being re-run: W is the base and X\'s run is evidence').toContain('heavy run 20 on xxxxxxxxx has Windows / a (failure)');
  });

  test('the third review\'s probes: a run on X off main, an older run on X, or a red partial run outside the lane refuses', () => {
    const onTag = (over: Partial<Run>, jobs: Job[]) => base({ other: [run(25, X, { head_branch: 'v0.29.33', ...over })], jobs: { ...base().jobs, 25: jobs } });
    expect(refused(onTag({}, fullJobs({ [UNIT4]: 'failure', 'Windows / a': 'failure' })), 'v0.29.34'), 'a newer full run on X dispatched on a tag, red in Test and Windows').toContain('heavy run 25 on xxxxxxxxx has Windows / a (failure)');
    for (const over of [{ conclusion: 'cancelled' }, { status: 'in_progress', conclusion: null }] as Partial<Run>[]) {
      expect(refused(onTag(over, fullJobs({ 'Windows / a': 'failure', 'Windows / b': 'cancelled' }, null)), 'v0.29.34'), `a run on X on a tag, ${JSON.stringify(over)}, after Windows failed`).toContain('heavy run 25 on xxxxxxxxx was cancelled');
    }
    const onBranch = base({ other: [run(25, X, { head_branch: 'release-prep' })], jobs: { ...base().jobs, 25: fullJobs({ 'Windows / a': 'failure' }) } });
    expect(refused(onBranch), 'a full run on a branch whose head is X, red in Windows').toContain('heavy run 25 on xxxxxxxxx has Windows / a (failure)');
    expect(refused(between([run(22, X)], { 22: partialJobs(['windows'], { 'Windows / a': 'failure' }) })), 'a partial run on X red in another suite').toContain('heavy run 22 on xxxxxxxxx has Windows / a (failure)');
    expect(refused(between([run(22, Y)], { 22: partialJobs(['test', 'windows'], { [UNIT3]: 'failure', 'Windows / a': 'failure' }) })), 'a partial run on Y red in Test and Windows').toContain(`heavy run 22 on yyyyyyyyy has ${UNIT3} (failure), Windows / a (failure)`);
    const older = base({ main: [run(20, X), run(15, X), run(10, W, { conclusion: 'success' })], jobs: { ...base().jobs, 15: fullJobs({ 'Windows / a': 'failure' }) } });
    expect(refused(older), 'an older run on X, re-run after the base, red in Windows: no run is weighed by age').toContain('heavy run 15 on xxxxxxxxx has Windows / a (failure)');
    expect(waited(base({ main: [run(20, X), run(15, X, { status: 'in_progress', conclusion: null }), run(10, W, { conclusion: 'success' })], jobs: { ...base().jobs, 15: fullJobs({ 'Windows / a': null }, null) } })), 'and while it goes, it is waited for').toBe(15);
  });

  test('anything unexpected in a run from X to T refuses', () => {
    // On a branch, so that a finished full run on Y is evidence, not the nearest base.
    const onY = (over: Partial<Run>, jobs: Job[]) => refused(between([], { 25: jobs }, { other: [run(25, Y, { head_branch: 'release-prep', ...over })] }));
    expect(onY({}, fullJobs({ [UNIT4]: 'failure', 'Windows / a': null })), 'a finished run with an unfinished job').toContain('does not know: Windows / a (in_progress)');
    expect(onY({}, fullJobs({ [UNIT4]: 'failure', 'Windows / a': 'neutral' })), 'a job conclusion the gate does not know').toContain('Windows / a (neutral)');
    expect(onY({ conclusion: 'startup_failure' }, []), 'a run that never started').toContain('the run (startup_failure)');
    expect(onY({}, fullJobs({ 'Windows / a': 'skipped' })), 'a red summary with no failed job: work left out').toContain('red with no failed job of its own');
    expect(onY({}, fullJobs()), 'a run that failed while every job passed').toContain('red with no failed job of its own (failure)');
    expect(onY({ conclusion: 'timed_out' }, []), 'a run that timed out with no jobs').toContain('red with no failed job of its own (timed_out)');
    expect(onY({ conclusion: 'skipped' }, fullJobs()), 'a run that ended skipped').toContain('the run (skipped)');
    expect(onY({ event: 'push' }, fullJobs()), 'another kind of heavy.yml run').toContain('not a scheduled or dispatched heavy run');
    const typo = [job(PICK_JOB, 'failure'), ...suites.map((s) => job(s.name, 'skipped')), job(PARTIAL_GATE, 'failure')];
    expect(onY({}, typo), 'a partial run whose pick job failed').toContain(`${PICK_JOB} (failure)`);
  });

  test('refuses while any heavy run on T, on any branch or tag, is going or has a failed, timed-out or cancelled job, and when the suite was not re-run green', () => {
    const fullGoing = base({ onT: [run(31, T, { event: 'schedule', status: 'in_progress', conclusion: null }), run(30, T, { conclusion: 'success' })], jobs: { ...base().jobs, 31: fullJobs({ 'Windows / a': 'failure', 'ZAP DAST / a': null }, null) } });
    expect(refused(fullGoing), 'a full run on T still going, one job already failed, beside a green partial run').toContain('heavy run 31 on the tagged commit has Windows / a (failure)');
    expect(gateVerdict(fullGoing.onT, T, (id) => fullGoing.jobs[id] ?? []), 'the first rule still waits for that full run').toEqual({ going: fullGoing.onT[0]! });
    const elsewhere = (over: Partial<Run>, jobs: Job[]) => base({ onT: [run(30, T, { conclusion: 'success' }), run(29, T, over)], jobs: { ...base().jobs, 29: jobs } });
    expect(refused(elsewhere({ head_branch: 'fix/foo' }, fullJobs({ 'Windows / a': 'failure' }))), 'a red run on T on another branch').toContain('heavy run 29 on the tagged commit has Windows / a (failure)');
    expect(waited(elsewhere({ head_branch: 'v1.2.3-rc', status: 'in_progress', conclusion: null }, [])), 'a run on T on another tag still going: waited for').toBe(29);
    for (const c of ['failure', 'timed_out', 'cancelled']) {
      expect(refused(base({ jobs: { ...base().jobs, 30: partialJobs(['test'], { [UNIT4]: c }) } }))).toContain(`${UNIT4} (${c})`);
    }
    expect(refused(base({ jobs: { ...base().jobs, 30: partialJobs(['test'], { [UNIT4]: 'failure' }) } })), 'on T even the lane may not fail').toContain('heavy run 30 on the tagged commit has');
    const cancelledElsewhere = base({ onT: [run(30, T, { conclusion: 'success' }), run(29, T, { conclusion: 'cancelled' })], jobs: { ...base().jobs, 29: fullJobs({ [SHARD3]: 'cancelled' }) } });
    expect(refused(cancelledElsewhere), 'a cancelled re-run of a red run on T outweighs a green partial run').toContain(`heavy run 29 on the tagged commit was cancelled: ${SHARD3} (cancelled)`);
    expect(refused(base({ onT: [] }))).toContain('no heavy run on the tagged commit re-ran Test');
    expect(refused(base({ jobs: { ...base().jobs, 30: partialJobs(['windows']) } })), 'a partial run of another suite').toContain(UNIT4);
    const laneOnly = partialJobs(['test']).filter((j) => j.name !== UNIT3);
    expect(refused(base({ jobs: { ...base().jobs, 30: laneOnly } })), 'the failed lane alone, not its whole suite').toContain(`did not pass ${UNIT3}`);
    const newShardSkipped = [...partialJobs(['test']), job('Test / Unit tests (unit-6)', 'skipped')];
    expect(refused(base({ jobs: { ...base().jobs, 30: newShardSkipped } })), 'a job of the suite skipped on T, though B never ran it').toContain('did not pass Test / Unit tests (unit-6)');
    expect(refused(base({ onT: [run(30, T, { conclusion: 'success', head_branch: 'feature' })] })), 'a run on another branch is no proof').toContain('no heavy run on the tagged commit');
    expect(refused(base({ onT: [run(30, T, { conclusion: 'success', path: '.github/workflows/test.yml' })] })), 'another workflow').toContain('not a scheduled or dispatched heavy run');
    expect(refused(base({ onT: [run(30, T, { conclusion: 'success', head_repository: { full_name: 'fork/plannotator' } })] })), 'another repository').toContain('not a scheduled or dispatched heavy run');
  });

  test('a reason that waiting cannot change is given at once, while a run is still going', () => {
    const goingOnT: Pick<World, 'onT' | 'jobs'> = { onT: [run(31, T, { status: 'in_progress', conclusion: null })], jobs: { ...base().jobs, 31: [job(PICK_JOB, 'success')] } };
    refused(base({ ...goingOnT, changed: { [X]: ['packages/inbox/thing.tsx'] } }));
    refused(base({ ...goingOnT, jobs: { ...goingOnT.jobs, 20: fullJobs({ [UNIT4]: 'failure', [UNIT3]: 'failure' }) } }));
    expect(refused(between([run(25, Y, { conclusion: 'cancelled' })], { 31: goingOnT.jobs[31]!, 25: [] }, { onT: goingOnT.onT })), 'a cancelled run on Y beside a going run on T').toContain('was cancelled');
    expect(gateVerdict(goingOnT.onT, T, (id) => goingOnT.jobs[id] ?? []), 'the first rule never waits for a partial run').toEqual({ none: true });
    expect(gateVerdict(goingOnT.onT, T, () => [job(PICK_JOB, null)]), 'a just-started run whose pick job has not ended is a full run: waited for').toEqual({ going: goingOnT.onT[0]! });
  });

  test('refuses when the nearest finished full run is not red in exactly one failed job', () => {
    const only = (jobs: Job[], over: Partial<Run> = {}) => base({ main: [run(20, X, over)], jobs: { ...base().jobs, 20: jobs } });
    const two = fullJobs({ [UNIT4]: 'failure', [SHARD3]: 'failure' });
    expect(refused(base({ jobs: { ...base().jobs, 20: two, 30: partialJobs(['test', 'inbox-e2e']) } })), 'two suites failed, both re-run').toContain('more than one lane');
    expect(refused(base({ jobs: { ...base().jobs, 20: fullJobs({ [UNIT4]: 'failure', [UNIT3]: 'timed_out' }) } })), 'two lanes of one suite failed, the suite re-run').toContain(`more than one lane (${UNIT3}, ${UNIT4})`);
    expect(refused(base({ jobs: { ...base().jobs, 20: fullJobs({ [UNIT4]: 'failure', 'Windows / a': 'cancelled' }) } }))).toContain('Windows / a (cancelled)');
    expect(refused(base({ jobs: { ...base().jobs, 20: fullJobs({ [UNIT4]: 'failure', 'Windows / a': 'skipped' }) } }))).toContain('Windows / a (skipped)');
    const summaryGreen = fullJobs({ [UNIT4]: 'failure' }).map((j) => (j.name === HEAVY_GATE ? job(HEAVY_GATE, 'success') : j));
    expect(refused(base({ jobs: { ...base().jobs, 20: summaryGreen } })), 'its summary disagrees with its jobs').toContain(`${HEAVY_GATE} (success)`);
    expect(refused(base({ jobs: { ...base().jobs, 20: fullJobs({ [UNIT4]: 'failure' }).filter((j) => !j.name.startsWith('Windows')) } }))).toContain('has no job of Windows');
    expect(refused(base({ jobs: { ...base().jobs, 20: fullJobs() } })), 'a green run: tag that commit instead').toContain('no failed job');
    expect(waited(base({ main: [run(21, X, { status: 'in_progress', conclusion: null }), run(20, X), run(10, W)] }))).toBe(21);
    const none = 'no earlier commit on main has a finished full heavy run';
    expect(refused(base({ main: [], jobs: {} })), 'no run on main').toContain(none);
    expect(refused(only(partialJobs(['test'], { [UNIT4]: 'failure' }))), 'a partial run').toContain(none);
    const partialNamedFull = partialJobs(['test'], { [UNIT4]: 'failure' }).map((j) => (j.name === PARTIAL_GATE ? job(HEAVY_GATE, 'failure') : j));
    expect(refused(only(partialNamedFull)), 'a partial run whose summary kept the full name').toContain(none);
    expect(refused(only(fullJobs({ [UNIT4]: 'failure' }).filter((j) => j.name !== HEAVY_GATE))), 'a run whose summary never ran').toContain(none);
    expect(refused(only(fullJobs({ [UNIT4]: 'failure' }), { status: 'in_progress', conclusion: null })), 'a run whose summary ended but which still goes').toContain(none);
    for (const over of [{ event: 'push' }, { event: 'pull_request' }, { head_branch: 'feature' }, { path: undefined }, { repository: { full_name: 'fork/x' } }, { head_repository: { full_name: 'fork/x' } }] as Partial<Run>[]) {
      expect(refused(only(fullJobs({ [UNIT4]: 'failure' }), over)), JSON.stringify(over)).toContain(none);
    }
  });

  test('a failed read refuses; the real reads list a rename as both paths, the commits between two, and throw on a commit the checkout lacks', () => {
    const broken = { ...reads(base()), mainRuns: () => { throw new Error('gh api: HTTP 502'); } };
    expect(rerunVerdict(T, suites, broken, REPO)).toEqual({ ok: false, why: 'a read failed (gh api: HTTP 502)' });

    const dir = mkdtempSync(join(tmpdir(), 'gate-reads-'));
    try {
      const git = (...args: string[]) => {
        const r = Bun.spawnSync(['git', '-C', dir, '-c', 'user.name=Ada Novak', '-c', 'user.email=ada@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args]);
        if (r.exitCode !== 0) throw new Error(r.stderr.toString());
        return r.stdout.toString().trim();
      };
      git('init', '-q');
      writeFileSync(join(dir, 'clock.ts'), 'export const now = () => 1;\n'.repeat(20));
      git('add', '.');
      git('commit', '-qm', 'a');
      const a = git('rev-parse', 'HEAD');
      mkdirSync(join(dir, 'tests'));
      git('mv', 'clock.ts', 'tests/clock.ts');
      git('commit', '-qm', 'b');
      const b = git('rev-parse', 'HEAD');
      const real = gateReads(() => [], () => ({ workflow_runs: [] }), dir);
      expect(real.changedFiles(a, b).sort(), 'moving product code into tests/ is not test-only').toEqual(['clock.ts', 'tests/clock.ts']);
      expect([real.isAncestor(a, b), real.isAncestor(b, a)]).toEqual([true, false]);
      expect([real.between(a, b), real.between(b, a)]).toEqual([[b], []]);
      expect(() => real.isAncestor('0'.repeat(40), b), 'a shallow checkout fails closed').toThrow();
      expect(() => real.between('0'.repeat(40), b)).toThrow();
      expect(real.referrers('now').map((f) => f.file)).toEqual(['tests/clock.ts']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a commit\'s runs are read page by page to a short page; too many to read refuses the second rule, never the first', () => {
    // `n` runs on T, newest first, served 100 a page with a count `total` (n unless given); only the newest is green.
    const served = (n: number, asked: string[] = [], total = n) => (q: string) => {
      asked.push(q);
      const from = (Number(q.split('page=').pop()) - 1) * 100;
      const ids = Array.from({ length: Math.max(0, Math.min(100, n - from)) }, (_, i) => n - from - i);
      return { workflow_runs: ids.map((id) => run(id, T, { conclusion: id === n ? 'success' : 'failure' })), total_count: total };
    };
    const asked: string[] = [];
    expect(gateReads(() => [], served(100, asked)).runsOn(T)).toHaveLength(100);
    expect(asked, 'a full page is never the last, whatever the count says').toHaveLength(2);
    expect(gateReads(() => [], served(250)).runsOn(T).map((r) => r.id).slice(-1)).toEqual([1]);
    expect(gateReads(() => [], served(101, [], 100)).runsOn(T), 'a count that is too low hides no run').toHaveLength(101);
    expect(() => gateReads(() => [], served(RUN_PAGES * 100)).runsOn(T), 'exactly the cap: the end was never seen').toThrow('dispatch the full heavy run on the tag');
    const failing = (q: string) => {
      if (q.endsWith('page=2')) throw new Error('gh api: HTTP 502');
      return served(150)(q);
    };
    expect(() => gateReads(() => [], failing).runsOn(T), 'a failed page is no end').toThrow('502');
    const many = gateReads(() => fullJobs(), served(RUN_PAGES * 100 + 1));
    expect(() => many.runsOn(T)).toThrow('dispatch the full heavy run on the tag');
    expect(rerunVerdict(T, suites, { ...reads(base()), runsOn: many.runsOn }, REPO)).toMatchObject({ ok: false, why: expect.stringContaining('dispatch the full heavy run on the tag') });
    const newest = gateReads(() => fullJobs(), served(RUN_PAGES * 100 + 1)).newestRunsOn(T);
    expect(newest).toHaveLength(RUN_PAGES * 100);
    expect(gateVerdict(newest, T, () => fullJobs()), 'the first rule reads the newest runs and takes a green one').toMatchObject({ green: { id: RUN_PAGES * 100 + 1 } });
    const mainAsked: string[] = [];
    expect(gateReads(() => [], (q) => (mainAsked.push(q), { workflow_runs: Array.from({ length: 100 }, (_, i) => run(i + 1, X)) })).mainRuns()).toHaveLength(300);
    expect(mainAsked.map((q) => q.split('page=').pop())).toEqual(['1', '2', '3']);
    const long = Array.from({ length: RANGE_COMMITS }, (_, i) => String(i).padStart(40, '0'));
    expect(rerunVerdict(T, suites, { ...reads(base()), between: () => long }, REPO), 'more commits from X to T than the gate reads').toMatchObject({ ok: false, why: expect.stringContaining('too many to read') });
  });
});

describe('every heavy run from X to T counts: any commit, branch or tag, full or partial, any age', () => {
  type Outcome = { run: Partial<Run>; changes: Record<string, string | null>; summary?: string | null };
  const outcomes: Record<string, Outcome> = {
    going: { run: { status: 'in_progress', conclusion: null }, changes: { 'Windows / a': null }, summary: null },
    'cancelled run': { run: { conclusion: 'cancelled' }, changes: {} },
    'cancelled job': { run: {}, changes: { 'Windows / a': 'cancelled' } },
    'failed in another suite': { run: {}, changes: { 'Windows / a': 'failure' } },
    'failed in another lane of the suite': { run: {}, changes: { [UNIT3]: 'failure' } },
    'timed out': { run: {}, changes: { 'ZAP DAST / a': 'timed_out' } },
    green: { run: { conclusion: 'success' }, changes: {} },
    'failed in the lane again': { run: {}, changes: { [UNIT4]: 'failure' } },
  };
  const refs: Record<string, Partial<Run>> = { main: { head_branch: 'main' }, tag: { head_branch: 'v1.2.3' }, branch: { head_branch: 'release-prep' } };

  /** What one extra run must do. A finished full run on main on Y is the nearest base itself: red in one lane of Test only, T's Test re-run proves it; otherwise it refuses as a base. */
  function expected(commit: string, ref: string, kind: string, outcome: string): 'wait' | 'pass' | 'refuse' {
    if (outcome === 'going') return 'wait';
    if (commit === Y && ref === 'main' && kind === 'full') return outcome === 'failed in another lane of the suite' || outcome === 'failed in the lane again' ? 'pass' : 'refuse';
    if (outcome === 'green') return 'pass';
    if (outcome === 'failed in the lane again') return commit === T ? 'refuse' : 'pass';
    return 'refuse';
  }

  test('an extra run going waits, cancelled or red outside the lane refuses; green, or the lane again before T, passes', () => {
    const wrong: string[] = [];
    let cells = 0;
    for (const commit of [X, Y, T]) {
      for (const [ref, at] of Object.entries(refs)) {
        for (const kind of ['full', 'partial']) {
          for (const [name, o] of Object.entries(outcomes)) {
            // On X the extra run is older than the base (no run is weighed by age); on Y and T newer.
            const id = commit === X ? 15 : 40;
            const extra = run(id, commit, { event: kind === 'full' && ref === 'main' ? 'schedule' : 'workflow_dispatch', ...at, ...o.run });
            const jobs = kind === 'full' ? fullJobs(o.changes, o.summary) : partialJobs(['test', 'windows', 'dast'], o.changes, o.summary);
            const w: World = {
              chain: [W, X, Y, T],
              main: [...(ref === 'main' && commit !== T ? [extra] : []), run(20, X), run(10, W, { conclusion: 'success' })],
              onT: [run(30, T, { conclusion: 'success' }), ...(commit === T ? [extra] : [])],
              other: ref !== 'main' && commit !== T ? [extra] : [],
              jobs: { ...base().jobs, [id]: jobs },
            };
            const v = verdict(w);
            const got = v.ok ? 'pass' : v.going ? (v.going.id === id ? 'wait' : `wait for ${v.going.id}`) : 'refuse';
            const want = expected(commit, ref, kind, name);
            cells++;
            if (got !== want) wrong.push(`${commit[0]} ${ref} ${kind} ${name}: ${got}, want ${want}${v.ok ? '' : ` (${v.why})`}`);
          }
        }
      }
    }
    expect(cells).toBe(144);
    expect(wrong).toEqual([]);
  });
});

describe('a browser test flaky twice in a row (scripts/e2e-flaky.ts) turns only the summary job red', () => {
  /** The summary job with its flaky step as given. */
  const withFlaky = (jobs: Job[], conclusion: string | null, summary?: string) =>
    jobs.map((j) => (j.name === HEAVY_GATE || j.name === PARTIAL_GATE ? { ...j, conclusion: summary ?? j.conclusion, steps: [{ name: FLAKY_STEP, conclusion }] } : j));

  test('a run green but for its flaky step is no green run, and no base for the test-only rule', () => {
    const flakyOnly = withFlaky(fullJobs(), 'failure', 'failure');
    expect(gateRun([run(31, T, { conclusion: 'failure' })], T, () => flakyOnly, undefined), 'the first rule').toBeNull();
    expect(gateRun([run(31, T, { conclusion: 'success' })], T, () => withFlaky(fullJobs(), 'success'), undefined)?.id, 'flaky once: green').toBe(31);
    expect(refused(base({ jobs: { ...base().jobs, 20: flakyOnly } }))).toContain(FLAKY_STEP);
  });

  test('red in one lane and flaky twice: not red in one lane only, so a lane re-run does not clear it', () => {
    expect(verdict(base({ jobs: { ...base().jobs, 20: withFlaky(fullJobs({ [UNIT4]: 'failure' }), 'success') } })).ok, 'its flaky step passed').toBe(true);
    expect(refused(base({ jobs: { ...base().jobs, 20: withFlaky(fullJobs({ [UNIT4]: 'failure' }), 'failure') } }))).toContain(FLAKY_STEP);
    expect(refused(base({ jobs: { ...base().jobs, 20: withFlaky(fullJobs({ [UNIT4]: 'failure' }), 'skipped') } })), 'not known: refused').toContain(FLAKY_STEP);
  });

  test('a re-run of the lane on T that is red only for twice-flaky is no proof, and one between X and T refuses', () => {
    expect(refused(base({ jobs: { ...base().jobs, 30: withFlaky(partialJobs(['test']), 'failure', 'failure') } }))).toContain('red with no failed job of its own');
    expect(refused(between([run(25, Y)], { 25: withFlaky(partialJobs(['test']), 'failure', 'failure') }))).toContain('red with no failed job of its own');
  });
});

describe('the lanes input of a partial run', () => {
  test('maps job names (or suite names) to their suites, and refuses a name that matches none', () => {
    expect(pickSuites(`${UNIT4}, Test / Unit tests (unit-3),${SHARD3}`, suites)).toEqual({ suites: ['test', 'inbox-e2e'] });
    expect(pickSuites('Windows', suites)).toEqual({ suites: ['windows'] });
    expect(pickSuites('Tests / Unit tests (unit-4)', suites)).toEqual({ unknown: ['Tests / Unit tests (unit-4)'] });
    expect(pickSuites(' , ', suites)).toHaveProperty('unknown');
  });
});
