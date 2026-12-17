/**
 * The site lane (.github/workflows/deploy.yml, job `site-lane`): a push to main
 * whose commits change only the marketing site publishes it after the site's
 * own checks, without waiting for the Test workflow.
 *
 *   bun run scripts/site-lane.ts range   # before the install: is the push site-only?
 *   bun run scripts/site-lane.ts tests   # after the install: the site's tests, or why not
 *
 * "Site-only" is decided over every commit since the last main commit whose
 * Test run passed (pushRange in scripts/ci-affected.ts, the base deploy.yml's
 * detect-changes and a push's Test plan use), never only the pushed commit: a
 * newer push replaces a waiting Test run and a failed run's commits are tested
 * by the next, so the range holds every commit Test has not passed yet. The
 * question is whether the tree the lane publishes differs from the last tested
 * one only in the site. A path in that range keeps the push off the lane when it is
 *  - a site file the product fetches at runtime (PUSH_RUNTIME_SITE: those wait
 *    for Test), or a site file that is not light;
 *  - outside apps/marketing, what installs or publishes the site (the lockfile,
 *    any manifest, a bunfig, patches, deploy.yml, scripts/site-deploy.ts, and the
 *    lane's own code: this file, scripts/ci-affected.ts, scripts/ci-test-lane.ts,
 *    apps/pi-extension/vendor.sh), or a
 *    file the site's build reads (siteReads: the shared packages and skills it
 *    imports, and what those import). Those wait for Test.
 * Anything else outside apps/marketing (docs, and app code the site does not
 * read) cannot change the published tree: Test checks it on its own run, and
 * the lane neither plans it nor waits for it. At least one path must be a site
 * file. No base (no earlier passed run, an API error, a base the pushed commit
 * does not contain), the repo variable SITE_LANE=off or CI_AFFECTED=off: not
 * site-only either.
 *
 * The site's checks are then the plan a PR with the range's site and docs
 * paths would get (scripts/ci-affected.ts): unless that plan is `site`
 * (website-only: not everything, no heavy lane, no gated job), the push is not
 * site-only after all. Otherwise the lane runs that plan's tests (every test
 * file under apps/marketing/, security-build.test.ts among them, and the tests
 * the change reaches, and the live-endpoint guards SITE_GUARDS), with the site's
 * build; the core guards are left to Test, which still runs on the push. scripts/site-lane.test.ts guards this file.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  CORE_GUARDS, PUSH_RUNTIME_SITE, SITE_DIR, SITE_GUARDS, buildGraph, changesBetween, plan, pushLight, pushRange, repoRoot, testFiles, type Change, type Graph, type Plan, type RepoApi,
} from './ci-affected';
import { domList } from './ci-test-lane';
import { siteInput } from './site-deploy';

export const SITE = SITE_DIR;

/** The site's sources (what its build compiles; tests left out) and the relative imports they make: an import, a CSS @import, a src=. */
const SITE_SOURCE = /\.(astro|ts|tsx|mts|js|jsx|mjs|css)$/;
const REL_IMPORT = /(?:from\s+|import\s*\(?\s*|@import\s+|src=)(['"])(\.\.?\/[^'"]+)\1/g;

/**
 * Every file outside apps/marketing the site's build reads: what its sources
 * import by a relative path (the build reads nothing else outside its folder),
 * and on from there through the graph's imports and the relative imports (CSS
 * @import, `?raw` included) of every file reached. These are app files: a
 * change to one waits for Test.
 */
export function siteReads(g: Graph, repo = repoRoot): Set<string> {
  const tracked = new Set(g.files);
  const stack = g.files.filter((f) => f.startsWith(SITE) && SITE_SOURCE.test(f) && !/\.test\.|\/test\//.test(f));
  const seen = new Set(stack);
  while (stack.length) {
    const f = stack.pop()!;
    const next = [...(g.graph[f]?.imports ?? [])];
    if (SITE_SOURCE.test(f)) {
      let src = '';
      try { src = readFileSync(join(repo, f), 'utf8'); } catch { /* listed, not on disk */ }
      for (const m of src.matchAll(REL_IMPORT)) {
        const base = relative(repo, resolve(repo, dirname(f), m[2]!.replace(/\?.*$/, '')));
        const hit = ['', '.ts', '.tsx', '.js', '/index.ts', '/index.tsx'].map((e) => base + e).find((c) => tracked.has(c));
        if (hit) next.push(hit);
      }
    }
    for (const d of next) if (!seen.has(d)) { seen.add(d); stack.push(d); }
  }
  return new Set([...seen].filter((f) => tracked.has(f) && !f.startsWith(SITE)));
}

/**
 * The code the lane runs to decide, to test and to publish: this file, the
 * picker and the test lane it runs, the vendoring before the tests, the publish
 * guard. An untested change to one would decide or check its own push, so it waits for Test.
 */
const LANE_CODE = ['scripts/site-lane.ts', 'scripts/ci-affected.ts', 'scripts/ci-test-lane.ts', 'apps/pi-extension/vendor.sh', 'scripts/site-deploy.ts'];

/** Outside apps/marketing, what installs or publishes the site: SITE_INPUTS but the shared folders (siteReads narrows those), any manifest, the lane's own code. */
const installsOrPublishes = (path: string) =>
  (siteInput(path) && !/^(packages|apps\/skills)\//.test(path)) || /(^|\/)package\.json$/.test(path) || LANE_CODE.includes(path);

/**
 * Why this path keeps a range off the site lane, or null when the lane may take
 * it. `reads` is what the site's build reads outside its folder (siteReads).
 * `light` is PUSH_LIGHT's verdict on a site file; the runtime-file, install and
 * read checks do not rest on it.
 */
export function offLane(path: string, reads: ReadonlySet<string>, light: (path: string) => boolean = pushLight): string | null {
  if (PUSH_RUNTIME_SITE.some((r) => r.test(path))) return 'a site file the product fetches at runtime (PUSH_RUNTIME_SITE)';
  if (path.startsWith(SITE)) return light(path) ? null : 'a site file that is not light';
  if (installsOrPublishes(path)) return 'outside apps/marketing, what installs or publishes the site';
  if (reads.has(path)) return "outside apps/marketing, a file the site's build reads (siteReads)";
  return null;
}

/** Whether the lane takes a range: no path keeps it off, and at least one is a site file. */
export function laneRange(changes: Change[], reads: ReadonlySet<string>): { eligible: true } | { eligible: false; why: string } {
  if (!changes.length) return { eligible: false, why: 'nothing changed since the last passed Test run' };
  for (const c of changes) {
    const why = offLane(c.path, reads);
    if (why) return { eligible: false, why: `${c.path}: ${why}` };
  }
  if (!changes.some((c) => c.path.startsWith(SITE))) return { eligible: false, why: 'no site file changed' };
  return { eligible: true };
}

/** The site and docs paths of a range: what the lane plans (the rest is app code the site does not read, left to Test). */
export const lanePart = (changes: Change[]) => changes.filter((c) => pushLight(c.path));

/** Run by the lane on every push it takes, whatever the plan says: the launch switch's reader (launch.json is a site file). */
export const LANE_ALWAYS = ['packages/shared/launch-switch.test.ts'];

/**
 * The base the lane judges: the pushed commits' own change (PUSH_BEFORE, the
 * push's `before`), so what other merges changed since the last full test run
 * never holds a site-only push; without one, the last passed Test run (pushRange).
 */
export async function laneBase(env: NodeJS.ProcessEnv, api?: RepoApi, repo = repoRoot): Promise<{ base: string; head: string } | { why: string }> {
  const before = (env.PUSH_BEFORE ?? '').trim();
  if (!SHA.test(before) || /^0+$/.test(before)) return pushRange(env, api, repo);
  if ((env.CI_AFFECTED ?? '').trim().toLowerCase() === 'off') return { why: 'the repo variable CI_AFFECTED is off' };
  if (env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== 'refs/heads/main') return { why: `not a push to main (${env.GITHUB_EVENT_NAME || 'no event'})` };
  try {
    const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: repo }).stdout.toString().trim();
    if (Bun.spawnSync(['git', 'cat-file', '-e', `${before}^{commit}`], { cwd: repo }).exitCode !== 0) {
      if (Bun.spawnSync(['git', 'fetch', '--no-tags', '--depth=1', 'origin', before], { cwd: repo }).exitCode !== 0) return { why: `the push's base ${before.slice(0, 9)} could not be fetched` };
    }
    return { base: before, head };
  } catch (e) {
    return { why: `the push's base could not be read: ${(e as Error).message.split('\n')[0]}` };
  }
}

/** The test files the lane runs: the website plan's (scripts/ci-affected.ts), the core guards left to Test. */
export function laneTests(p: Plan, own?: { unit: string[]; dom: string[] }): { eligible: true; unit: string[]; dom: string[] } | { eligible: false; why: string } {
  // A push the range already judged site-only: when a PR would plan it wider, the lane runs the site's own tests instead.
  if (own && p.mode !== 'site') return { eligible: true, ...own };
  if (p.mode === 'all') return { eligible: false, why: `a PR with this change would run everything (${p.reasons[0] ?? 'no reason given'})` };
  if (p.mode !== 'site') return { eligible: false, why: `a PR with this change would not plan it as website-only (${p.notes.find((n) => n.startsWith('a website-only change')) ?? p.mode})` };
  return { eligible: true, unit: p.site.unit.filter((f) => !CORE_GUARDS.includes(f)), dom: p.site.dom };
}

// ---------------------------------------------------------------------------
// In the lane job

const SHA = /^[0-9a-f]{40}$/;

function output(lines: Record<string, string>) {
  for (const [k, v] of Object.entries(lines)) console.log(`${k}=${v}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(lines).map(([k, v]) => `${k}=${v}\n`).join(''));
}

function verdict(eligible: boolean, why: string) {
  const text = eligible ? why : `not site-only, so the site deploys after Test passes: ${why}`;
  console.log(text);
  console.log(`::notice title=Site lane: ${eligible ? 'publishing after the site checks' : 'not this push'}::${text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**Site lane:** ${text}\n\n`);
}

/** A push's verdict: the range since the last passed Test run, and whether the lane takes it. */
/** `reads`: what the site's build reads outside its folder; worked out from this checkout's graph (after the install) when not given. */
export async function decideRange(env: NodeJS.ProcessEnv = process.env, api?: RepoApi, repo = repoRoot, reads?: ReadonlySet<string>): Promise<
  { eligible: true; base: string; head: string; changes: Change[]; reads: ReadonlySet<string> } | { eligible: false; why: string; changes?: Change[]; reads?: ReadonlySet<string> }
> {
  if ((env.SITE_LANE ?? '').trim().toLowerCase() === 'off') return { eligible: false, why: 'the repo variable SITE_LANE is off' };
  const range = await laneBase(env, api, repo);
  if ('why' in range) return { eligible: false, why: range.why };
  const changes = changesBetween(range.base, range.head, repo);
  reads ??= siteReads(buildGraph(repo), repo);
  const r = laneRange(changes, reads);
  return r.eligible ? { eligible: true, ...range, changes, reads } : { eligible: false, why: r.why, changes, reads };
}

async function ciRange(env: NodeJS.ProcessEnv = process.env) {
  const r = await decideRange(env);
  if (r.changes) {
    console.log('Every path changed since the last main commit whose Test run passed:');
    for (const c of r.changes) {
      const off = offLane(c.path, r.reads ?? new Set());
      const note = off ?? (c.path.startsWith(SITE) || pushLight(c.path) ? '' : 'not read by the site: left to Test');
      console.log(`  ${c.status}\t${c.path}${note ? `   <- ${note}` : ''}`);
    }
  }
  if (!r.eligible) {
    verdict(false, r.why);
    return output({ eligible: 'false' });
  }
  verdict(true, `every commit since ${r.base.slice(0, 9)}, the last one whose Test run passed, changes the site, and nothing else the site is built from`);
  output({ eligible: 'true', base: r.base, sha: r.head });
}

export function ciTests(env: NodeJS.ProcessEnv = process.env) {
  const base = (env.BASE ?? '').trim();
  if (!SHA.test(base)) throw new Error(`BASE is not a commit id: ${JSON.stringify(base)}`);
  const head = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: repoRoot }).stdout.toString().trim();
  const g = buildGraph();
  const p = plan(g, { changes: lanePart(changesBetween(base, head)), docsOnly: false });
  const siteTests = testFiles(g).filter((f) => f.startsWith(SITE));
  const dom = new Set(domList());
  const r0 = laneTests(p, { unit: [...siteTests, ...SITE_GUARDS], dom: siteTests.filter((f) => dom.has(f)) });
  const r = r0.eligible ? { ...r0, unit: [...new Set([...r0.unit, ...LANE_ALWAYS])] } : r0;
  if (!r.eligible) {
    verdict(false, r.why);
    return output({ eligible: 'false' });
  }
  console.log(`The site's checks: ${r.unit.length} test files${r.dom.length ? ` and ${r.dom.length} DOM test files` : ''}:`);
  for (const f of [...r.unit, ...r.dom]) console.log(`  ${f}`);
  output({ eligible: 'true', unit_tests: JSON.stringify(r.unit), dom_tests: JSON.stringify(r.dom) });
}

/**
 * The command line. Never fails on a doubt: any error is the answer "not
 * site-only" (eligible=false), and the site deploys after Test. Returns the exit code.
 */
export async function cli(cmd: string | undefined, steps: { range?: () => Promise<void>; tests?: () => void } = {}): Promise<number> {
  const { range = () => ciRange(), tests = () => ciTests() } = steps;
  if (cmd === 'range') {
    try { await range(); } catch (e) {
      verdict(false, `the lane could not decide: ${(e as Error).message.split('\n')[0]}`);
      output({ eligible: 'false' });
    }
    return 0;
  }
  if (cmd === 'tests') {
    try { tests(); } catch (e) {
      verdict(false, `the lane could not plan the site's tests: ${(e as Error).message.split('\n')[0]}`);
      output({ eligible: 'false' });
    }
    return 0;
  }
  console.error('usage: bun run scripts/site-lane.ts range|tests');
  return 2;
}

if (import.meta.main) process.exit(await cli(process.argv[2]));
