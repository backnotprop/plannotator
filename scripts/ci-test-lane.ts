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
 *  - `unit-1`..`unit-N`: every other test file `bun test` would find (bunfig.toml's
 *    `pathIgnorePatterns` and the heavy files left out), each lane given as a list.
 *  - `dom-1`..`dom-N`: tests/dom-test-list.txt with happy-dom and `--isolate`.
 *
 * A file's lane (`assignLanes`): the files timed in tests/lane-times.json are
 * spread longest first, each into the lane with the least time so far; any
 * other file goes by a hash of its path. Adding, renaming or deleting a file
 * moves no other file, and the lanes stay even in time. (Bun's `--shard`
 * split the sorted list into blocks: one new file moved the files after it,
 * and a block of slow linked-Inbox files ran a lane past its time limit.)
 * Refresh the times from a full run's lane logs:
 *   bun run scripts/ci-test-lane.ts times <unit and dom job logs>...
 *
 * On a PR the plan job (scripts/ci-affected.ts) picks the lanes and the files:
 * with CI_AFFECTED_TESTS (a JSON list of test files) and CI_AFFECTED_SHARDS set,
 * a lane runs only its part of that list (`--shard=k/<shards>` over it, or the
 * heavy files on it). Unset, empty or unreadable, the lane runs in full.
 *
 * scripts/ci-test-lanes.test.ts holds the workflow's matrix to exactly these
 * lanes, so a lane cannot be dropped without the guard failing.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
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
/** About 78 min of unit tests and 62 min of DOM tests on 2026-12-18; a lane's time varies by a third between machines, so about 11 min a unit lane and 9 a DOM lane. */
export const UNIT_SHARDS = 7;
export const DOM_SHARDS = 7;
export const DOM_LIST = 'tests/dom-test-list.txt';
/** Seconds per file, by kind of lane, from full runs; files under a second are left out (they go by hash). */
export const LANE_TIMES = 'tests/lane-times.json';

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

/** The file names `bun test` finds (bunfig.toml's TEST_FILE patterns); node_modules and dot folders are never searched. */
const TEST_FILE = /(?:\.test|_test|\.spec|_spec)\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

/** Every file of the plain sweep, as `bun test` with no paths would find it, less bunfig's ignore patterns and the heavy files. */
export function unitFiles(root = repoRoot): string[] {
  const skip = [...bunfigIgnorePatterns(), ...heavyFiles()].map((pattern) => new Bun.Glob(pattern));
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(rel);
      else if (TEST_FILE.test(entry.name) && !skip.some((glob) => glob.match(rel))) found.push(rel);
    }
  };
  walk('');
  return found.sort();
}

export type LaneTimes = Record<'unit' | 'dom', Record<string, number>>;

export function laneTimes(): LaneTimes {
  const file = join(repoRoot, LANE_TIMES);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as LaneTimes) : { unit: {}, dom: {} };
}

/** FNV-1a of the path: the lane of a file with no time, the same on every run and machine. */
function hashLane(file: string, n: number): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < file.length; i++) h = Math.imul(h ^ file.charCodeAt(i), 0x01000193) >>> 0;
  return h % n;
}

/**
 * `files` dealt into `n` lanes (index 0 is lane 1). The timed files are placed from `times` alone, longest first into
 * the lane with the least time so far (entries for files that are gone still count, so a deletion moves nothing); the
 * rest go by `hashLane`. So a file's lane never depends on which other files exist.
 */
export function assignLanes(files: readonly string[], times: Record<string, number>, n: number): string[][] {
  const timed = new Map<string, number>();
  const load = new Array<number>(n).fill(0);
  for (const [file, seconds] of Object.entries(times).sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))) {
    const k = load.indexOf(Math.min(...load));
    timed.set(file, k);
    load[k] += seconds;
  }
  const lanes = Array.from({ length: n }, () => [] as string[]);
  for (const file of files) lanes[timed.get(file) ?? hashLane(file, n)]!.push(file);
  return lanes;
}

/**
 * Seconds per test file from lane job logs (GitHub's, timestamped): each file's ::group:: to its ::endgroup::, the
 * lane's kind from its `lane unit-3: bun test` line, the mean over the logs, files under a second left out.
 */
/** GitHub's log stamps carry 7 digits of a second, more than Date.parse is sure to read. */
const stampMs = (stamp: string) => Date.parse(`${stamp.slice(0, 19)}Z`) + Number(`0.${stamp.slice(20, -1) || '0'}`) * 1000;

export function timesFromLogs(logs: readonly string[]): LaneTimes {
  const seen: Record<'unit' | 'dom', Map<string, number[]>> = { unit: new Map(), dom: new Map() };
  const stamp = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z) /;
  for (const log of logs) {
    let kind: 'unit' | 'dom' | null = null;
    let open: { file: string; at: number } | null = null;
    for (const raw of log.split('\n')) {
      const at = stamp.exec(raw);
      if (!at) continue;
      const line = raw.slice(at[0].length).replace(/\x1b\[[0-9;]*m/g, '');
      const lane = /^lane (unit|dom)-\d+: bun test/.exec(line);
      if (lane) kind = lane[1] as 'unit' | 'dom';
      const heading = FILE_HEADING.exec(line);
      if (heading) open = { file: heading[1]!, at: stampMs(at[1]!) };
      else if (open && kind && /^(?:::endgroup::|##\[endgroup\])/.test(line)) {
        const list = seen[kind].get(open.file) ?? [];
        list.push((stampMs(at[1]!) - open.at) / 1000);
        seen[kind].set(open.file, list);
        open = null;
      }
    }
  }
  const mean = (map: Map<string, number[]>) => Object.fromEntries([...map].map(([file, list]) => [file, list.reduce((a, b) => a + b, 0) / list.length] as const).filter(([, s]) => s >= 1).map(([file, s]) => [file, Math.round(s)] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { unit: mean(seen.unit), dom: mean(seen.dom) };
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
    const files = assignLanes(unitFiles(), laneTimes().unit, UNIT_SHARDS)[Number(unit[1]) - 1]!;
    return files.length ? [{ args: ['test', ...files.map((f) => `./${f}`)], env: {} }] : [];
  }

  const dom = /^dom-(\d+)$/.exec(lane);
  if (dom && Number(dom[1]) >= 1 && Number(dom[1]) <= DOM_SHARDS) {
    const files = assignLanes(domList(), laneTimes().dom, DOM_SHARDS)[Number(dom[1]) - 1]!;
    return files.length ? [{ args: ['test', '--isolate', ...files.map((f) => `./${f}`)], env: { DOM_TESTS: '1' } }] : [];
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

if (import.meta.main && process.argv[2] === 'times') {
  const times = timesFromLogs(process.argv.slice(3).map((file) => readFileSync(file, 'utf8')));
  writeFileSync(join(repoRoot, LANE_TIMES), `${JSON.stringify(times, null, 1)}\n`);
  console.log(`${LANE_TIMES}: ${Object.keys(times.unit).length} unit and ${Object.keys(times.dom).length} DOM files timed`);
  process.exit(0);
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
