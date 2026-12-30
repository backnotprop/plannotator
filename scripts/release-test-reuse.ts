/**
 * Reuse of main's passed heavy run for a version-only release tag
 * (.github/workflows/release.yml, the `test` job).
 *
 *   bun run scripts/release-test-reuse.ts
 *
 * A release tag points at the version bump commit, on which the heavy run
 * (heavy.yml) must already have passed (release.yml's heavy-gate). A heavy
 * run runs every unit and DOM test in full lanes. The Test runs of pushes to
 * main are light (only what a change affects), so they are never reused.
 * The release's own `bun test` is one unsharded process of about 40 min, and
 * it tested the same code again. So the `test` job asks this script first:
 *
 *  - X is the nearest commit in the checked-out commit's ancestry that has a
 *    passed heavy run (`heavy.yml`, scheduled or manual, on main, its
 *    `Heavy CI (all green)` job passed: a scheduled run that skipped does not
 *    count).
 *  - When `git diff X HEAD` changes only the release bump files (BUMP_FILES:
 *    the version files that scripts/check-release-version.mjs checks, and
 *    the Feedback form's search index), changes nothing but the version in the
 *    version files, and leaves the search index valid JSON, the job reuses that
 *    run and skips `bun test`. It still runs the type check, and the search
 *    index's own test when the index changed. Root RELEASE_NOTES*.md files are
 *    allowed too (they are untracked by design, but a stray one changes no
 *    test).
 *  - Otherwise, on a tag, a full heavy run dispatched by hand on the tag
 *    itself (`gh workflow run heavy.yml --ref vX.Y.Z`, when main has moved past
 *    the tagged commit) that passed on exactly the tagged commit is reused: the
 *    rule is ci-heavy.ts's gate (`gateRun`), so a partial, failed or other
 *    branch's run never counts. release.yml asks only after heavy-gate ended.
 *  - Anything else runs the full `bun test` as before: another changed file, a
 *    version file whose other fields changed, no passed run in the ancestry or
 *    on the tag, a pull_request event, or any error (the GitHub API, git, a
 *    parse). The script never fails the job and prints why it decided what it
 *    did.
 *
 * scripts/release-test-reuse.test.ts checks the decision and its fallbacks.
 */
import { appendFileSync } from 'node:fs';
import { gateReads, gateRun, greenHeavy, pagedJobs, type Job, type Run as HeavyRun } from './ci-heavy';

/** The JSON files whose top-level `version` a release bumps (scripts/check-release-version.mjs JSON_VERSION_PATHS). */
export const JSON_VERSION_FILES = [
  'package.json',
  'apps/opencode-plugin/package.json',
  'apps/dsh-plugin/package.json',
  'apps/cline-plugin/package.json',
  'apps/openclaw-plugin/package.json',
  'apps/pi-extension/package.json',
  'apps/hook/.claude-plugin/plugin.json',
  'apps/hook-run/.claude-plugin/plugin.json',
  'apps/skills/.codex-plugin/plugin.json',
  'apps/copilot/plugin.json',
  'apps/zcode/.zcode-plugin/plugin.json',
  'packages/server/package.json',
];
/** The marketplace whose `plannotator-copilot` entry's `version` a release bumps. */
export const MARKETPLACE_FILE = '.github/plugin/marketplace.json';
export const MARKETPLACE_PLUGIN = 'plannotator-copilot';
/** The YAML file whose top-level `version:` line a release bumps. */
export const OPENPACKAGE_FILE = 'openpackage.yml';
/** The Feedback form's search index, which `bun scripts/feedback-search-index.ts` rewrites at release time. */
export const FEEDBACK_INDEX_FILE = 'packages/inbox/feedbackSearch.data.json';
/** The test that reads the shipped search index; it runs on a reused tag when the index changed. */
export const FEEDBACK_INDEX_TEST = 'packages/inbox/feedbackSearch.test.ts';
/** Every file a bump commit may change. */
export const BUMP_FILES = [...JSON_VERSION_FILES, MARKETPLACE_FILE, OPENPACKAGE_FILE, FEEDBACK_INDEX_FILE];
/** Release notes at the repo root (untracked by design). */
const RELEASE_NOTES = /^RELEASE_NOTES[^/]*\.md$/;
/** How many passed heavy runs on main the lookup reads (one API call, then one per candidate it checks). */
export const LOOKBACK_RUNS = 100;

export interface Decision {
  reuse: boolean;
  /** Why, in one line. */
  why: string;
  /** The reused run, when reuse is true. */
  run?: { id: number; url: string; sha: string };
  /** The search index changed, so its test runs. */
  indexChanged: boolean;
}

/** What the decision needs from git and GitHub; injected so the tests run on a scratch repo. */
export interface Deps {
  /** `git <args>` in the checkout; throws on a non-zero exit. */
  git(args: string[]): string;
  /** Exit code of `git <args>` (for `merge-base --is-ancestor`). */
  gitCode(args: string[]): number;
  /** A GitHub REST GET; throws on failure. */
  api(path: string): unknown;
}

type Run = {
  id: number;
  html_url?: string;
  head_sha?: string;
  head_branch?: string;
  event?: string;
  status?: string;
  conclusion?: string | null;
  path?: string;
  head_repository?: { full_name?: string } | null;
};

const full = (why: string): Decision => ({ reuse: false, why, indexChanged: false });

/** The passed heavy runs on main, newest first, checked again here whatever the API's filters did. */
export function passedMainRuns(api: Deps['api'], repo: string): Run[] {
  const body = api(`repos/${repo}/actions/workflows/heavy.yml/runs?branch=main&status=success&per_page=${LOOKBACK_RUNS}`) as { workflow_runs?: Run[] };
  if (!body || !Array.isArray(body.workflow_runs)) throw new Error('the runs list has no workflow_runs');
  return body.workflow_runs.filter(
    (r) =>
      typeof r.id === 'number' &&
      typeof r.head_sha === 'string' &&
      /^[0-9a-f]{40}$/.test(r.head_sha) &&
      (r.event === 'schedule' || r.event === 'workflow_dispatch') &&
      r.head_branch === 'main' &&
      r.status === 'completed' &&
      r.conclusion === 'success' &&
      (r.path ?? '').split('@')[0] === '.github/workflows/heavy.yml' &&
      r.head_repository?.full_name === repo,
  );
}

/** A run's jobs in their latest attempt, read page by page. */
const jobsOf = (api: Deps['api'], repo: string) => (id: number): Job[] =>
  pagedJobs((n) => {
    const body = api(`repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100&page=${n}`) as { jobs?: unknown; total_count?: number } | null;
    return { jobs: Array.isArray(body?.jobs) ? (body.jobs as Job[]) : [], total_count: body?.total_count };
  });

/** The full heavy run dispatched on the release tag `tag` that passed on `head`, by ci-heavy.ts's gate rule, or null. */
export function tagRun(api: Deps['api'], repo: string, head: string, tag: string): Run | null {
  const runs = gateReads(jobsOf(api, repo), (query) => {
    const body = api(`repos/${repo}/actions/workflows/heavy.yml/runs?${query}`) as { workflow_runs?: HeavyRun[] } | null;
    if (!body || !Array.isArray(body.workflow_runs)) throw new Error('the runs list has no workflow_runs');
    return { workflow_runs: body.workflow_runs };
  }).newestRunsOn(head);
  const onTag = runs.filter((r) => r.head_branch === tag && r.head_repository?.full_name === repo);
  return gateRun(onTag, head, jobsOf(api, repo), tag) as Run | null;
}

/**
 * Of `runs`, the one on the nearest ancestor of `head` (fewest commits
 * between) that `counts`, or null. `counts` (a jobs API call each) is asked
 * only of the nearest candidates, nearest first, until one counts.
 */
export function nearestAncestorRun(runs: Run[], head: string, deps: Pick<Deps, 'git' | 'gitCode'>, counts: (run: Run) => boolean = () => true): Run | null {
  const distanceOf = new Map<string, number | null>();
  const candidates: { run: Run; distance: number; at: number }[] = [];
  runs.forEach((run, at) => {
    const sha = run.head_sha!;
    if (!distanceOf.has(sha)) {
      // 0: an ancestor (or head itself). 1: not one. Anything else (a commit this clone lacks): not one either.
      if (deps.gitCode(['merge-base', '--is-ancestor', sha, head]) !== 0) distanceOf.set(sha, null);
      else {
        const distance = Number(deps.git(['rev-list', '--count', `${sha}..${head}`]).trim());
        if (!Number.isInteger(distance)) throw new Error(`rev-list --count ${sha}..${head} gave no number`);
        distanceOf.set(sha, distance);
      }
    }
    const distance = distanceOf.get(sha);
    if (distance !== null && distance !== undefined) candidates.push({ run, distance, at });
  });
  candidates.sort((a, b) => a.distance - b.distance || a.at - b.at);
  return candidates.find((c) => counts(c.run))?.run ?? null;
}

function parseObject(text: string, file: string): Record<string, unknown> {
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`${file} is not a JSON object`);
  return parsed as Record<string, unknown>;
}

/** The file without its release version, to compare the two sides; throws when the version is not where a bump puts it. */
function withoutVersion(file: string, text: string): string {
  if (file === OPENPACKAGE_FILE) {
    const lines = text.split('\n');
    const at = lines.flatMap((line, i) => (/^version:\s*[^\s#]+\s*(?:#.*)?$/.test(line) ? [i] : []));
    if (at.length !== 1) throw new Error(`${file} has ${at.length} top-level version lines`);
    lines[at[0]!] = 'version: <release>';
    return lines.join('\n');
  }
  const json = parseObject(text, file);
  if (file === MARKETPLACE_FILE) {
    const plugins = Array.isArray(json.plugins) ? (json.plugins as Record<string, unknown>[]) : [];
    const entries = plugins.filter((p) => p && typeof p === 'object' && p.name === MARKETPLACE_PLUGIN);
    if (entries.length !== 1 || typeof entries[0]!.version !== 'string') throw new Error(`${file} has no single ${MARKETPLACE_PLUGIN} version`);
    entries[0]!.version = '<release>';
    return JSON.stringify(json);
  }
  if (typeof json.version !== 'string') throw new Error(`${file} has no string version`);
  json.version = '<release>';
  return JSON.stringify(json);
}

/**
 * Why the change from `base` to `head` is not a release bump, or '' when it is
 * one. Also says whether the search index changed.
 */
export function bumpOnly(base: string, head: string, git: Deps['git']): { problem: string; indexChanged: boolean } {
  const changed = git(['diff', '--name-only', '--no-renames', '-z', base, head]).split('\0').filter(Boolean);
  let indexChanged = false;
  for (const file of changed) {
    if (RELEASE_NOTES.test(file)) continue;
    if (!BUMP_FILES.includes(file)) return { problem: `${file} changed, and it is not a release bump file`, indexChanged };
    // `git show` throws for a file that one side lacks (added or deleted): not a bump.
    const after = git(['show', `${head}:${file}`]);
    if (file === FEEDBACK_INDEX_FILE) {
      const index = parseObject(after, file);
      if (!Array.isArray(index.features) || !Array.isArray(index.links)) return { problem: `${file} has no features and links lists`, indexChanged };
      git(['show', `${base}:${file}`]); // a rewrite, not a new file
      indexChanged = true;
      continue;
    }
    const before = git(['show', `${base}:${file}`]);
    if (withoutVersion(file, before) !== withoutVersion(file, after)) return { problem: `${file} changed more than its version`, indexChanged };
  }
  return { problem: '', indexChanged };
}

const runUrl = (run: Run, repo: string) => run.html_url ?? `https://github.com/${repo}/actions/runs/${run.id}`;

/** The decision from main's passed heavy runs in this commit's history. */
function mainDecision(repo: string, head: string, deps: Deps): Decision {
  const run = nearestAncestorRun(passedMainRuns(deps.api, repo), head, deps, (r) => greenHeavy(r as HeavyRun, jobsOf(deps.api, repo)));
  if (!run) return full(`no passed heavy run on main among the last ${LOOKBACK_RUNS} is in this commit's history`);
  const sha = run.head_sha!;
  const { problem, indexChanged } = bumpOnly(sha, head, deps.git);
  const url = runUrl(run, repo);
  if (problem) return full(`${problem} since ${sha.slice(0, 12)} (heavy run ${url})`);
  return { reuse: true, why: `only release bump files changed since ${sha} (the heavy run passed in run ${url})`, run: { id: run.id, url, sha }, indexChanged };
}

/** The decision for this run. Never throws: any failure runs the full tests. */
export function decide(env: Record<string, string | undefined>, deps: Deps): Decision {
  try {
    const event = env.GITHUB_EVENT_NAME;
    if (event !== 'push' && event !== 'workflow_dispatch') return full(`a ${event ?? 'unknown'} run does not reuse`);
    const repo = env.GITHUB_REPOSITORY;
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return full('no GITHUB_REPOSITORY');
    const head = deps.git(['rev-parse', 'HEAD^{commit}']).trim();
    const fromMain = mainDecision(repo, head, deps);
    const tag = env.GITHUB_REF?.startsWith('refs/tags/') ? env.GITHUB_REF.slice('refs/tags/'.length) : '';
    if (fromMain.reuse || !tag) return fromMain;
    const run = tagRun(deps.api, repo, head, tag);
    if (!run) return full(`${fromMain.why}, and no full heavy run dispatched on ${tag} passed on ${head.slice(0, 12)}`);
    const url = runUrl(run, repo);
    return { reuse: true, why: `the full heavy run dispatched on ${tag} passed on this very commit ${head} (run ${url})`, run: { id: run.id, url, sha: head }, indexChanged: false };
  } catch (err) {
    return full(`the lookup failed: ${String(err).split('\n')[0]}`);
  }
}

/** The step outputs: `reuse` and `index-changed`, each true or false. */
export function outputs(d: Decision): string {
  return `reuse=${d.reuse}\nindex-changed=${d.indexChanged}\n`;
}

function liveDeps(cwd: string): Deps {
  const spawn = (cmd: string[]) => Bun.spawnSync(cmd, { cwd, stdin: 'ignore' });
  return {
    git(args) {
      const r = spawn(['git', ...args]);
      if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.toString().trim()}`);
      return r.stdout.toString();
    },
    gitCode: (args) => spawn(['git', ...args]).exitCode ?? -1,
    api(path) {
      const r = spawn(['gh', 'api', path]);
      if (r.exitCode !== 0) throw new Error(`gh api ${path}: ${r.stderr.toString().trim()}`);
      return JSON.parse(r.stdout.toString());
    },
  };
}

if (import.meta.main) {
  const decision = decide(process.env, liveDeps(process.cwd()));
  const line = decision.reuse
    ? `Release tests: reusing a heavy run: ${decision.why}. Skipping the full bun test.`
    : `Release tests: running the full bun test: ${decision.why}.`;
  console.log(line);
  if (decision.reuse) console.log(`::notice title=Release tests reused::${decision.why}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs(decision));
}
