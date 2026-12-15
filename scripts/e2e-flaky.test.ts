/**
 * Flaky browser tests in CI (scripts/e2e-flaky.ts): a test that failed and
 * then passed on its one retry is listed, and the same test flaky in two full
 * heavy runs in a row turns the run red. A wrong "red" stops main and the
 * release for a flake seen once; a wrong "green" lets a chronic flake hide
 * behind its retry for ever.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { FLAKY_STEP, HEAVY_GATE, PICK_JOB, type Job, type Run } from './ci-heavy';
import { CI_RETRIES, playwrightArgs } from './ci-e2e-shard';
import { flakyTests, judge, latestHeavy, latestRecords, previousFullRun, type HeavyRecord, type Report, type ShardRecord } from './e2e-flaky';

const repoRoot = resolve(import.meta.dir, '..');
const self = { run: 50, attempt: 1, sha: 'a'.repeat(40), partial: false };

/** A report of one serial spec: `second` is how its second test went (its first and third pass). */
function serialReport(second: 'expected' | 'flaky' | 'unexpected'): Report {
  const failed = { status: 'failed', error: { message: '\x1b[31mError: expect(locator).toBeVisible() failed\x1b[39m\n\nLocator: getByRole(\'row\')' } };
  const results = { expected: [{ status: 'passed' }], flaky: [failed, { status: 'passed' }], unexpected: [failed, { ...failed }] }[second];
  return {
    suites: [{
      title: 'inbox-soft-polish.spec.ts', file: 'inbox-soft-polish.spec.ts',
      suites: [{
        title: 'Soft polish', file: 'inbox-soft-polish.spec.ts',
        specs: [
          { title: 'the list opens', tests: [{ projectName: 'chromium', status: 'expected', results: [{ status: 'passed' }, { status: 'passed' }] }] },
          { title: 'the row settles', tests: [{ projectName: 'chromium', status: second, results }] },
          // After a failure the rest of a serial group does not run; on the retry it passes from the start.
          { title: 'the row stays', tests: [{ projectName: 'chromium', status: 'expected', results: second === 'expected' ? [{ status: 'passed' }] : [{ status: 'skipped' }, { status: 'passed' }] }] },
        ],
      }],
    }],
  };
}
const ROW = '[chromium] inbox-soft-polish.spec.ts › Soft polish › the row settles';
const shard = (label: string, ids: string[], attempt = 1, note = ''): ShardRecord => ({ label, attempt, note, tests: ids.map((id) => ({ id, error: 'Error: boom' })) });

describe('a shard lists the tests that passed only on their retry', () => {
  test('passed first time: nothing; failed then passed: the test and its first error line; failed twice: not flaky', () => {
    expect(flakyTests(serialReport('expected'))).toEqual([]);
    // The test after it in the serial group (skipped, then passed on the group's retry) is not flaky.
    expect(flakyTests(serialReport('flaky'))).toEqual([{ id: ROW, error: 'Error: expect(locator).toBeVisible() failed' }]);
    expect(flakyTests(serialReport('unexpected'))).toEqual([]);
  });

  test('the shards retry once in CI; the config keeps none, so a local run sees the raw result', () => {
    expect(CI_RETRIES).toBe(1);
    expect(playwrightArgs(['tests/e2e/a.spec.ts'], false, CI_RETRIES)).toContain('--retries=1');
    const config = readFileSync(join(repoRoot, 'tests/e2e/playwright.config.ts'), 'utf8');
    expect(config).toMatch(/\n\s*retries: 0,/);
  });
});

describe('the heavy run: one list across the shards, and twice in a row is red', () => {
  const previous = (ids: string[]) => ({ run: 40, tests: ids.map((id) => ({ id, error: 'Error: earlier' })) });

  test('a run where nothing was flaky, or a test was flaky once, stays green and lists it on a green run too', () => {
    expect(judge([shard('shard-1', []), shard('smoke', [])], previous([ROW]), self)).toMatchObject({ red: false, twice: [] });
    const once = judge([shard('shard-1', [ROW]), shard('shard-2', [])], previous([]), self);
    expect(once.red).toBe(false);
    expect(once.lines.join('\n')).toContain(`- ${ROW} (shard-1): Error: boom`);
    expect(once.record.tests.map((t) => t.id), 'kept for the next run').toEqual([ROW]);
  });

  test('flaky now and in the previous full run is red, by name; a different test flaky before is not', () => {
    const twice = judge([shard('shard-3', [ROW, 'other'])], previous([ROW]), self);
    expect(twice.red).toBe(true);
    expect(twice.twice.map((t) => t.id)).toEqual([ROW]);
    expect(twice.lines.join('\n')).toContain('heavy run 40');
    expect(judge([shard('shard-3', [ROW])], previous(['[webkit] another.spec.ts › x']), self).red).toBe(false);
    // The same title in another browser is another test.
    expect(judge([shard('shard-3', [ROW])], previous([ROW.replace('chromium', 'webkit')]), self).red).toBe(false);
  });

  test('a previous record that cannot be read is said and never turns the run red; nor do records of this run that cannot be read', () => {
    const missing = judge([shard('shard-3', [ROW])], { error: 'heavy run 40 has no flaky record' }, self);
    expect(missing.red).toBe(false);
    expect(missing.lines.join('\n')).toContain('could not be read (heavy run 40 has no flaky record)');
    const unread = judge(null, previous([ROW]), self);
    expect(unread.red).toBe(false);
    expect(unread.record.notes).toContain("this run's flaky records could not be read");
  });

  test('a partial run is judged against the previous full run, and its own record is never the previous one', () => {
    expect(judge([shard('shard-3', [ROW])], previous([ROW]), { ...self, partial: true }).red).toBe(true);
    const gate = (conclusion: string): Job => ({ name: HEAVY_GATE, status: 'completed', conclusion });
    const jobs: Record<number, Job[]> = {
      48: [{ name: PICK_JOB, status: 'completed', conclusion: 'success' }, { name: 'Heavy CI (partial run)', status: 'completed', conclusion: 'success' }],
      47: [{ name: HEAVY_GATE, status: 'completed', conclusion: 'skipped' }],
      46: [gate('failure')],
      45: [gate('success')],
    };
    const run = (id: number, over: Partial<Run> = {}): Run => ({ id, event: 'schedule', head_branch: 'main', head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'success', ...over });
    const runs = [run(51), run(49, { status: 'in_progress', conclusion: null }), run(48, { event: 'workflow_dispatch' }), run(47), run(46, { conclusion: 'failure' }), run(45)];
    // Not itself or newer, not one still going, not a partial run, not a scheduled run that skipped: a red full run counts.
    expect(previousFullRun(runs, 50, (id) => jobs[id] ?? [])?.id).toBe(46);
    expect(previousFullRun([run(44, { head_branch: 'feature' }), run(43, { event: 'push' })], 50, () => [gate('success')])).toBeNull();
  });

  test('a re-run attempt: each shard counts its latest attempt, and the previous run its latest record', () => {
    const records = [shard('shard-3', [ROW], 1), shard('shard-3', [], 2), shard('shard-4', ['x'], 1)];
    expect(latestRecords(records).map((r) => [r.label, r.attempt])).toEqual([['shard-3', 2], ['shard-4', 1]]);
    expect(judge(records, previous([ROW]), { ...self, attempt: 2 }).red, 'shard 3 passed clean when re-run').toBe(false);
    const heavy = (attempt: number, ids: string[]): HeavyRecord => ({ run: 40, attempt, sha: '', partial: false, notes: [], tests: ids.map((id) => ({ id, error: '' })) });
    expect(latestHeavy([heavy(2, [ROW]), heavy(1, []), heavy(3, ['x'])])?.tests.map((t) => t.id)).toEqual(['x']);
  });
});

describe('the workflows', () => {
  const yaml = (file: string) => Bun.YAML.parse(readFileSync(join(repoRoot, '.github/workflows', file), 'utf8')) as { jobs: Record<string, { steps?: { name?: string; uses?: string; run?: string; with?: Record<string, string> }[] }> };

  test('the shards and the smoke keep e2e-flaky-* records; heavy-ci reads them, keeps heavy-flaky-*, and has the step the gate reads by name', () => {
    const uploads = (file: string, job: string) => (yaml(file).jobs[job]!.steps ?? []).filter((s) => s.uses?.startsWith('actions/upload-artifact')).map((s) => s.with!.name!);
    expect(uploads('inbox-e2e.yml', 'inbox-window-e2e')).toContain('e2e-flaky-shard-${{ matrix.shard }}-${{ github.run_attempt }}');
    expect(uploads('browser-smoke.yml', 'smoke')).toContain('e2e-flaky-smoke-${{ github.run_attempt }}');
    const steps = yaml('heavy.yml').jobs['heavy-ci']!.steps!;
    expect(steps.find((s) => s.uses?.startsWith('actions/download-artifact'))?.with?.pattern).toBe('e2e-flaky-*');
    expect(steps.find((s) => s.name === FLAKY_STEP)?.run).toContain('scripts/e2e-flaky.ts heavy');
    expect(uploads('heavy.yml', 'heavy-ci')).toContain('heavy-flaky-${{ github.run_attempt }}');
  });
});
