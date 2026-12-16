/**
 * Guard for the Test workflow's lanes (scripts/ci-test-lane.ts).
 *
 * The suite runs as parallel jobs, one lane each. Each failure this catches
 * would make CI pass while running fewer tests than before:
 *  - a lane in the script but missing from the workflow's matrix (its files
 *    never run), or a matrix entry the script does not know;
 *  - the plain shards losing a bunfig.toml ignore pattern (a CLI
 *    `--path-ignore-patterns` replaces bunfig's, so the e2e and relay specs
 *    would run where they cannot pass) or not leaving out a heavy file;
 *  - a heavy file that is gone, listed twice, or inside an ignored folder;
 *  - the DOM list naming a missing or repeated file, or a file the workflow
 *    runs in its own process (the real @pierre/diffs files must never share a
 *    process with the list, whose mocks are process-global);
 *  - a PR's affected list (CI_AFFECTED_TESTS) dropping files between its
 *    shards, a heavy lane running files it was not given, or an unset or
 *    unreadable list running less than the full lane.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DOM_SHARDS,
  HEAVY_LANES,
  LANE_OUTPUT_LIMIT_LINES,
  LANE_TIME_LIMIT_MS,
  UNIT_SHARDS,
  affectedFromEnv,
  bunfigIgnorePatterns,
  domList,
  heavyFiles,
  laneNames,
  laneRuns,
  repoRoot,
  runWatched,
  type WatchOptions,
} from './ci-test-lane';

const workflow = readFileSync(join(repoRoot, '.github/workflows/test.yml'), 'utf8');

/** Every lane of the workflow's matrices: the full list each falls back to (the plan picks fewer on a PR). */
function matrixLanes(): string[] {
  return [...workflow.matchAll(/^\s*lane:\s*\$\{\{ fromJSON\(needs\.plan\.outputs\.\w+ \|\| '(\[[^']*\])'\) \}\}/gm)].flatMap((m) => JSON.parse(m[1]) as string[]);
}

describe('Test workflow lanes', () => {
  test('the workflow matrix runs every lane exactly once, and no other', () => {
    const lanes = matrixLanes();
    expect(lanes.length).toBe(new Set(lanes).size);
    expect([...lanes].sort()).toEqual([...laneNames()].sort());
    expect(laneNames().length).toBe(Object.keys(HEAVY_LANES).length + UNIT_SHARDS + DOM_SHARDS);
  });

  test('the unit and dom jobs run their lane through the script, after vendor.sh', () => {
    // A matrix that names every lane runs nothing if its job stops calling the
    // script (or calls it before the Pi extension's shared copies exist).
    const jobs = (Bun.YAML.parse(workflow) as { jobs: Record<string, { steps?: { run?: string; env?: Record<string, string> }[] }> }).jobs;
    for (const name of ['unit', 'dom']) {
      const runs = (jobs[name]?.steps ?? []).map((step) => step.run?.trim());
      const vendor = runs.indexOf('bash apps/pi-extension/vendor.sh');
      const lane = runs.indexOf('bun run scripts/ci-test-lane.ts "$LANE"');
      expect(vendor, `${name}: vendor.sh step`).toBeGreaterThanOrEqual(0);
      expect(lane, `${name}: lane step after vendor.sh`).toBeGreaterThan(vendor);
      expect(jobs[name].steps![lane].env?.LANE, `${name}: LANE`).toBe('${{ matrix.lane }}');
    }
  });

  test('every plain shard passes bunfig.toml ignore patterns again, plus every heavy file', () => {
    const patterns = bunfigIgnorePatterns();
    expect(patterns).toContain('tests/e2e/**');
    for (let k = 1; k <= UNIT_SHARDS; k++) {
      const [run] = laneRuns(`unit-${k}`);
      expect(run.args).toContain(`--shard=${k}/${UNIT_SHARDS}`);
      const ignored = run.args.filter((a) => a.startsWith('--path-ignore-patterns=')).map((a) => a.slice('--path-ignore-patterns='.length));
      expect([...ignored].sort()).toEqual([...patterns, ...heavyFiles()].sort());
    }
  });

  test('every heavy file exists, runs in one lane only, and is not under a bunfig ignore pattern', () => {
    const files = heavyFiles();
    expect(files.length).toBe(new Set(files).size);
    for (const file of files) {
      expect(existsSync(join(repoRoot, file)), file).toBe(true);
      for (const pattern of bunfigIgnorePatterns()) expect(new Bun.Glob(pattern).match(file), `${file} vs ${pattern}`).toBe(false);
    }
    for (const [lane, list] of Object.entries(HEAVY_LANES)) {
      expect(laneRuns(lane).map((run) => run.args)).toEqual(list.map((file) => ['test', `./${file}`]));
    }
  });

  test('the installer tests (about 4.5 min alone) run in a heavy lane, and that lane gets PowerShell on a self-hosted machine', () => {
    const lane = Object.entries(HEAVY_LANES).find(([, list]) => list.includes('scripts/install.test.ts'))?.[0];
    expect(lane, 'scripts/install.test.ts in HEAVY_LANES').toBeDefined();
    const jobs = (Bun.YAML.parse(workflow) as { jobs: Record<string, { steps?: { name?: string; if?: string }[] }> }).jobs;
    const pwsh = (jobs.unit?.steps ?? []).filter((step) => /PowerShell/.test(step.name ?? ''));
    expect(pwsh.length).toBe(2);
    for (const step of pwsh) expect(step.if, step.name).toContain(`matrix.lane == '${lane}'`);
  });

  test('the DOM list names existing files once each, none the workflow runs in its own process', () => {
    const list = domList();
    expect(list.length).toBeGreaterThan(300);
    expect(list.length).toBe(new Set(list).size);
    for (const file of list) expect(existsSync(join(repoRoot, file)), file).toBe(true);
    const inWorkflow = new Set(workflow.match(/[\w./-]+\.test\.tsx?/g) ?? []);
    expect(list.filter((file) => inWorkflow.has(file))).toEqual([]);
  });

  test('every DOM shard runs the whole list with happy-dom and --isolate', () => {
    for (let k = 1; k <= DOM_SHARDS; k++) {
      const [run] = laneRuns(`dom-${k}`);
      expect(run.env).toEqual({ DOM_TESTS: '1' });
      expect(run.args.slice(0, 3)).toEqual(['test', '--isolate', `--shard=${k}/${DOM_SHARDS}`]);
      expect(run.args.slice(3)).toEqual(domList());
    }
  });

  test("a PR's affected list: the shards split it with nothing dropped, heavy lanes run only the listed files", () => {
    const heavy = HEAVY_LANES['heavy-mod']![0]!;
    const files = ['a.test.ts', 'b.test.ts', heavy];
    const affected = { files, shards: 2 };
    const unit = [1, 2].map((k) => laneRuns(`unit-${k}`, affected));
    for (const [run] of unit) {
      expect(run!.args.slice(1, 2)).toEqual([expect.stringMatching(/^--shard=[12]\/2$/)]);
      expect(run!.args.slice(2)).toEqual(['./a.test.ts', './b.test.ts']);
    }
    expect(laneRuns('unit-3', affected), 'a shard past the plan runs nothing').toEqual([]);
    // A light plan may have more unit lanes than the full sweep: its last one runs, one past it is refused.
    const wide = { files, shards: UNIT_SHARDS + 2 };
    expect(laneRuns(`unit-${UNIT_SHARDS + 2}`, wide)[0]!.args[1]).toBe(`--shard=${UNIT_SHARDS + 2}/${UNIT_SHARDS + 2}`);
    expect(() => laneRuns(`unit-${UNIT_SHARDS + 3}`, wide)).toThrow(/unknown lane/);
    expect(laneRuns('heavy-mod', affected).map((r) => r.args)).toEqual([['test', `./${heavy}`]]);
    expect(laneRuns('heavy-agents', affected)).toEqual([]);
    const [dom] = laneRuns('dom-1', { files: ['c.test.tsx'], shards: 1 });
    expect(dom).toEqual({ args: ['test', '--isolate', '--shard=1/1', './c.test.tsx'], env: { DOM_TESTS: '1' } });
  });

  test('an unset, empty or unreadable affected list runs the full lane', () => {
    expect(affectedFromEnv({})).toBeNull();
    expect(affectedFromEnv({ CI_AFFECTED_TESTS: '' })).toBeNull();
    expect(affectedFromEnv({ CI_AFFECTED_TESTS: 'not json' })).toBeNull();
    expect(affectedFromEnv({ CI_AFFECTED_TESTS: '{"a":1}' })).toBeNull();
    expect(affectedFromEnv({ CI_AFFECTED_TESTS: '["x.test.ts"]', CI_AFFECTED_SHARDS: '1' })).toEqual({ files: ['x.test.ts'], shards: 1 });
  });

  test('an unknown lane is refused', () => {
    expect(() => laneRuns('unit-0')).toThrow(/unknown lane/);
    expect(() => laneRuns(`dom-${DOM_SHARDS + 1}`)).toThrow(/unknown lane/);
  });
});

describe('a runaway lane fails like a test, naming its file', () => {
  const child = (script: string) => [process.execPath, '-e', script];
  /** A process the run leaves behind, holding the run's stdout and stderr open for 10 s (as a server a test leaked would). */
  const leak = `Bun.spawn([process.execPath, '-e', 'setTimeout(() => {}, 10_000)'], { stdio: ['ignore', 'inherit', 'inherit'] });`;
  const watch = (script: string, over: Partial<WatchOptions> = {}) => {
    const out: string[] = [];
    const write: WatchOptions['write'] = (_stream, chunk) => void out.push(typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk));
    const opts: WatchOptions = { cwd: repoRoot, env: { ...process.env }, maxLines: 200, deadline: Date.now() + 60_000, label: 'lane t', graceMs: 300, write, ...over };
    const started = Date.now();
    return runWatched(child(script), opts).then((result) => ({ ...result, out: out.join(''), ms: Date.now() - started }));
  };

  test('a run that prints past the limit is stopped, prints the error line naming its file, and fails', async () => {
    const run = await watch("console.error('packages/a/one.test.ts:'); console.error('packages/b/two.test.tsx:'); for (;;) console.error('x'.repeat(10));");
    expect(run.exitCode).toBe(1);
    expect(run.out).toContain('::error::lane t: stopped because it printed more than 200 lines');
    expect(run.out).toContain('while running packages/b/two.test.tsx');
    expect(run.out.split('\n').length).toBeLessThan(400);
  });

  test("on GitHub Actions Bun heads each file with ::group::, and the stop still names the file", async () => {
    const run = await watch("console.log('::group::apps/a/one.test.ts:'); console.log('::endgroup::'); console.log('::group::scripts/two.test.ts:'); for (;;) console.log('x');");
    expect(run.out).toContain('it printed more than 200 lines (a failing expect printing a whole object?) while running scripts/two.test.ts');
  });

  test('a hung run whose leaked process holds the pipes is stopped at the deadline and still ends', async () => {
    const run = await watch(`console.error('packages/a/slow.test.ts:'); ${leak} setTimeout(() => {}, 60_000);`, { deadline: Date.now() + 1_000 });
    expect(run.exitCode).toBe(1);
    expect(run.out).toContain("::error::lane t: stopped because it reached the lane's time limit while running packages/a/slow.test.ts");
    expect(run.ms).toBeLessThan(5_000);
  });

  test('a healthy run that leaked a process still ends, with its own exit code', async () => {
    for (const code of [0, 3]) {
      const run = await watch(`${leak} console.log('ok'); process.exit(${code})`);
      expect(run.exitCode).toBe(code);
      expect(run.stopped).toBeUndefined();
      expect(run.out).not.toContain('::error::');
      expect(run.ms).toBeLessThan(5_000);
    }
  });

  test('a run within its limits passes its output through and keeps its exit code', async () => {
    const run = await watch("console.log('packages/a/ok.test.ts:'); console.log('(pass) fine'); process.exit(0)");
    expect(run).toMatchObject({ exitCode: 0, stopped: undefined });
    expect(run.out).toBe('packages/a/ok.test.ts:\n(pass) fine\n');
  });

  test('the limits leave a full lane room (about 18k lines, 14 min) inside the job limit', () => {
    expect(LANE_OUTPUT_LIMIT_LINES).toBeGreaterThanOrEqual(10 * 18_000);
    const jobMinutes = [...workflow.matchAll(/^  (unit|dom):[\s\S]*?timeout-minutes: (\d+)/gm)].map((m) => Number(m[2]));
    expect(jobMinutes).toHaveLength(2);
    for (const minutes of jobMinutes) expect(LANE_TIME_LIMIT_MS).toBeLessThan(minutes * 60_000);
    expect(LANE_TIME_LIMIT_MS).toBeGreaterThan(14 * 60_000);
  });
});
