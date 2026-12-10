/**
 * The heavy run's verdict and the release's gate on it (scripts/ci-heavy.ts).
 * A wrong answer here lets a release publish without the full suites (a
 * skipped, red or foreign run counted as green), or hides which suite turned
 * main red first.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HEAVY_GATE, failedSuites, firstFailedJob, gateRun, lastGreenHeavy, suiteOrder, type Job, type Run } from './ci-heavy';

const SHA = 'a'.repeat(40);
const run = (id: number, over: Partial<Run> = {}): Run => ({
  id, event: 'schedule', head_branch: 'main', head_sha: SHA, status: 'completed', conclusion: 'success', path: '.github/workflows/heavy.yml', ...over,
});
/** Run 3's heavy-ci job was skipped (a scheduled run that found main's head covered); every other run's passed. */
const jobsOf = (id: number): Job[] => [{ name: HEAVY_GATE, status: 'completed', conclusion: id === 3 ? 'skipped' : 'success' }];

describe('the release gate', () => {
  test('only a passed heavy run on main whose check ran counts, on exactly the tagged commit', () => {
    expect(gateRun([run(5)], SHA, jobsOf)?.id).toBe(5);
    expect(gateRun([run(5, { event: 'workflow_dispatch' })], SHA, jobsOf)?.id).toBe(5);
    for (const [why, r] of [
      ['a scheduled run that skipped', run(3)],
      ['a red run', run(5, { conclusion: 'failure' })],
      ['still running', run(5, { status: 'in_progress', conclusion: null })],
      ['another commit', run(5, { head_sha: 'b'.repeat(40) })],
      ['a PR branch', run(5, { head_branch: 'feature' })],
      ['a light push run', run(5, { event: 'push' })],
      ['another workflow', run(5, { path: '.github/workflows/test.yml' })],
    ] as const) expect(gateRun([r], SHA, jobsOf), why).toBeNull();
  });
});

describe('the heavy run summary', () => {
  const heavy = readFileSync(join(resolve(import.meta.dir, '..'), '.github/workflows/heavy.yml'), 'utf8');

  test('names the failed suites in heavy.yml order, and the first failed job by start time', () => {
    const order = suiteOrder(heavy);
    expect(order[0]).toBe('test');
    expect(order).not.toContain('head');
    const needs = Object.fromEntries(order.map((id) => [id, { result: 'success' }]));
    expect(failedSuites({ ...needs, head: { result: 'skipped' } }, order)).toEqual([]);
    expect(failedSuites({ ...needs, dast: { result: 'failure' }, windows: { result: 'cancelled' } }, order)).toEqual(['windows', 'dast']);
    expect(firstFailedJob([
      { name: 'Windows / Uninstall lifecycle', status: 'completed', conclusion: 'failure', started_at: '2026-12-10T10:05:00Z' },
      { name: 'Test / Unit tests (unit-3)', status: 'completed', conclusion: 'failure', started_at: '2026-12-10T10:01:00Z' },
      { name: 'Test / Checks', status: 'completed', conclusion: 'success', started_at: '2026-12-10T10:00:00Z' },
    ])).toBe('Test / Unit tests (unit-3)');
    expect(firstFailedJob([{ name: 'x', status: 'completed', conclusion: 'success' }])).toBeNull();
  });

  test('the range starts at the newest earlier heavy run that really ran and passed', () => {
    const runs = [run(9), run(7, { head_sha: 'c'.repeat(40) }), run(3), run(2, { head_sha: 'd'.repeat(40) })];
    expect(lastGreenHeavy(runs, 8, jobsOf)?.id, 'newer runs and this one are left out').toBe(7);
    expect(lastGreenHeavy(runs, 5, jobsOf)?.id, 'a skipped scheduled run is not green').toBe(2);
    expect(lastGreenHeavy([run(3)], 8, jobsOf)).toBeNull();
  });
});
