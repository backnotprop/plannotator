/**
 * One lane of the Test workflow (.github/workflows/test.yml).
 *
 *   bun run scripts/ci-test-lane.ts <lane>
 *
 * The suite used to run as two serial processes in one job (`bun test`, about
 * 22 min, then the DOM list under --isolate, about 20 min), which ran into the
 * job's 45 min timeout. The same files now run in parallel jobs, one lane each:
 *
 *  - `heavy-*`: the files that drive real agent processes against a real Inbox
 *    take 1.5 to 4 min each, so each one runs on its own (one process per file).
 *  - `unit-1`..`unit-N`: everything else in the plain `bun test` sweep, split by
 *    Bun's own `--shard=k/N`. Bun shards the file list it discovers, so a new
 *    test file always lands in some shard. The heavy files are left out with
 *    `--path-ignore-patterns`, and because a CLI `--path-ignore-patterns`
 *    REPLACES bunfig.toml's `pathIgnorePatterns` (it does not add to them), the
 *    bunfig patterns are read from bunfig.toml and passed again.
 *  - `dom-1`..`dom-N`: tests/dom-test-list.txt with happy-dom and `--isolate`,
 *    split by `--shard=k/N`.
 *
 * On a PR the plan job (scripts/ci-affected.ts) picks the lanes and the files:
 * with CI_AFFECTED_TESTS (a JSON list of test files) and CI_AFFECTED_SHARDS set,
 * a lane runs only its part of that list (`--shard=k/<shards>` over it, or the
 * heavy files on it). Unset, empty or unreadable, the lane runs in full.
 *
 * scripts/ci-test-lanes.test.ts holds the workflow's matrix to exactly these
 * lanes, so a lane cannot be dropped without the guard failing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const repoRoot = resolve(import.meta.dir, '..');

/**
 * Files that run on their own, one lane per entry, one process per file.
 * scripts/install.test.ts runs the real installers (PowerShell included) and
 * takes about 4.5 min alone: dealt into a unit shard it pushed the slowest
 * shard past the lane's time limit whenever a new test file moved it there.
 * packages/server/inbox-coordinator-linked.test.ts (about 4.3 min) did the same on 2026-12-17.
 */
export const HEAVY_LANES: Readonly<Record<string, readonly string[]>> = {
  'heavy-mod': ['apps/hook/hooks/mod/inbox.test.ts', 'packages/server/inbox-take-back-released.test.ts', 'packages/server/inbox-live-review-released.test.ts', 'packages/server/inbox-coordinator-linked.test.ts'],
  'heavy-agents': ['apps/opencode-plugin/inbox-v2-wake.test.ts', 'apps/pi-extension/inbox.test.ts', 'scripts/install.test.ts', 'packages/server/inbox-launch-boat-scale.test.ts'],
};
/**
 * Bun's --shard deals files out one by one, not by time, so the lanes differ
 * by about a quarter. At 3 the sweep (about 45 min of tests on 2026-11-30)
 * gave lanes of 12-20 min and one hit the job's 20 min limit; at 5 the
 * lanes took 10-18 min on 2026-12-17 and two of them hit the lane's 18 min stop.
 */
export const UNIT_SHARDS = 6;
/**
 * At 4 a full DOM run (about 49 min of tests on 2026-12-10) put the two slowest
 * Inbox files (about 2.3 min each) in one lane whenever two new files moved
 * them there, and that lane hit the 18 min stop; 5 keeps the slowest near 11 min.
 */
export const DOM_SHARDS = 5;
export const DOM_LIST = 'tests/dom-test-list.txt';

/**
 * A lane stops itself, naming the test file it was in, when its output or its
 * time runs away, so the job fails like any failing test instead of being
 * cancelled with no summary. On 2026-11-30 one failing `toBe` on a DOM node
 * printed 2.9 million lines and ran a DOM lane past the job's 20 min limit.
 * A full lane prints about 6-18k lines and its test step takes up to 14 min;
 * the jobs' limit is 20 min, setup included.
 */
export const LANE_OUTPUT_LIMIT_LINES = 200_000;
export const LANE_TIME_LIMIT_MS = 18 * 60_000;
/** After the run exits, how long its output may still arrive (a process a test left behind can hold the pipes open). */
export const PIPE_GRACE_MS = 5_000;

/** The line Bun prints before a file's results: `path/to/x.test.ts:`, or `::group::path/to/x.test.ts:` on GitHub Actions. */
const FILE_HEADING = /^(?:::group::|##\[group\])?(?:\.\/)?([\w@+.\-/]+\.(?:test|spec)\.[cm]?[jt]sx?):\s*$/;

export interface WatchedRun {
  exitCode: number;
  /** Why the run was stopped, naming the test file it was in; unset when it ended by itself. */
  stopped?: string;
}

export interface WatchOptions {
  cwd: string;
  env: Record<string, string | undefined>;
  maxLines: number;
  /** Epoch ms. */
  deadline: number;
  /** Names the run in the error line: `lane dom-2`. */
  label: string;
  graceMs?: number;
  /** Where the run's output and the error line go; the lane's own stdout and stderr by default. */
  write?: (stream: 'stdout' | 'stderr', chunk: Uint8Array | string) => void;
}

const writeThrough: NonNullable<WatchOptions['write']> = (stream, chunk) => {
  (stream === 'stdout' ? process.stdout : process.stderr).write(chunk);
};

/**
 * Runs `cmd`, passing its output through as it comes, and stops it when it has
 * printed more than `maxLines` lines in all, or at `deadline`. The error line
 * is printed the moment it stops. It returns once the run has exited and its
 * output has drained, or `graceMs` after the exit when something the run left
 * behind still holds the pipes open.
 */
export async function runWatched(cmd: string[], options: WatchOptions): Promise<WatchedRun> {
  const { cwd, env, maxLines, deadline, label, graceMs = PIPE_GRACE_MS, write = writeThrough } = options;
  const child = Bun.spawn(cmd, { cwd, env, stdin: 'inherit', stdout: 'pipe', stderr: 'pipe' });
  let lines = 0;
  let file: string | undefined;
  let stopped: string | undefined;
  const stop = (why: string) => {
    if (stopped) return;
    stopped = `${why} while running ${file ?? 'its first test file'}`;
    write('stderr', `\n::error::${label}: stopped because ${stopped}\n`);
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
  };
  const timer = setTimeout(() => stop("it reached the lane's time limit"), Math.max(0, deadline - Date.now()));
  const readers = [child.stdout.getReader(), child.stderr.getReader()] as const;
  const pump = async (reader: ReadableStreamDefaultReader<Uint8Array>, stream: 'stdout' | 'stderr') => {
    const decoder = new TextDecoder();
    let partial = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (stopped) continue;
      const text = partial + decoder.decode(value, { stream: true });
      const parts = text.split('\n');
      partial = (parts.pop() ?? '').slice(-500);
      lines += parts.length;
      for (const line of parts) {
        const heading = FILE_HEADING.exec(line.replace(/\x1b\[[0-9;]*m/g, ''));
        if (heading) file = heading[1];
      }
      if (lines > maxLines) stop(`it printed more than ${maxLines} lines (a failing expect printing a whole object?)`);
      else write(stream, value);
    }
  };
  const drained = Promise.all([pump(readers[0], 'stdout'), pump(readers[1], 'stderr')]).catch(() => {});
  await child.exited;
  clearTimeout(timer);
  let grace: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([drained, new Promise<void>((resolve) => (grace = setTimeout(resolve, graceMs)))]);
  clearTimeout(grace);
  await Promise.all(readers.map((reader) => reader.cancel().catch(() => {})));
  return { exitCode: stopped ? 1 : (child.exitCode ?? 1), stopped };
}

export function heavyFiles(): string[] {
  return Object.values(HEAVY_LANES).flat();
}

export function laneNames(): string[] {
  return [
    ...Object.keys(HEAVY_LANES),
    ...Array.from({ length: UNIT_SHARDS }, (_, i) => `unit-${i + 1}`),
    ...Array.from({ length: DOM_SHARDS }, (_, i) => `dom-${i + 1}`),
  ];
}

/** bunfig.toml's [test] pathIgnorePatterns, the ones the plain sweep honours. */
export function bunfigIgnorePatterns(): string[] {
  const config = Bun.TOML.parse(readFileSync(join(repoRoot, 'bunfig.toml'), 'utf8')) as {
    test?: { pathIgnorePatterns?: unknown };
  };
  const patterns = config.test?.pathIgnorePatterns;
  if (!Array.isArray(patterns) || patterns.some((p) => typeof p !== 'string')) {
    throw new Error('bunfig.toml: [test] pathIgnorePatterns is not a list of strings');
  }
  return patterns as string[];
}

/** The paths in tests/dom-test-list.txt, in order. */
export function domList(): string[] {
  return readFileSync(join(repoRoot, DOM_LIST), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

export interface LaneRun {
  args: string[];
  env: Record<string, string>;
}

/** The plan job's pick for this lane's kind, or null for a full lane (unset, empty or unreadable: fail safe). */
export function affectedFromEnv(env: Record<string, string | undefined> = process.env): { files: string[]; shards: number } | null {
  const raw = (env.CI_AFFECTED_TESTS ?? '').trim();
  const shards = Number(env.CI_AFFECTED_SHARDS);
  if (!raw) return null;
  try {
    const files = JSON.parse(raw);
    if (!Array.isArray(files) || files.some((f) => typeof f !== 'string')) return null;
    return { files, shards: Number.isInteger(shards) && shards >= 0 ? shards : 0 };
  } catch {
    return null;
  }
}

/** The `bun test` runs that make up one lane, run one after another. With `affected`, only the lane's part of those files. */
export function laneRuns(lane: string, affected: { files: string[]; shards: number } | null = null): LaneRun[] {
  if (affected) return affectedRuns(lane, affected);
  const heavy = HEAVY_LANES[lane];
  if (heavy) return heavy.map((file) => ({ args: ['test', `./${file}`], env: {} }));

  const unit = /^unit-(\d+)$/.exec(lane);
  if (unit && Number(unit[1]) >= 1 && Number(unit[1]) <= UNIT_SHARDS) {
    const ignore = [...bunfigIgnorePatterns(), ...heavyFiles()];
    return [{
      args: ['test', `--shard=${unit[1]}/${UNIT_SHARDS}`, ...ignore.map((p) => `--path-ignore-patterns=${p}`)],
      env: {},
    }];
  }

  const dom = /^dom-(\d+)$/.exec(lane);
  if (dom && Number(dom[1]) >= 1 && Number(dom[1]) <= DOM_SHARDS) {
    return [{
      args: ['test', '--isolate', `--shard=${dom[1]}/${DOM_SHARDS}`, ...domList()],
      env: { DOM_TESTS: '1' },
    }];
  }

  throw new Error(`unknown lane "${lane}"; lanes: ${laneNames().join(', ')}`);
}

function affectedRuns(lane: string, { files, shards }: { files: string[]; shards: number }): LaneRun[] {
  const heavy = HEAVY_LANES[lane];
  if (heavy) return heavy.filter((file) => files.includes(file)).map((file) => ({ args: ['test', `./${file}`], env: {} }));
  const m = /^(unit|dom)-(\d+)$/.exec(lane);
  const k = m ? Number(m[2]) : 0;
  // A light run may plan more lanes than the full sweep has (lightPlan: up to LIGHT_DIRECT_LANES unit lanes for the tests that import a changed file, and DOM lanes for the Inbox window tests).
  if (!m || k < 1 || k > Math.max(m[1] === 'unit' ? UNIT_SHARDS : DOM_SHARDS, shards)) throw new Error(`unknown lane "${lane}"; lanes: ${laneNames().join(', ')}`);
  const own = m[1] === 'unit' ? files.filter((f) => !heavyFiles().includes(f)) : files;
  if (k > shards || own.length === 0) return [];
  const paths = own.map((f) => `./${f}`);
  return m[1] === 'unit'
    ? [{ args: ['test', `--shard=${k}/${shards}`, ...paths], env: {} }]
    : [{ args: ['test', '--isolate', `--shard=${k}/${shards}`, ...paths], env: { DOM_TESTS: '1' } }];
}

if (import.meta.main) {
  const lane = process.argv[2];
  if (!lane) {
    console.error(`usage: bun run scripts/ci-test-lane.ts <lane>\nlanes: ${laneNames().join(', ')}`);
    process.exit(2);
  }
  const affected = affectedFromEnv();
  const runs = laneRuns(lane, affected);
  if (affected) console.log(`lane ${lane}: the PR's affected tests only (${affected.files.length} files for this kind of lane, ${affected.shards} shard(s)); ${runs.length ? '' : 'none for this lane'}`);
  for (const file of affected?.files ?? []) {
    if (!existsSync(join(repoRoot, file))) {
      console.error(`${file}: picked for lane ${lane} but not found`);
      process.exit(1);
    }
  }
  // A missing file would make `bun test` treat the path as a filter that
  // matches nothing; refuse it here so a renamed file fails loudly.
  for (const file of lane.startsWith('dom-') ? domList() : HEAVY_LANES[lane] ?? []) {
    if (!existsSync(join(repoRoot, file))) {
      console.error(`${file}: listed for lane ${lane} but not found`);
      process.exit(1);
    }
  }
  let failed = false;
  const deadline = Date.now() + LANE_TIME_LIMIT_MS;
  for (const run of runs) {
    console.log(`lane ${lane}: bun ${run.args.slice(0, 3).join(' ')}${run.args.length > 3 ? ` (+${run.args.length - 3} args)` : ''}`);
    const result = await runWatched([process.execPath, ...run.args], {
      cwd: repoRoot,
      env: { ...process.env, ...run.env },
      maxLines: LANE_OUTPUT_LIMIT_LINES,
      deadline,
      label: `lane ${lane}`,
    });
    if (result.exitCode !== 0) failed = true;
    if (result.stopped) break;
  }
  process.exit(failed ? 1 : 0);
}
