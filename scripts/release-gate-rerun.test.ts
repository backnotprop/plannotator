/**
 * The release gate's test-only fix rule (scripts/release-gate-rerun.ts). A
 * wrong "yes" publishes a release whose product code a full heavy run never
 * proved; a wrong "no" makes a one-test fix cost the whole heavy run again.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { EXPECTED_SKIPS, HEAVY_GATE, PICK_JOB, gateRun, type Job, type Run } from './ci-heavy';
import { importers, isTestOnlyPath, pickSuites, rerunVerdict, suitesOf, type Reads } from './release-gate-rerun';

const REPO = 'acme/plannotator';
const T = 't'.repeat(40);
const X = 'x'.repeat(40);
const W = 'w'.repeat(40);
const suites = suitesOf(readFileSync(join(resolve(import.meta.dir, '..'), '.github/workflows/heavy.yml'), 'utf8'));

const run = (id: number, sha: string, over: Partial<Run> = {}): Run => ({
  id, event: 'workflow_dispatch', head_branch: 'main', head_sha: sha, status: 'completed', conclusion: 'failure',
  path: '.github/workflows/heavy.yml', repository: { full_name: REPO }, head_repository: { full_name: REPO }, ...over,
});
const job = (name: string, conclusion: string | null): Job => ({ name, status: conclusion ? 'completed' : 'in_progress', conclusion });
const UNIT4 = 'Test / Unit tests (unit-4)';
const SHARD3 = 'Inbox window e2e / Inbox window (Playwright against the compiled binary, 3/16)';

/** A full run's jobs: two per suite (Test's unit-3 and unit-4, e2e's shard 3), all passed unless `failed` names them. */
function fullJobs(failed: Record<string, string> = {}): Job[] {
  const names = suites.flatMap((s) => (s.id === 'test' ? ['Test / Unit tests (unit-3)', UNIT4] : s.id === 'inbox-e2e' ? [SHARD3, `${s.name} / build`] : [`${s.name} / a`, `${s.name} / b`]));
  const red = Object.keys(failed).length > 0;
  return [
    ...EXPECTED_SKIPS.map((name) => job(name, 'skipped')),
    ...names.map((name) => job(name, failed[name] ?? 'success')),
    job(HEAVY_GATE, red ? 'failure' : 'success'),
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

type World = { main: Run[]; onT: Run[]; jobs: Record<number, Job[]>; ancestors?: string[]; changed?: Record<string, string[]>; files?: { file: string; text: string }[] };

function reads(w: World): Reads {
  return {
    runsOn: (sha) => w.onT.filter((r) => r.head_sha === sha),
    mainRuns: () => w.main,
    jobsOf: (id) => w.jobs[id] ?? [],
    isAncestor: (a) => (w.ancestors ?? [X, W]).includes(a),
    changedFiles: (a) => w.changed?.[a] ?? (a === X ? ['packages/inbox/thing.test.tsx'] : ['package.json', 'packages/inbox/thing.test.tsx']),
    referrers: (needle) => (w.files ?? []).filter((f) => f.text.includes(needle)),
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
  test('test files, specs and tests/ count; CI, scripts, manifests, lockfiles, configs and source never do', () => {
    for (const path of ['packages/inbox/thing.test.tsx', 'packages/server/a.test.ts', 'tests/e2e/inbox-x.spec.ts', 'tests/helpers/focus.ts', 'tests/e2e/shard-times.json', 'tests/dom-test-list.txt', 'tests/test-fixtures/a/b.json']) {
      expect(isTestOnlyPath(path), path).toBe(true);
    }
    for (const path of ['packages/inbox/thing.tsx', 'scripts/ci-affected.ts', 'scripts/ci-heavy.test.ts', '.github/workflows/heavy.yml', 'package.json', 'apps/hook/package.json', 'bun.lock', 'tests/bunfig.toml', 'tests/e2e/playwright.config.ts', 'tsconfig.json', 'packages/ui/test-setup/happy-dom.ts', 'packages/inbox/feedbackSearch.data.json', 'apps/x/thing.test.tsx.snap']) {
      expect(isTestOnlyPath(path), path).toBe(false);
    }
  });

  test('a test path that code imports, or a config names, is not a test file; tests, docs and CI may name it', () => {
    const helper = 'tests/helpers/fake-clock.ts';
    expect(importers(helper, [
      { file: 'packages/inbox/a.test.tsx', text: "import { clock } from '../../tests/helpers/fake-clock';" },
      { file: 'docs/agent-guides/x.md', text: 'use tests/helpers/fake-clock.ts' },
      { file: '.github/workflows/test.yml', text: 'bun test tests/helpers/fake-clock.ts' },
      { file: 'packages/server/clock.ts', text: '// see tests/helpers/fake-clock.ts for the stand-in' },
    ])).toEqual([]);
    expect(importers(helper, [{ file: 'packages/server/clock.ts', text: "export { clock } from '../../tests/helpers/fake-clock.ts';" }])).toEqual(['packages/server/clock.ts']);
    expect(importers(helper, [{ file: 'apps/hook/bunfig.toml', text: 'preload = ["../../tests/helpers/fake-clock.ts"]' }])).toEqual(['apps/hook/bunfig.toml']);
  });
});

describe('the release gate: a test-only fix re-runs the failed suites', () => {
  test('accepts a red run on an earlier commit, a test-only diff since, and the failed job\'s suite re-run green on T', () => {
    expect(gateRun([run(31, T, { conclusion: 'success' })], T, () => fullJobs(), undefined)?.id, 'a full green run on T is the first rule').toBe(31);
    const v = verdict(base());
    expect(v).toMatchObject({ ok: true, failed: [UNIT4] });
    expect(v.ok && [v.base.id, v.proof.id]).toEqual([20, 30]);
    expect(verdict(base({ onT: [run(30, T, { conclusion: 'success', head_branch: 'v1.2.3' })] }), 'v1.2.3').ok, 'the re-run dispatched on the tag').toBe(true);
    expect(gateRun(base().onT, T, (id) => base().jobs[id]!, undefined), 'the partial run is never a full green run').toBeNull();
  });

  test('refuses when anything since the red run is not a test file', () => {
    expect(refused(base({ changed: { [X]: ['packages/inbox/thing.test.tsx', 'packages/inbox/thing.tsx'] } }))).toContain('packages/inbox/thing.tsx');
    expect(refused(base({ changed: { [X]: ['packages/inbox/thing.test.tsx', 'scripts/ci-affected.ts'] } }))).toContain('scripts/ci-affected.ts');
    const imported = refused(base({ changed: { [X]: ['tests/helpers/clock.ts'] }, files: [{ file: 'packages/server/c.ts', text: "import '../../tests/helpers/clock'" }] }));
    expect(imported).toContain('packages/server/c.ts');
    expect(refused(base({ ancestors: [W] })), 'the red run\'s commit is not an ancestor of T').toContain('no earlier commit');
  });

  test('refuses when the failed suite was not re-run green on T', () => {
    expect(refused(base({ onT: [] }))).toContain('no heavy run on the tagged commit re-ran Test');
    expect(refused(base({ jobs: { ...base().jobs, 30: partialJobs(['test'], { [UNIT4]: 'failure' }) } }))).toContain('heavy run 30 on the tagged commit failed in');
    const redElsewhere = base({ onT: [run(30, T, { conclusion: 'success' }), run(29, T)], jobs: { ...base().jobs, 29: fullJobs({ [SHARD3]: 'failure' }) } });
    expect(refused(redElsewhere), 'a red run on T outweighs a green re-run').toContain(`heavy run 29 on the tagged commit failed in ${SHARD3}`);
    expect(refused(base({ jobs: { ...base().jobs, 30: partialJobs(['windows']) } })), 'a partial run of another suite').toContain(UNIT4);
    const laneOnly = partialJobs(['test']).filter((j) => j.name !== 'Test / Unit tests (unit-3)');
    expect(refused(base({ jobs: { ...base().jobs, 30: laneOnly } })), 'the failed lane alone, not its whole suite').toContain('did not pass Test / Unit tests (unit-3)');
    const two = { 20: fullJobs({ [UNIT4]: 'failure', [SHARD3]: 'failure' }) };
    expect(refused(base({ jobs: { ...base().jobs, ...two } })), 'two failed suites, one re-run').toContain(SHARD3);
    expect(verdict(base({ jobs: { ...base().jobs, ...two, 30: partialJobs(['test', 'inbox-e2e']) } })).ok, 'both re-run').toBe(true);
    expect(refused(base({ onT: [run(30, T, { conclusion: 'success', head_branch: 'feature' })] })), 'a run on another branch').toContain('no heavy run on the tagged commit');
    expect(refused(base({ onT: [run(30, T, { conclusion: 'success', path: '.github/workflows/test.yml' })] })), 'another workflow').toContain('no heavy run on the tagged commit');
    expect(refused(base({ onT: [run(30, T, { conclusion: 'success', head_repository: { full_name: 'fork/plannotator' } })] })), 'another repository').toContain('no heavy run on the tagged commit');
    const going = verdict(base({ onT: [run(30, T, { status: 'in_progress', conclusion: null })], jobs: { ...base().jobs, 30: [job(PICK_JOB, 'success')] } }));
    expect(going.ok === false && going.going?.id, 'a re-run still going is waited for').toBe(30);
  });

  test('refuses when the earlier run is not a full run red only in failed jobs', () => {
    expect(refused(base({ main: [], jobs: {} })), 'a partial run alone proves nothing').toContain('no earlier commit');
    expect(refused(base({ jobs: { ...base().jobs, 20: fullJobs({ [UNIT4]: 'failure', 'Windows / a': 'cancelled' }) } }))).toContain('Windows / a (cancelled)');
    expect(refused(base({ jobs: { ...base().jobs, 20: fullJobs({ [UNIT4]: 'failure', 'Windows / a': 'skipped' }) } }))).toContain('Windows / a (skipped)');
    expect(refused(base({ jobs: { ...base().jobs, 20: partialJobs(['test'], { [UNIT4]: 'failure' }) } }))).toContain('no full heavy run');
    expect(refused(base({ main: [run(20, X, { status: 'in_progress', conclusion: null })] }))).toContain('still going');
    expect(refused(base({ jobs: { ...base().jobs, 20: fullJobs() } })), 'a green run: tag that commit instead').toContain('no failed job');
    const Y = 'y'.repeat(40);
    const twoBases = base({ main: [run(21, Y), run(20, X)], ancestors: [X, Y, W], changed: { [X]: ['a.test.ts'], [Y]: ['a.test.ts'] }, jobs: { ...base().jobs, 21: fullJobs({ [UNIT4]: 'failure' }) } });
    expect(refused(twoBases)).toContain('more than one');
    expect(refused(base({ main: [run(20, X, { path: undefined })] })), 'a run with no workflow path is not matched').toContain('no earlier commit');
  });

  test('a failed read refuses', () => {
    const broken = { ...reads(base()), mainRuns: () => { throw new Error('gh api: HTTP 502'); } };
    expect(rerunVerdict(T, suites, broken, REPO)).toEqual({ ok: false, why: 'a read failed (gh api: HTTP 502)' });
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
