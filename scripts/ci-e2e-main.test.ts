/**
 * Guard for the full browser suite's runs on main (scripts/ci-e2e-main.ts).
 *
 * Each failure this catches would cost main its browser coverage or blame the
 * wrong PR: a scheduled run that skips although main's head never had a full
 * run (or reruns the whole suite every two hours on the same commit); a hunt
 * started for a run that is not red on main, or twice for one red commit; a green
 * run picked from a run that skipped its specs; a failed spec read as passed;
 * a merge read as the wrong PR; a search that names one PR for two breaks,
 * blames a merge for a flaky spec, or guesses past a commit it could not build.
 */
import { describe, expect, test } from 'bun:test';
import { HEAVY_GATE, PICK_JOB } from './ci-heavy';
import { BUILD_JOB, SHARD_JOB, blameOf, failedSpecs, findCulprits, headCovered, huntOf, lastGreen, probeArgs, readHunt, prOfSubject, type Job, type ProbeResult, type Run } from './ci-e2e-main';
import { repoRoot } from './ci-e2e-shard';

const run = (id: number, sha: string, over: Partial<Run> = {}): Run => ({ id, event: 'schedule', head_branch: 'main', head_sha: sha, status: 'completed', conclusion: 'success', ...over });
/** The jobs of a heavy run, named as the jobs API names a called workflow's (`<caller job> / <job>`). */
const e2e = (name: string, conclusion: string): Job => ({ name: `Inbox window e2e / ${name}`, status: 'completed', conclusion });
const shards = (conclusion: string, ...more: string[]) => [conclusion, ...more].map((c, i) => e2e(`${SHARD_JOB}${i + 1}/16)`, c));
const ran: Job[] = [e2e(BUILD_JOB, 'success'), ...shards('success', 'success')];
const skipped: Job[] = [e2e(BUILD_JOB, 'skipped')];

describe("the head check of a scheduled run", () => {
  test("goes on when main's head had no green or running heavy run, and skips when it had", () => {
    const gate = (conclusion: string): Job => ({ name: HEAVY_GATE, status: 'completed', conclusion });
    const jobs: Record<number, Job[]> = { 10: [...skipped, gate('skipped')], 11: [...ran, gate('success')], 15: [...ran, gate('failure')] };
    const jobsOf = (id: number) => jobs[id] ?? [];
    // A run that skipped, a cancelled one, a PR run and a red one do not count: a red head is tried again.
    const runs = [run(10, 'A'), run(12, 'A', { conclusion: 'cancelled' }), run(13, 'A', { event: 'pull_request', head_branch: 'feat' }), run(15, 'A', { conclusion: 'failure' })];
    expect(headCovered(runs, 'A', 99, jobsOf)).toBeNull();
    // Nor does the hunt still going for a red run's breaking merge (e2e-blame.yml): the red run has ended.
    expect(headCovered([...runs, run(16, 'A', { event: 'workflow_run', path: '.github/workflows/e2e-blame.yml', status: 'in_progress', conclusion: null })], 'A', 99, jobsOf)).toBeNull();
    // A manual run that passed (a release's) counts; so does one still going.
    expect(headCovered([...runs, run(11, 'A', { event: 'workflow_dispatch' })], 'A', 99, jobsOf)?.id).toBe(11);
    expect(headCovered([run(14, 'A', { status: 'in_progress', conclusion: null })], 'A', 99, jobsOf)?.id).toBe(14);
    // Not itself, and not another commit's run.
    expect(headCovered([run(99, 'A', { status: 'in_progress', conclusion: null }), run(11, 'B')], 'A', 99, jobsOf)).toBeNull();
    // A partial run (heavy.yml's `lanes`: its pick job ran) never settles main's head, going or passed.
    const partial = (conclusion: string | null): Job[] => [{ name: PICK_JOB, status: 'completed', conclusion: 'success' }, ...ran, ...(conclusion ? [gate(conclusion)] : [])];
    const partialJobs = (id: number) => (id === 16 ? partial(null) : id === 17 ? partial('success') : jobsOf(id));
    expect(headCovered([run(16, 'A', { event: 'workflow_dispatch', status: 'in_progress', conclusion: null }), run(17, 'A', { event: 'workflow_dispatch' })], 'A', 99, partialJobs)).toBeNull();
    // Nor in its first moments, before its pick job has ended: its title says it is partial.
    const starting = run(18, 'A', { event: 'workflow_dispatch', status: 'in_progress', conclusion: null, display_title: 'Heavy (partial: Test / Unit tests (unit-4))' });
    expect(headCovered([starting], 'A', 99, () => [{ name: PICK_JOB, status: 'queued', conclusion: null }])).toBeNull();
    expect(headCovered([{ ...starting, display_title: 'Heavy' }], 'A', 99, () => [{ name: PICK_JOB, status: 'queued', conclusion: null }])?.id, 'a full run just started is going').toBe(18);
  });
});

describe('the green run a blame starts from', () => {
  test('the newest earlier run on main that ran its specs and passed, on an ancestor of the red commit', () => {
    const jobs: Record<number, Job[]> = { 5: ran, 6: skipped, 7: ran, 8: ran };
    const jobsOf = (id: number) => jobs[id] ?? [];
    const runs = [
      run(9, 'R', { conclusion: 'failure' }), // this run
      run(8, 'X'), // not an ancestor of R
      run(7, 'D', { conclusion: 'failure' }),
      run(6, 'C'), // green, but it skipped its specs
      run(5, 'B', { event: 'workflow_dispatch' }),
    ];
    // Run 7 failed and its specs did not pass: with no shard job it is not green either.
    expect(lastGreen(runs, 9, (id) => (id === 7 ? [e2e(BUILD_JOB, 'success'), ...shards('success', 'failure')] : jobsOf(id)), (sha) => sha !== 'X')?.id).toBe(5);
    expect(lastGreen(runs, 5, jobsOf, () => true)).toBeNull();
  });

  test('a heavy run whose browser suite passed counts, whatever another suite did; one whose specs did not all pass does not', () => {
    // Run 7 is red because ZAP DAST failed; its e2e build and every shard passed.
    const runs = [run(9, 'R', { conclusion: 'failure' }), run(7, 'D', { conclusion: 'failure' }), run(5, 'B')];
    const jobs: Record<number, Job[]> = {
      7: [...ran, { name: 'ZAP DAST / Passive baseline', status: 'completed', conclusion: 'failure' }],
      5: ran,
    };
    expect(lastGreen(runs, 9, (id) => jobs[id] ?? [], () => true)?.id).toBe(7);
    // A failed or skipped shard, or a run with no shard at all, is not a green e2e run.
    for (const bad of [[e2e(BUILD_JOB, 'success'), ...shards('success', 'failure')], [e2e(BUILD_JOB, 'success'), ...shards('skipped')], [e2e(BUILD_JOB, 'success')]]) {
      expect(lastGreen(runs, 9, (id) => (id === 7 ? bad : jobs[id] ?? []), () => true)?.id).toBe(5);
    }
    // Still going: not green yet.
    expect(lastGreen([run(9, 'R'), run(7, 'D', { status: 'in_progress', conclusion: null }), run(5, 'B')], 9, (id) => jobs[id] ?? [], () => true)?.id).toBe(5);
  });
});

describe('which red heavy runs are hunted (e2e-blame.yml)', () => {
  const REPO = 'acme/plannotator';
  const heavy = (id: number, sha: string, over: Partial<Run> = {}) =>
    run(id, sha, { conclusion: 'failure', path: '.github/workflows/heavy.yml', run_attempt: 1, head_repository: { full_name: REPO }, ...over });
  const redE2e = [e2e(BUILD_JOB, 'success'), ...shards('success', 'failure')];
  const redElsewhere = [...ran, { name: 'Windows / a', status: 'completed', conclusion: 'failure' }];
  const jobs: Record<number, Job[]> = { 20: redE2e, 21: redElsewhere, 22: redE2e, 23: [e2e(BUILD_JOB, 'success'), ...shards('timed_out')] };
  const jobsOf = (id: number) => jobs[id] ?? [];
  const hunted = (red: Run, sameCommit: Run[] = [], byHand = false) => huntOf(red, REPO, jobsOf, sameCommit, byHand).hunt;

  test('a finished heavy run on main of this repository whose browser suite failed, once per red commit', () => {
    expect(hunted(heavy(22, 'R'))).toBe(true);
    expect(hunted(heavy(23, 'R')), 'a shard that timed out').toBe(true);
    expect(hunted(heavy(22, 'R', { event: 'workflow_dispatch' })), 'a run by hand on main').toBe(true);
    for (const [why, red] of [
      ['red outside the browser suite', heavy(21, 'R')],
      ['still going', heavy(22, 'R', { status: 'in_progress', conclusion: null })],
      ['on a branch', heavy(22, 'R', { head_branch: 'feat', event: 'workflow_dispatch' })],
      ['from another repository', heavy(22, 'R', { head_repository: { full_name: 'fork/plannotator' } })],
      ['another workflow', heavy(22, 'R', { path: '.github/workflows/e2e-slice.yml' })],
      ['a re-run of a red run', heavy(22, 'R', { run_attempt: 2 })],
    ] as const) expect(hunted(red), why).toBe(false);
    // An earlier heavy run on the same commit failed its browser suite: its hunt covers the range.
    expect(huntOf(heavy(22, 'R'), REPO, jobsOf, [heavy(22, 'R'), heavy(20, 'R')], false)).toEqual({ hunt: false, why: expect.stringContaining('heavy run 20 on the same commit') });
    expect(hunted(heavy(22, 'R'), [heavy(21, 'R')]), 'an earlier run red elsewhere hunted nothing').toBe(true);
    expect(hunted(heavy(20, 'R'), [heavy(22, 'R')]), 'a later one does not count').toBe(true);
  });

  test('by hand it hunts the latest attempt, even of a commit hunted before; never a run that is not red on main', () => {
    expect(hunted(heavy(22, 'R', { run_attempt: 2 }), [heavy(20, 'R')], true)).toBe(true);
    expect(hunted(heavy(21, 'R'), [], true)).toBe(false);
    expect(hunted(heavy(22, 'R', { head_branch: 'feat' }), [], true)).toBe(false);
  });

  test('a re-run started before the hunt reads the run does not lose the hunt: it reads the attempt that ended red', () => {
    // Attempt 1 ended red in a shard; `gh run rerun --failed` already started attempt 2.
    const api: Record<string, unknown> = {
      [`repos/${REPO}/actions/runs/22`]: heavy(22, 'R', { run_attempt: 2, status: 'in_progress', conclusion: null }),
      [`repos/${REPO}/actions/runs/22/attempts/1`]: heavy(22, 'R', { run_attempt: 1 }),
      [`repos/${REPO}/actions/runs/22/attempts/1/jobs?per_page=100&page=1`]: { jobs: redE2e },
      [`repos/${REPO}/actions/runs/22/jobs?filter=latest&per_page=100&page=1`]: { jobs: [e2e(BUILD_JOB, 'success'), ...shards('success', 'in_progress')] },
      [`repos/${REPO}/actions/workflows/heavy.yml/runs?branch=main&head_sha=R&per_page=100`]: { workflow_runs: [heavy(22, 'R', { run_attempt: 2, status: 'in_progress', conclusion: null })] },
    };
    const github = {
      api: (p: string) => {
        if (!(p in api)) throw new Error(`unexpected ${p}`);
        return api[p];
      },
    };
    const read = readHunt(github, REPO, '22', '1', false);
    expect(read.verdict).toEqual({ hunt: true });
    expect(read.red.run_attempt, "the download step takes this attempt's e2e-failed-*-<attempt> artifacts").toBe(1);
    expect(readHunt(github, REPO, '22', '', false).verdict, 'the latest attempt is still going').toEqual({ hunt: false, why: expect.stringContaining('still going') });
    expect(() => readHunt(github, REPO, '22', '1; x', false)).toThrow('RED_ATTEMPT');
  });
});

describe('failed specs from a Playwright report', () => {
  test('a spec file with a failed or timed-out test, never one that passed or skipped', () => {
    const report = {
      config: { rootDir: `${repoRoot}/tests/e2e` },
      suites: [
        { file: 'a.spec.ts', specs: [{ tests: [{ status: 'expected' }] }, { tests: [{ status: 'unexpected' }] }] },
        { file: 'b.spec.ts', specs: [{ tests: [{ status: 'expected' }, { status: 'skipped' }] }] },
        { file: 'c.spec.ts', suites: [{ specs: [{ tests: [{ status: 'unexpected' }] }] }] },
        // Failed, then passed on its retry: the hunt's probes run once, so a flake there would blame a merge.
        { file: 'd.spec.ts', specs: [{ tests: [{ status: 'flaky' }] }] },
      ],
    };
    expect(failedSpecs(report)).toEqual(['tests/e2e/a.spec.ts', 'tests/e2e/c.spec.ts']);
  });

  test("the hunt's probe runs each spec once: no retry, whatever the config or the full run's shards do", () => {
    const args = probeArgs('scripts/ci-e2e-in-image.sh', '/w', ['tests/e2e/a.spec.ts']);
    expect(args.filter((a) => a.startsWith('--retries'))).toEqual(['--retries=0']);
    expect(args.slice(3, 6)).toEqual(['bunx', 'playwright', 'test']);
  });
});

describe('the PR of a merge on main', () => {
  test('a merge, a train merge and a squash; none for a plain commit', () => {
    expect(prOfSubject('Merge pull request #2584 from backnotprop/feat/guide-global-comments')).toBe(2584);
    expect(prOfSubject('Merge #2920 (feat/inbox-bro-experimental) into train D')).toBe(2920);
    expect(prOfSubject('Keep a comment when adding it fails (#2611)')).toBe(2611);
    expect(prOfSubject('chore: bump version to 0.28.54')).toBeNull();
  });
});

/** A probe over commits 0..n-1: a spec fails from the commit that breaks it on, except where it is flaky or unbuildable. */
function world(breaks: Record<string, number>, opts: { unbuildable?: number[]; passAtRed?: string[] } = {}) {
  const calls: string[] = [];
  const commits = Array.from({ length: 12 }, (_, i) => `c${i}`);
  const probe = (sha: string, specs: string[]): ProbeResult => {
    calls.push(sha);
    const i = commits.indexOf(sha);
    if (opts.unbuildable?.includes(i)) return { error: 'bun run build:hook failed' };
    const failing = specs.filter((s) => breaks[s] !== undefined && i >= breaks[s]! && !(i === commits.length - 1 && opts.passAtRed?.includes(s)));
    return { failing };
  };
  return { commits, probe, calls };
}

describe('the search for the merge that turned main red', () => {
  test('one break: the first commit where the specs fail, in a few reruns', () => {
    const w = world({ 'a.spec.ts': 7, 'b.spec.ts': 7 });
    const search = findCulprits(w.commits, ['a.spec.ts', 'b.spec.ts'], w.probe);
    expect(search.culprits).toEqual([{ sha: 'c7', specs: ['a.spec.ts', 'b.spec.ts'] }]);
    expect(search.unpinned).toBeNull();
    // The rerun on the red commit, then a bisection: not one rerun per commit.
    expect(w.calls.length).toBeLessThanOrEqual(1 + Math.ceil(Math.log2(w.commits.length)) + 1);
    const blame = blameOf(search, ['a.spec.ts', 'b.spec.ts'], (sha) => ({ pr: Number(sha.slice(1)) + 100, subject: sha }), { run: 1, sha: 'g' }, { run: 2, sha: 'c11' });
    expect(blame).toMatchObject({ verdict: 'pinned', pr: 107, sha: 'c7', specs: ['a.spec.ts', 'b.spec.ts'] });
  });

  test('two breaks: two commits, and no single PR', () => {
    const w = world({ 'a.spec.ts': 3, 'b.spec.ts': 9 });
    const search = findCulprits(w.commits, ['a.spec.ts', 'b.spec.ts'], w.probe);
    expect(search.culprits).toEqual([
      { sha: 'c3', specs: ['a.spec.ts'] },
      { sha: 'c9', specs: ['b.spec.ts'] },
    ]);
    const blame = blameOf(search, ['a.spec.ts', 'b.spec.ts'], () => ({ pr: 1, subject: '' }), null, { run: 2, sha: 'c11' });
    expect(blame).toMatchObject({ verdict: 'several', pr: null, sha: null });
  });

  test('a spec that passes on a rerun of the red commit is flaky and blames no one', () => {
    const w = world({ 'a.spec.ts': 11 }, { passAtRed: ['a.spec.ts'] });
    const search = findCulprits(w.commits, ['a.spec.ts'], w.probe);
    expect(search).toMatchObject({ confirmed: [], flaky: ['a.spec.ts'], culprits: [] });
    expect(w.calls).toEqual(['c11']);
    expect(blameOf(search, ['a.spec.ts'], () => ({ pr: 1, subject: '' }), null, { run: 2, sha: 'c11' })).toMatchObject({ verdict: 'flaky', pr: null });
    // With a real break next to it, the real one is still pinned and the flaky one listed.
    const w2 = world({ 'a.spec.ts': 11, 'b.spec.ts': 4 }, { passAtRed: ['a.spec.ts'] });
    const both = blameOf(findCulprits(w2.commits, ['a.spec.ts', 'b.spec.ts'], w2.probe), ['a.spec.ts', 'b.spec.ts'], () => ({ pr: 5, subject: '' }), null, { run: 2, sha: 'c11' });
    expect(both).toMatchObject({ verdict: 'pinned', sha: 'c4', specs: ['b.spec.ts'], flaky: ['a.spec.ts'] });
  });

  test('a commit that cannot be built is stepped around, and when it hides the break the range is named, not a guess', () => {
    const around = world({ 'a.spec.ts': 8 }, { unbuildable: [5] });
    expect(findCulprits(around.commits, ['a.spec.ts'], around.probe).culprits).toEqual([{ sha: 'c8', specs: ['a.spec.ts'] }]);
    const hidden = world({ 'a.spec.ts': 6 }, { unbuildable: [5] });
    const search = findCulprits(hidden.commits, ['a.spec.ts'], hidden.probe);
    expect(search.culprits).toEqual([]);
    expect(search.unpinned).toMatchObject({ shas: ['c5', 'c6'], specs: ['a.spec.ts'] });
    expect(blameOf(search, ['a.spec.ts'], () => ({ pr: 1, subject: '' }), null, { run: 2, sha: 'c11' })).toMatchObject({ verdict: 'unpinned', pr: null });
  });
});
