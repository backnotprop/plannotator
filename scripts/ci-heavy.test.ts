/**
 * The heavy run's verdict and the release's gate on it (scripts/ci-heavy.ts).
 * A wrong answer here lets a release publish without the full suites (a
 * skipped, red, cancelled or foreign run counted as green), strands a release
 * whose commit main has left, or hides which suite turned main red first.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { EXPECTED_SKIPS, GREEN_LOOKBACK, HEAVY_GATE, HUNT_TITLE, OLD_BLAME_JOB, PARTIAL_TITLE, PICK_JOB, RANGE_LIMIT, SHARD_JOB, failedSuites, huntLines, findLastGreen, firstFailedJob, gateRun, gateVerdict, lastGreenHeavy, pagedJobs, rangeLines, resultOf, suiteOrder, unexpectedSkips, type Git, type Job, type Run } from './ci-heavy';

const repoRoot = resolve(import.meta.dir, '..');
const SHA = 'a'.repeat(40);
const TAG = 'v1.2.3';
const run = (id: number, over: Partial<Run> = {}): Run => ({
  id, event: 'schedule', head_branch: 'main', head_sha: SHA, status: 'completed', conclusion: 'success', path: '.github/workflows/heavy.yml', ...over,
});
/** Run 3's heavy-ci job was skipped (a scheduled run that found main's head covered); every other run's passed. */
const jobsOf = (id: number): Job[] => [{ name: HEAVY_GATE, status: 'completed', conclusion: id === 3 ? 'skipped' : 'success' }];

describe('the release gate', () => {
  test('a passed heavy run on main whose check ran counts, on exactly the tagged commit', () => {
    expect(gateRun([run(5)], SHA, jobsOf)?.id).toBe(5);
    expect(gateRun([run(5, { event: 'workflow_dispatch' })], SHA, jobsOf, TAG)?.id).toBe(5);
    for (const [why, r] of [
      ['a scheduled run that skipped', run(3)],
      ['a red run', run(5, { conclusion: 'failure' })],
      ['a cancelled run', run(5, { conclusion: 'cancelled' })],
      ['still running', run(5, { status: 'in_progress', conclusion: null })],
      ['another commit', run(5, { head_sha: 'b'.repeat(40) })],
      ['a PR branch', run(5, { head_branch: 'feature', event: 'workflow_dispatch' })],
      ['a light push run', run(5, { event: 'push' })],
      ['another workflow', run(5, { path: '.github/workflows/test.yml' })],
    ] as const) expect(gateRun([r], SHA, jobsOf, TAG), why).toBeNull();
    const partial = (): Job[] => [{ name: PICK_JOB, status: 'completed', conclusion: 'success' }, { name: HEAVY_GATE, status: 'completed', conclusion: 'success' }];
    expect(gateRun([run(5, { event: 'workflow_dispatch' })], SHA, partial, TAG), 'a partial run, even one whose check kept the full name').toBeNull();
  });

  test('a heavy run dispatched on the release tag itself counts, so a tag whose commit main has left can still pass', () => {
    const onTag = run(6, { event: 'workflow_dispatch', head_branch: TAG });
    expect(gateRun([onTag], SHA, jobsOf, TAG)?.id).toBe(6);
    expect(gateRun([onTag], SHA, jobsOf), 'only for the tag being released').toBeNull();
    expect(gateRun([onTag], SHA, jobsOf, 'v9.9.9'), 'another tag').toBeNull();
    expect(gateRun([run(6, { event: 'workflow_dispatch', head_branch: TAG, conclusion: 'cancelled' })], SHA, jobsOf, TAG)).toBeNull();
    expect(gateRun([run(6, { event: 'push', head_branch: TAG })], SHA, jobsOf, TAG), 'not a heavy event').toBeNull();
  });

  test('waits while a heavy run on the commit is still going, on main or on the tag, and never for one elsewhere', () => {
    const going = { status: 'in_progress', conclusion: null };
    expect(gateVerdict([run(7, going), run(5)], SHA, jobsOf, TAG)).toEqual({ green: run(5) });
    expect(gateVerdict([run(7, going)], SHA, jobsOf, TAG)).toEqual({ going: run(7, going) });
    expect(gateVerdict([run(7, { ...going, status: 'queued', event: 'workflow_dispatch', head_branch: TAG })], SHA, jobsOf, TAG)).toHaveProperty('going');
    expect(gateVerdict([run(7, { ...going, event: 'workflow_dispatch', head_branch: 'feature' })], SHA, jobsOf, TAG)).toEqual({ none: true });
    expect(gateVerdict([run(7, { ...going, head_sha: 'b'.repeat(40) })], SHA, jobsOf, TAG)).toEqual({ none: true });
    expect(gateVerdict([run(3)], SHA, jobsOf, TAG), 'a finished run that skipped is not waited for').toEqual({ none: true });
  });

  test('the hunt for the breaking merge (a run of e2e-blame.yml on the same commit) never makes it green, red or waited for', () => {
    const hunt = (conclusion: string | null) => run(8, { event: 'workflow_run', path: '.github/workflows/e2e-blame.yml', status: conclusion ? 'completed' : 'in_progress', conclusion });
    expect(gateVerdict([hunt(null), run(5, { conclusion: 'failure' })], SHA, jobsOf, TAG), 'a red run whose hunt is still going: refused at once').toEqual({ none: true });
    for (const conclusion of ['success', 'failure', 'skipped']) {
      expect(gateVerdict([hunt(conclusion), run(5)], SHA, jobsOf, TAG), `a green run beside a hunt that ended ${conclusion}`).toEqual({ green: run(5) });
      expect(gateVerdict([hunt(conclusion)], SHA, () => [{ name: HEAVY_GATE, status: 'completed', conclusion: 'success' }], TAG), 'a hunt alone').toEqual({ none: true });
    }
  });
});

describe('the heavy run summary', () => {
  const heavy = readFileSync(join(repoRoot, '.github/workflows/heavy.yml'), 'utf8');

  test('names the failed suites in heavy.yml order, and the first failed job by start time', () => {
    const order = suiteOrder(heavy);
    expect(order[0]).toBe('test');
    expect(order).not.toContain('head');
    const needs = Object.fromEntries(order.map((id) => [id, { result: 'success' }]));
    expect(failedSuites({ ...needs, head: { result: 'skipped' } }, order)).toEqual([]);
    expect(failedSuites({ ...needs, dast: { result: 'failure' }, windows: { result: 'cancelled' } }, order)).toEqual(['windows', 'dast']);
    expect(failedSuites({ ...needs, 'inbox-pi': { result: 'skipped' } }, order), 'a suite that did not run is not green').toEqual(['inbox-pi']);
    const { windows: _left, ...withoutWindows } = needs;
    expect(failedSuites(withoutWindows, order), 'a suite heavy-ci does not need is not green').toEqual(['windows']);
    expect(resultOf(withoutWindows, 'windows')).toBe('missing');
    expect(failedSuites({}, order), 'no needs at all is not green').toEqual(order);
    expect(firstFailedJob([
      { name: 'Windows / Uninstall lifecycle', status: 'completed', conclusion: 'failure', started_at: '2026-12-10T10:05:00Z' },
      { name: 'Test / Unit tests (unit-3)', status: 'completed', conclusion: 'failure', started_at: '2026-12-10T10:01:00Z' },
      { name: 'Test / Checks', status: 'completed', conclusion: 'success', started_at: '2026-12-10T10:00:00Z' },
    ])).toBe('Test / Unit tests (unit-3)');
    expect(firstFailedJob([{ name: 'x', status: 'completed', conclusion: 'success' }])).toBeNull();
  });

  test('the range starts at the newest earlier heavy run on main that really ran and passed', () => {
    const runs = [run(9), run(7, { head_sha: 'c'.repeat(40) }), run(6, { event: 'workflow_dispatch', head_branch: TAG }), run(3), run(2, { head_sha: 'd'.repeat(40) })];
    expect(lastGreenHeavy(runs, 8, jobsOf)?.id, 'newer runs and this one are left out').toBe(7);
    expect(lastGreenHeavy(runs, 7, jobsOf)?.id, 'a run on a tag and a skipped scheduled run are not main\'s green runs').toBe(2);
    expect(lastGreenHeavy([run(3)], 8, jobsOf)).toBeNull();
  });

  /** A stand-in git with `total` first-parent commits in the range, which honours `-n<N>`. */
  const fakeGit = (total: number, fail?: string): Git => (args) => {
    if (fail) return { ok: false, out: '', err: `fatal: ${fail}\n` };
    if (args[0] === 'rev-list') return { ok: true, out: `${total}\n`, err: '' };
    const limit = Number(args.find((a) => /^-n\d+$/.test(a))?.slice(2) ?? Infinity);
    return { ok: true, out: Array.from({ length: Math.min(total, limit) }, (_, i) => `- ${String(i).padStart(9, '0')} Merge #${i}`).join('\n'), err: '' };
  };

  test('the last green run is looked for past the first page of skipped scheduled runs, and the search is bounded', () => {
    // 250 passed runs whose heavy-ci skipped (an idle main), then a green one.
    const skippedIds = new Set(Array.from({ length: 250 }, (_, i) => 1000 - i));
    const all = [...[...skippedIds].map((id) => run(id)), run(500)];
    const jobs = (id: number): Job[] => [{ name: HEAVY_GATE, status: 'completed', conclusion: skippedIds.has(id) ? 'skipped' : 'success' }];
    const pages: number[] = [];
    const found = findLastGreen((n) => (pages.push(n), all.slice((n - 1) * 100, n * 100)), 2000, jobs);
    expect(found.green?.id).toBe(500);
    expect(pages).toEqual([1, 2, 3]);
    const none = findLastGreen((n) => Array.from({ length: 100 }, (_, i) => run(10_000 - n * 100 - i)), 99_999, () => []);
    expect(none.green).toBeNull();
    expect(none.read).toBe(GREEN_LOOKBACK);
  });

  test('the commit list is bounded and counted, and a git failure is said, never shown as an empty range', () => {
    const green = run(7, { head_sha: 'c'.repeat(40) });
    const many = rangeLines(green, fakeGit(RANGE_LIMIT + 50));
    expect(many[0]).toStartWith(`${RANGE_LIMIT + 50} commits on main since the last green heavy run (run 7, ccccccccc)`);
    expect(many.filter((l) => l.startsWith('- ') && l.includes('Merge #'))).toHaveLength(RANGE_LIMIT);
    expect(many.at(-1)).toBe('- … and 50 older commits');

    expect(rangeLines(green, fakeGit(3)).filter((l) => l.includes('Merge #'))).toHaveLength(3);
    expect(rangeLines(green, fakeGit(0))[0]).toStartWith('No commits since the last green heavy run');

    const broken = rangeLines(green, fakeGit(5, 'bad object cccccccc'));
    expect(broken).toHaveLength(1);
    expect(broken[0]).toContain('could not be listed (git: fatal: bad object');
    expect(broken[0]).not.toStartWith('No commits');
  });

  test('on main it points to the hunt only when a browser suite shard failed or timed out, not its build or plan job', () => {
    const ref = process.env.GITHUB_REF;
    process.env.GITHUB_REF = 'refs/heads/main';
    try {
      const needs = { 'inbox-e2e': { result: 'failure' } };
      const e2e = (name: string, conclusion: string): Job => ({ name: `Inbox window e2e / ${name}`, status: 'completed', conclusion });
      const shard = (conclusion: string) => e2e(`${SHARD_JOB}3/16)`, conclusion);
      expect(huntLines(needs, [shard('failure')]).join('\n')).toContain(HUNT_TITLE);
      expect(huntLines(needs, [shard('timed_out')]).join('\n')).toContain(HUNT_TITLE);
      expect(huntLines(needs, [e2e('Inbox window (build the apps)', 'failure'), shard('skipped')]), 'only the build failed: nothing to hunt').toEqual([]);
      expect(huntLines({ 'inbox-e2e': { result: 'success' } }, [shard('failure')])).toEqual([]);
      process.env.GITHUB_REF = 'refs/heads/feat';
      expect(huntLines(needs, [shard('failure')]), 'never off main').toEqual([]);
    } finally {
      if (ref === undefined) delete process.env.GITHUB_REF;
      else process.env.GITHUB_REF = ref;
    }
  });
});

describe('the jobs a heavy run must not skip', () => {
  const job = (name: string, conclusion: string): Job => ({ name, status: 'completed', conclusion });

  test('a skipped job outside the expected two makes the run red, though its suite reported success', () => {
    const jobs = [
      job('Test / Unit tests (unit-1)', 'success'),
      ...EXPECTED_SKIPS.map((name) => job(name, 'skipped')),
    ];
    expect(unexpectedSkips(jobs)).toEqual([]);
    expect(unexpectedSkips([...jobs, job('Windows / install.cmd (Windows integration)', 'skipped'), job('Test / Website (the site\'s build and its own checks)', 'skipped')]))
      .toEqual(['Windows / install.cmd (Windows integration)', "Test / Website (the site's build and its own checks)"]);
  });

  test('the expected skips are the real names of the head check and the pick job, as the jobs API shows them, and the e2e blame as older runs show it', () => {
    const jobsOf = (file: string) => (Bun.YAML.parse(readFileSync(join(repoRoot, '.github/workflows', file), 'utf8')) as { jobs: Record<string, { name?: string }> }).jobs;
    const heavy = jobsOf('heavy.yml');
    expect(EXPECTED_SKIPS).toContain(heavy.head!.name!);
    expect(EXPECTED_SKIPS).toContain(heavy.pick!.name!);
    expect(PICK_JOB).toBe(heavy.pick!.name!);
    const runName = (Bun.YAML.parse(readFileSync(join(repoRoot, '.github/workflows/heavy.yml'), 'utf8')) as { 'run-name': string })['run-name'];
    expect(runName, 'a partial run is known by its title before its pick job ends').toContain(`format('${PARTIAL_TITLE}{0})', inputs.lanes)`);
    expect(jobsOf('inbox-e2e.yml').blame, 'the hunt runs beside the heavy run, never in it').toBeUndefined();
    expect(OLD_BLAME_JOB, 'heavy runs from before the move show the blame job by this name').toBe(`${heavy['inbox-e2e']!.name} / ${jobsOf('e2e-blame.yml').blame!.name}`);
    expect(EXPECTED_SKIPS).toEqual([heavy.head!.name!, PICK_JOB, OLD_BLAME_JOB]);
  });

  test('a jobs list over 100 is read to its last page', () => {
    const all = Array.from({ length: 230 }, (_, i) => job(`j${i}`, 'success'));
    const pages: number[] = [];
    const got = pagedJobs((n) => (pages.push(n), { jobs: all.slice((n - 1) * 100, n * 100), total_count: all.length }));
    expect(got).toHaveLength(230);
    expect(pages).toEqual([1, 2, 3]);
    const low: number[] = [];
    expect(pagedJobs((n) => (low.push(n), { jobs: all.slice((n - 1) * 100, n * 100), total_count: 100 })), 'a count that is too low hides no job').toHaveLength(230);
    expect(low, 'only a short page ends the list').toEqual([1, 2, 3]);
    expect(() => pagedJobs(() => ({ jobs: all.slice(0, 100) })), 'more pages than it reads throws rather than hide a job').toThrow('too many to read');
  });
});

describe('heavy.yml', () => {
  type Job = { uses?: string; needs?: string[]; if?: string };
  const wf = Bun.YAML.parse(readFileSync(join(repoRoot, '.github/workflows/heavy.yml'), 'utf8')) as { jobs: Record<string, Job> };

  test('its check needs every suite it calls, and never runs in a cancelled run', () => {
    const suites = Object.entries(wf.jobs).filter(([, j]) => j.uses).map(([id]) => id);
    expect(suites.length).toBeGreaterThanOrEqual(7);
    expect([...(wf.jobs['heavy-ci']!.needs ?? [])].filter((id) => id !== 'head' && id !== 'pick').sort()).toEqual(suites.sort());
    expect(wf.jobs['heavy-ci']!.if).not.toContain('always()');
    expect(wf.jobs['heavy-ci']!.if).toContain('!cancelled()');
  });

  test('every workflow it calls can be called, and keeps a trigger of its own to run by hand', () => {
    for (const [id, job] of Object.entries(wf.jobs)) {
      if (!job.uses) continue;
      const file = job.uses.replace('./', '');
      const called = Bun.YAML.parse(readFileSync(join(repoRoot, file), 'utf8')) as { on: Record<string, unknown> };
      expect(Object.keys(called.on), `${id}: ${file}`).toEqual(expect.arrayContaining(['workflow_call', 'workflow_dispatch']));
    }
  });

  test('DAST called by a heavy run is in a group of that run alone, so a concurrent heavy run cannot cancel it', () => {
    const dast = Bun.YAML.parse(readFileSync(join(repoRoot, '.github/workflows/dast.yml'), 'utf8')) as { concurrency: { group: string } };
    expect(dast.concurrency.group).toContain("format('run-{0}', github.run_id)");
    expect(dast.concurrency.group).toContain("'/.github/workflows/dast.yml@'");
  });
});
