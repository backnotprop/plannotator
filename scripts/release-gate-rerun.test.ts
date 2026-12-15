/**
 * The release gate's test-only fix rule (scripts/release-gate-rerun.ts). A
 * wrong "yes" publishes a release whose product code a full heavy run never
 * proved; a wrong "no" makes a one-test fix cost the whole heavy run again.
 */
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EXPECTED_SKIPS, HEAVY_GATE, PICK_JOB, RUN_PAGES, gateReads, gateRun, gateVerdict, type Job, type Run } from './ci-heavy';
import { importer, isTestOnlyPath, pickSuites, rerunVerdict, runtimeTestImports, suitesOf, type Reads, type Referrer } from './release-gate-rerun';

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
const SHARD3 = 'Inbox window e2e / Inbox window (Playwright against the compiled binary, 3/16)';

const UNIT3 = 'Test / Unit tests (unit-3)';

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

/** A partial run's jobs: the picked suites in full, every other suite skipped. */
function partialJobs(picked: string[], failed: Record<string, string> = {}): Job[] {
  const full = fullJobs().filter((j) => j.name !== HEAVY_GATE && j.name !== PICK_JOB);
  const inPicked = (name: string) => picked.some((id) => name.startsWith(`${suites.find((s) => s.id === id)!.name} / `));
  return [
    job(PICK_JOB, 'success'),
    ...full.filter((j) => EXPECTED_SKIPS.includes(j.name) || inPicked(j.name)).map((j) => job(j.name, failed[j.name] ?? j.conclusion)),
    ...suites.filter((s) => !picked.includes(s.id)).map((s) => job(s.name, 'skipped')),
    job('Heavy CI (partial run)', Object.keys(failed).length ? 'failure' : 'success'),
  ];
}

/** `chain`: main's history, oldest first (W, then X, then T unless given). */
type World = { main: Run[]; onT: Run[]; jobs: Record<number, Job[]>; chain?: string[]; changed?: Record<string, string[]>; files?: Referrer[] };

const grepIn = (files: Referrer[]) => (needle: string) => files.filter((f) => f.text.includes(needle));

function reads(w: World): Reads {
  const chain = w.chain ?? [W, X, T];
  return {
    runsOn: (sha) => w.onT.filter((r) => r.head_sha === sha),
    mainRuns: () => w.main,
    jobsOf: (id) => w.jobs[id] ?? [],
    isAncestor: (a, b) => chain.includes(a) && chain.indexOf(a) <= chain.indexOf(b),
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
const verdict = (w: World, tag?: string) => rerunVerdict(T, suites, reads(w), REPO, tag);
const refused = (w: World) => {
  const v = verdict(w);
  expect(v.ok).toBe(false);
  return v.ok ? '' : v.why;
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
    expect(verdict(secondFix).ok, 'a first fix whose partial run failed is no candidate: a second fix works').toBe(true);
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

  test('refuses when a later run on main, on X or between X and T, is unfinished, cancelled, or a full run with a failed job', () => {
    const between = (y: Run[], jobs: Record<number, Job[]>) =>
      base({ chain: [W, X, Y, T], changed: { [X]: ['packages/inbox/thing.test.tsx'] }, main: [...y, run(20, X), run(10, W, { conclusion: 'success' })], jobs: { ...base().jobs, ...jobs } });
    expect(refused(between([run(25, Y, { event: 'schedule', status: 'in_progress', conclusion: null })], { 25: fullJobs({ 'Windows / a': 'failure', 'ZAP DAST / a': null }, null) })), 'Y going, a job already failed').toContain('heavy run 25 on yyyyyyyyy is still going');
    expect(refused(between([run(25, Y, { conclusion: 'cancelled' })], { 25: fullJobs({ 'Windows / a': 'failure', 'ZAP DAST / a': 'cancelled' }, 'skipped') })), 'Y cancelled after a failed job (so never a finished full run)').toContain('heavy run 25 on yyyyyyyyy, newer than heavy run 20, was cancelled');
    expect(refused(between([run(25, Y, { conclusion: 'cancelled' })], { 25: [] })), 'Y cancelled before any job').toContain('was cancelled');
    expect(refused(between([run(22, X, { conclusion: 'cancelled' })], { 22: fullJobs({ 'Windows / a': 'failure', 'ZAP DAST / a': 'cancelled' }, 'skipped') })), 'a later run on X itself, cancelled').toContain('heavy run 22 on xxxxxxxxx, newer than heavy run 20, was cancelled');
    const rerunning = base({ changed: { [W]: ['packages/inbox/thing.test.tsx'] }, main: [run(20, X, { status: 'in_progress', conclusion: null }), run(10, W)], jobs: { ...base().jobs, 20: fullJobs({ 'Windows / a': 'failure', 'Windows / b': null }, null), 10: fullJobs({ [UNIT4]: 'failure' }) } });
    expect(refused(rerunning), 'X\'s only full run being re-run: W is not the base while it goes').toContain('heavy run 20 on xxxxxxxxx is still going');
  });

  test('refuses while any heavy run on T, on any branch or tag, is going or has a failed, timed-out or cancelled job, and when the suite was not re-run green', () => {
    const fullGoing = base({ onT: [run(31, T, { event: 'schedule', status: 'in_progress', conclusion: null }), run(30, T, { conclusion: 'success' })], jobs: { ...base().jobs, 31: fullJobs({ 'Windows / a': 'failure', 'ZAP DAST / a': null }, null) } });
    expect(refused(fullGoing), 'a full run on T still going, one job already failed, beside a green partial run').toContain('heavy run 31 on the tagged commit has Windows / a (failure)');
    expect(gateVerdict(fullGoing.onT, T, (id) => fullGoing.jobs[id] ?? []), 'the first rule still waits for that full run').toEqual({ going: fullGoing.onT[0]! });
    const elsewhere = (over: Partial<Run>, jobs: Job[]) => base({ onT: [run(30, T, { conclusion: 'success' }), run(29, T, over)], jobs: { ...base().jobs, 29: jobs } });
    expect(refused(elsewhere({ head_branch: 'fix/foo' }, fullJobs({ 'Windows / a': 'failure' }))), 'a red run on T on another branch').toContain('heavy run 29 on the tagged commit has Windows / a (failure)');
    const goingElsewhere = verdict(elsewhere({ head_branch: 'v1.2.3-rc', status: 'in_progress', conclusion: null }, []));
    expect(goingElsewhere.ok === false && goingElsewhere.going?.id, 'a run on T on another tag still going: waited for').toBe(29);
    for (const c of ['failure', 'timed_out', 'cancelled']) {
      expect(refused(base({ jobs: { ...base().jobs, 30: partialJobs(['test'], { [UNIT4]: c }) } }))).toContain(`${UNIT4} (${c})`);
    }
    const cancelledElsewhere = base({ onT: [run(30, T, { conclusion: 'success' }), run(29, T, { conclusion: 'cancelled' })], jobs: { ...base().jobs, 29: fullJobs({ [SHARD3]: 'cancelled' }) } });
    expect(refused(cancelledElsewhere), 'a cancelled re-run of a red run on T outweighs a green partial run').toContain(`heavy run 29 on the tagged commit has ${SHARD3} (cancelled)`);
    expect(refused(base({ onT: [] }))).toContain('no heavy run on the tagged commit re-ran Test');
    expect(refused(base({ jobs: { ...base().jobs, 30: partialJobs(['windows']) } })), 'a partial run of another suite').toContain(UNIT4);
    const laneOnly = partialJobs(['test']).filter((j) => j.name !== 'Test / Unit tests (unit-3)');
    expect(refused(base({ jobs: { ...base().jobs, 30: laneOnly } })), 'the failed lane alone, not its whole suite').toContain('did not pass Test / Unit tests (unit-3)');
    expect(refused(base({ onT: [run(30, T, { conclusion: 'success', head_branch: 'feature' })] })), 'a run on another branch').toContain('no heavy run on the tagged commit');
    expect(refused(base({ onT: [run(30, T, { conclusion: 'success', path: '.github/workflows/test.yml' })] })), 'another workflow').toContain('no heavy run on the tagged commit');
    expect(refused(base({ onT: [run(30, T, { conclusion: 'success', head_repository: { full_name: 'fork/plannotator' } })] })), 'another repository').toContain('no heavy run on the tagged commit');
  });

  test('a reason that waiting cannot change is given at once, while a run on T is still going', () => {
    const goingOnT = { onT: [run(31, T, { status: 'in_progress', conclusion: null })], jobs: { ...base().jobs, 31: [job(PICK_JOB, 'success')] } };
    for (const w of [base({ ...goingOnT, changed: { [X]: ['packages/inbox/thing.tsx'] } }), base({ ...goingOnT, jobs: { ...goingOnT.jobs, 20: fullJobs({ [UNIT4]: 'failure', [UNIT3]: 'failure' }) } })]) {
      const v = verdict(w);
      expect(v.ok === false && v.going).toBeUndefined();
    }
    expect(gateVerdict(goingOnT.onT, T, (id) => goingOnT.jobs[id] ?? []), 'the first rule never waits for a partial run').toEqual({ none: true });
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
    expect(refused(base({ main: [run(21, X, { status: 'in_progress', conclusion: null }), run(20, X), run(10, W)] }))).toContain('heavy run 21 on xxxxxxxxx is still going');
    const none = 'no earlier commit on main has a finished full heavy run';
    expect(refused(base({ main: [], jobs: {} })), 'no run on main').toContain(none);
    expect(refused(only(partialJobs(['test'], { [UNIT4]: 'failure' }))), 'a partial run').toContain(none);
    const partialNamedFull = partialJobs(['test'], { [UNIT4]: 'failure' }).map((j) => (j.name === 'Heavy CI (partial run)' ? job(HEAVY_GATE, 'failure') : j));
    expect(refused(only(partialNamedFull)), 'a partial run whose summary kept the full name').toContain(none);
    expect(refused(only(fullJobs({ [UNIT4]: 'failure' }).filter((j) => j.name !== HEAVY_GATE))), 'a run whose summary never ran').toContain(none);
    for (const over of [{ event: 'push' }, { event: 'pull_request' }, { head_branch: 'feature' }, { path: undefined }, { repository: { full_name: 'fork/x' } }, { head_repository: { full_name: 'fork/x' } }] as Partial<Run>[]) {
      expect(refused(only(fullJobs({ [UNIT4]: 'failure' }), over)), JSON.stringify(over)).toContain(none);
    }
  });

  test('a failed read refuses; the real reads list a rename as both paths and throw on a commit the checkout lacks', () => {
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
      expect(() => real.isAncestor('0'.repeat(40), b), 'a shallow checkout fails closed').toThrow();
      expect(real.referrers('now').map((f) => f.file)).toEqual(['tests/clock.ts']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('a commit\'s runs are read page by page; too many to read refuses the second rule, never the first', () => {
    // `n` runs on T, newest first, served 100 a page with their total; only the newest is green.
    const served = (n: number, asked: string[] = []) => (q: string) => {
      asked.push(q);
      const from = (Number(q.split('page=').pop()) - 1) * 100;
      const ids = Array.from({ length: Math.max(0, Math.min(100, n - from)) }, (_, i) => n - from - i);
      return { workflow_runs: ids.map((id) => run(id, T, { conclusion: id === n ? 'success' : 'failure' })), total_count: n };
    };
    const asked: string[] = [];
    expect(gateReads(() => [], served(100, asked)).runsOn(T)).toHaveLength(100);
    expect(asked, 'a full page that holds every run is the last').toHaveLength(1);
    expect(gateReads(() => [], served(250)).runsOn(T).map((r) => r.id).slice(-1)).toEqual([1]);
    const many = gateReads(() => fullJobs(), served(RUN_PAGES * 100 + 1));
    expect(() => many.runsOn(T)).toThrow('dispatch the full heavy run on the tag');
    expect(rerunVerdict(T, suites, { ...reads(base()), runsOn: many.runsOn }, REPO)).toMatchObject({ ok: false, why: expect.stringContaining('dispatch the full heavy run on the tag') });
    const newest = gateReads(() => fullJobs(), served(RUN_PAGES * 100 + 1)).newestRunsOn(T);
    expect(newest).toHaveLength(RUN_PAGES * 100);
    expect(gateVerdict(newest, T, () => fullJobs()), 'the first rule reads the newest runs and takes a green one').toMatchObject({ green: { id: RUN_PAGES * 100 + 1 } });
    const mainAsked: string[] = [];
    expect(gateReads(() => [], (q) => (mainAsked.push(q), { workflow_runs: Array.from({ length: 100 }, (_, i) => run(i + 1, X)) })).mainRuns()).toHaveLength(300);
    expect(mainAsked.map((q) => q.split('page=').pop())).toEqual(['1', '2', '3']);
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
