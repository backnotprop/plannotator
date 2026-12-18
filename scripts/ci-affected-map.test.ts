/**
 * Guard for what a PR's CI runs (scripts/ci-affected.ts).
 *
 * What can regress, and the test that says so:
 *  - a workflow job the map does not know, or a gated job that a failed or
 *    missing gate would skip instead of run (the "every job" rows);
 *  - a rule that matches no file any more, a top-level entry or a file kind the
 *    picker does not know in today's tree (the "rules" rows);
 *  - a self-hosted runner reachable from a fork or bot PR, or a
 *    pull_request_target trigger;
 *  - the picker skipping where it must run everything: the lockfile, a
 *    manifest, a tsconfig, a helper, a workflow, deleted code, an unknown kind,
 *    an unresolved import, a run that is not a PR (the "plan" rows);
 *  - the picker missing a test a change reaches by import, path string,
 *    vendored copy or file name, or a DOM-list line (the "plan" rows and the
 *    real-graph rows);
 *  - a tree-scanning test alone starting a job, or lanes that do not cover the
 *    picked files;
 *  - a path built from parts (join, resolve, new URL, a template, a folder and
 *    a name) making no edge, a read of the checkout by a path the graph cannot
 *    tell not making a tree-scanning test, a deleted non-code file reaching no
 *    test, a preload or an importer-side unresolved import not running
 *    everything (the "paths built from parts" rows and the real-graph rows);
 *  - the smoke skipping a file the binary is built from, a manual preview's
 *    partial Semgrep scan reaching main's alerts or cancelling its scan, or
 *    deploy.yml taking a preview for a passed Test run;
 *  - a push to main planning from anything but the last passed main commit
 *    (deploy.yml's base), planning a range that changes more than the site and
 *    docs, or planning at all when that base cannot be read (the "a push to
 *    main" rows);
 *  - a website-only change running an app test suite (Checks, a unit or DOM
 *    lane, a gated job), the Website job not running the site's build, its
 *    tests and the core guards, or a change to the site and a shared package it
 *    imports (or any other app file) planning as website-only (the "a
 *    website-only change" rows).
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import {
  CORE_GUARDS, GATES, GATE_JOB, HEAVY_FAIL_SAFE, JOB_MAP, KNOWN_TOP, PASSED_MAIN_RUNS, RUN_ALL, SITE_GUARDS, SMOKE_ROOTS, buildGraph, builtPathRefs, ciChanges, decideGates, gatePaths,
  HEAVY_ONLY_GATES, LIGHT_DIRECT_LANES, LIGHT_MAX_LANES, LIGHT_OWN_LANES, UNIT_FILES_PER_LANE, DOM_FILES_PER_LANE, DIRECT_OWN, browserNote, knownKind, lastPassedSha, lightFixed, lightPlan, lightRun, lightSmoke, listsCheckout, ownTests, scannerTests, plan, preloadClosure, pushChanges, pushLight, repoRoot, semgrepPlan, testFiles, websiteOnly,
  WINDOW_FILES_PER_LANE, windowTests, type Change, type Graph, type Node, type PathRead, type RepoApi,
} from './ci-affected';
import { DOM_SHARDS, HEAVY_LANES, domList, laneNames, laneRuns } from './ci-test-lane';

type Step = { name?: string; if?: string; run?: string; env?: Record<string, string> };
type Job = { name?: string; if?: string; needs?: string | string[]; 'runs-on'?: string; outputs?: Record<string, string>; steps?: Step[] };
type Workflow = { on: Record<string, { paths?: string[] } | null>; jobs: Record<string, Job> };
const WF_DIR = join(repoRoot, '.github/workflows');
const workflow = (file: string) => Bun.YAML.parse(readFileSync(join(WF_DIR, file), 'utf8')) as Workflow;
const files = readdirSync(WF_DIR).filter((f) => f.endsWith('.yml')).sort();
const needsOf = (job: Job) => (job.needs === undefined ? [] : [job.needs].flat());
const tracked = Bun.spawnSync(['git', 'ls-files'], { cwd: repoRoot }).stdout.toString().split('\n').filter(Boolean);

/** The workflows whose jobs a draft PR does not run (test.yml's plan and security.yml's changes job read whether it is one). */
const DRAFT_GATED = ['test.yml', 'security.yml'];

describe('every job', () => {
  test('every workflow and every job has an entry in JOB_MAP, and no other', () => {
    expect(Object.keys(JOB_MAP).sort()).toEqual(files);
    for (const file of files) expect(Object.keys(JOB_MAP[file]!).sort(), file).toEqual(Object.keys(workflow(file).jobs).sort());
  });

  for (const file of files) {
    test(`${file}: each job is decided the way the map says`, () => {
      const wf = workflow(file);
      // A draft PR runs only the gate job of test.yml and security.yml: every other job there reads its `draft` output first.
      const draft = DRAFT_GATED.includes(file) ? `needs.${GATE_JOB[file]}.outputs.draft != 'true' && ` : '';
      for (const [id, kind] of Object.entries(JOB_MAP[file]!)) {
        const job = wf.jobs[id]!;
        const cond = job.if ?? '';
        if (kind.startsWith('gate:')) {
          const key = kind.slice(5);
          const gate = GATE_JOB[file]!;
          expect(needsOf(job), `${id} needs its gate`).toContain(gate);
          // !cancelled(): runs even when the gate failed; "!= 'false'": a missing answer runs it.
          const want = key === 'semgrep'
            ? `\${{ !cancelled() && ${draft}needs.${gate}.outputs.semgrep != 'skip' }}`
            : `\${{ !cancelled() && ${draft}needs.${gate}.outputs.${key} != 'false' }}`;
          expect(cond, id).toBe(want);
          if (key !== 'semgrep') expect(GATES[file]!.map((g) => g.key), id).toContain(key);
        } else if (kind === 'always') {
          expect(cond, id).not.toContain('labels');
          expect(cond, id).toBe('');
        } else if (kind === 'ready') {
          expect(needsOf(job), id).toContain(GATE_JOB[file]);
          expect(cond, id).toBe(`\${{ !cancelled() && ${draft.replace(/ && $/, '')} }}`);
        } else if (kind === 'code') {
          expect(cond, id).toBe(`\${{ !cancelled() && ${draft}needs.plan.outputs.mode != 'docs' && needs.plan.outputs.mode != 'site' }}`);
        } else if (kind === 'heavy') {
          // A heavy run only (heavy.yml's call, or a manual run that is not a preview); never a PR or a push.
          expect(cond, id).toContain("(github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' && !inputs.as_if_changed)");
        } else if (kind === 'site') {
          // A plan that said `site` (a failed plan has no mode, and runs Checks and every lane instead), or a heavy run.
          expect(cond, id).toBe(`\${{ !cancelled() && ${draft}(needs.plan.outputs.mode == 'site' || github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' && !inputs.as_if_changed) }}`);
        } else if (kind === 'lanes') {
          expect(cond, id).toBe(`\${{ !cancelled() && ${draft}needs.plan.outputs.${id}_lanes != '[]' }}`);
        } else if (kind === 'paths') {
          const paths = wf.on.pull_request?.paths ?? [];
          expect(paths, `${file} has a PR path list`).toContain(`.github/workflows/${file}`);
          expect(cond, id).not.toContain('labels');
        } else if (kind === 'no-pr') {
          // No PR trigger, or a job whose `if` names only events that are not a PR.
          if (wf.on.pull_request !== undefined) expect(cond, id).toMatch(/^\$\{\{ github\.event_name == '(schedule|workflow_dispatch)'( \|\| github\.event_name == '(schedule|workflow_dispatch)')* \}\}$/);
        } else if (kind === 'fork') {
          expect(cond, id).toBe('github.event.pull_request.head.repo.fork == true');
        } else if (kind === 'tag') {
          expect(cond, id).toContain("startsWith(github.ref, 'refs/tags/v')");
        }
      }
    });
  }

  test('each gate job runs the picker and hands on exactly its gates', () => {
    for (const [file, id] of Object.entries(GATE_JOB)) {
      const job = workflow(file).jobs[id]!;
      expect(job['runs-on'], `${file} ${id}`).toBe('ubuntu-24.04');
      expect(job.if, `${file} ${id}`).toBeUndefined();
      const runs = (job.steps ?? []).map((s) => s.run?.trim());
      const name = file.replace(/\.yml$/, '');
      expect(runs, file).toContain(file === 'test.yml' ? 'bun run scripts/ci-affected.ts plan' : `bun run scripts/ci-affected.ts gate ${name}`);
      const keys = Object.keys(job.outputs ?? {});
      for (const g of GATES[file] ?? []) expect(keys, `${file} hands on ${g.key}`).toContain(g.key);
      if (file === 'security.yml') expect(keys).toEqual(expect.arrayContaining(['semgrep', 'semgrep_files']));
      // The manual preview's paths reach the picker through env, never inline in a script.
      const picker = (job.steps ?? []).find((s) => s.run?.includes('ci-affected.ts')) as Step & { env?: Record<string, string> };
      expect(picker.env?.CI_AFFECTED_AS_IF, file).toBe('${{ inputs.as_if_changed }}');
      expect(picker.run, file).not.toContain('${{');
      const dispatch = workflow(file).on.workflow_dispatch as { inputs?: Record<string, { required?: boolean }> } | null;
      expect(dispatch?.inputs?.as_if_changed?.required, file).toBe(false);
    }
  });

  test("test.yml's step gates read the plan the same way, and every test.yml gate is read", () => {
    const text = readFileSync(join(WF_DIR, 'test.yml'), 'utf8');
    // The heavy-only jobs (OpenCode 2, the Claude Code mod) read the tier, not their gate.
    for (const g of GATES['test.yml']!) if (!HEAVY_ONLY_GATES.includes(g.key)) expect(text, g.key).toContain(`needs.plan.outputs.${g.key} != 'false'`);
    const checks = workflow('test.yml').jobs.checks!;
    for (const step of checks.steps ?? []) if (step.if?.includes('needs.plan')) expect(step.if, step.name).toMatch(/^needs\.plan\.outputs\.\w+ != 'false'$/);
  });

  test('the Checks job runs every core guard, and they exist', () => {
    const guard = workflow('test.yml').jobs.checks!.steps!.find((s) => s.name?.startsWith('Guard the tree'))!;
    expect(guard.if).toBeUndefined();
    expect(guard.run!.split(/\s+/).filter((w) => w.endsWith('.ts'))).toEqual(CORE_GUARDS);
    for (const f of CORE_GUARDS) expect(existsSync(join(repoRoot, f)), f).toBe(true);
  });

  test("the lane matrices fall back to every lane, as the picker's `all` plan does", () => {
    const text = readFileSync(join(WF_DIR, 'test.yml'), 'utf8');
    const fallback = [...text.matchAll(/lane: \$\{\{ fromJSON\(needs\.plan\.outputs\.(\w+)_lanes \|\| '(\[[^']*\])'\) \}\}/g)];
    expect(fallback.map((m) => m[1])).toEqual(['unit', 'dom']);
    const all = plan({ files: [], graph: {} }, { changes: [], docsOnly: false, forceAll: 'test' });
    expect(JSON.parse(fallback[0]![2]!)).toEqual(all.unit.lanes);
    expect(JSON.parse(fallback[1]![2]!)).toEqual(all.dom.lanes);
    expect([...all.unit.lanes, ...all.dom.lanes].sort()).toEqual(laneNames().sort());
  });

  test("a manual preview's partial Semgrep scan is never uploaded outside a PR, never cancels main's scan, and never passes for deploy", () => {
    const sec = workflow('security.yml') as Workflow & { concurrency: { group: string } };
    const upload = sec.jobs.semgrep!.steps!.find((s) => s.name === 'Upload Semgrep SARIF')!;
    expect(upload.if!.replace(/\s+/g, ' ')).toContain("(github.event_name != 'pull_request' && needs.changes.outputs.semgrep != 'files')");
    expect(sec.concurrency.group).toContain("inputs.as_if_changed && format('preview-{0}', github.run_id)");
    const test = readFileSync(join(WF_DIR, 'test.yml'), 'utf8');
    expect((Bun.YAML.parse(test) as { 'run-name': string })['run-name']).toContain("inputs.as_if_changed && format('Test preview: as if {0} changed'");
    expect(readFileSync(join(WF_DIR, 'deploy.yml'), 'utf8')).toContain('startswith("Test preview:") | not');
  });

  test('a self-hosted runner never runs a fork or bot PR, and no workflow uses pull_request_target', () => {
    const guard = "github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.user.type != 'Bot'";
    for (const file of files) {
      const wf = workflow(file);
      expect(Object.keys(wf.on ?? {}), file).not.toContain('pull_request_target');
      for (const [id, job] of Object.entries(wf.jobs)) {
        const on = String(job['runs-on'] ?? '');
        if (on.includes('vars.') && wf.on.pull_request !== undefined) expect(on, `${file} ${id}`).toContain(guard);
      }
    }
  });
});

describe('rules', () => {
  test('every rule glob matches a tracked file', () => {
    const globs = new Set([
      ...RUN_ALL.map((r) => r.glob), ...HEAVY_FAIL_SAFE, ...Object.values(GATES).flat().flatMap(gatePaths),
      ...['release.yml', 'inbox-pi.yml', 'inbox-claude-code.yml'].flatMap((f) => workflow(f).on.pull_request?.paths ?? []),
    ]);
    const dead = [...globs].filter((g) => !tracked.some((f) => new Bun.Glob(g).match(f)));
    // The picker is in the tree once this lands; until then the guard runs from a branch.
    expect(dead.filter((g) => g !== 'scripts/ci-affected.ts')).toEqual([]);
  });

  test('every tracked top-level entry and every tracked file kind is known to the picker', () => {
    expect([...new Set(tracked.map((f) => f.split('/')[0]!))].filter((t) => !KNOWN_TOP.includes(t))).toEqual([]);
    expect(tracked.filter((f) => !knownKind(f))).toEqual([]);
  });

  test('the test-file gates name files the workflow runs', () => {
    const text = readFileSync(join(WF_DIR, 'test.yml'), 'utf8');
    for (const f of ['packages/ui/components/html-viewer/bridgeAsset.test.ts', 'packages/ui/hooks/useFileBrowser.test.tsx', 'tests/entry-assets.test.ts', 'apps/opencode-plugin/inbox-v2.test.ts', 'apps/opencode-plugin/inbox.test.ts']) {
      expect(text, f).toContain(f);
      expect(GATES['test.yml']!.some((g) => g.tests?.(f)), f).toBe(true);
    }
  });
});

// A synthetic graph: plan() over it needs no checkout.
const N = (imports: string[] = [], extra: Partial<Node> = {}): Node => ({ imports, refs: [], lits: [], unresolved: [], listsRepo: false, ...extra });
const DOM_FILE = domList()[0]!;
const HEAVY_FILE = HEAVY_LANES['heavy-mod']![0]!;
function graph(): Graph {
  const g: Record<string, Node> = {
    'packages/a/src.ts': N(),
    'packages/a/mid.ts': N(['packages/a/src.ts']),
    'packages/a/mid.test.ts': N(['packages/a/mid.ts']),
    'packages/b/other.ts': N(),
    'packages/b/other.test.ts': N(['packages/b/other.ts']),
    'scripts/reads.test.ts': N([], { refs: ['packages/a/data.json'] }),
    'scripts/named.test.ts': N([], { lits: ['SKILL.md'] }),
    'tests/scan.test.ts': N([], { listsRepo: true }),
    'apps/pi-extension/generated/src.ts': N([], { vendored: 'packages/a/src.ts' }),
    'apps/pi-extension/pi.test.ts': N(['apps/pi-extension/generated/src.ts']),
    [DOM_FILE]: N(['packages/b/other.ts']),
    [HEAVY_FILE]: N(['packages/c/heavy.ts']),
    'packages/c/heavy.ts': N(),
    'tests/never-touch-the-real-inbox.test.ts': N([], { listsRepo: true }),
    'apps/marketing/src/lib/site.ts': N(['packages/a/src.ts']),
    'apps/marketing/site.test.ts': N(['apps/marketing/src/lib/site.ts'], { listsRepo: true }),
    'packages/a/reads-site.test.ts': N([], { refs: ['apps/marketing/src/pages/index.astro'] }),
  };
  return { files: [...Object.keys(g), 'packages/a/data.json', 'apps/x/SKILL.md', 'apps/marketing/src/pages/index.astro'], graph: g };
}
const ch = (path: string, status = 'M', added: string[] = [], removed: string[] = []): Change => ({ status, path, added, removed });
const run = (changes: Change[], docsOnly = false) => plan(graph(), { changes, docsOnly });
const picked = (changes: Change[]) => run(changes).tests.map((t) => t.path);

describe('plan', () => {
  test('a change picks the tests that reach it by import, through other files, and the tree-scanning tests; nothing else', () => {
    const p = run([ch('packages/a/src.ts')]);
    expect(p.mode).toBe('subset');
    const by = Object.fromEntries(p.tests.map((t) => [t.path, t.why]));
    expect(by['packages/a/mid.test.ts']).toBe('reached');
    expect(by['apps/pi-extension/pi.test.ts'], "Pi's vendored copy").toBe('reached');
    expect(by['tests/scan.test.ts']).toBe('scanner');
    expect(by['packages/b/other.test.ts']).toBeUndefined();
    expect(p.tests.find((t) => t.path === 'packages/a/mid.test.ts')!.via).toBe('packages/a/src.ts');
  });

  test('a path string and a file name reach their readers; a changed test picks itself', () => {
    expect(picked([ch('packages/a/data.json')])).toContain('scripts/reads.test.ts');
    expect(picked([ch('apps/x/SKILL.md')])).toContain('scripts/named.test.ts');
    expect(picked([ch('packages/b/other.test.ts')])).toContain('packages/b/other.test.ts');
  });

  test('a file added to the DOM list runs', () => {
    expect(picked([ch('tests/dom-test-list.txt', 'M', [DOM_FILE])])).toContain(DOM_FILE);
  });

  test('everything runs on any doubt', () => {
    for (const r of RUN_ALL) {
      const path = r.glob.replace('**/', '').replace('/**', '/x.ts').replace('*', '');
      expect(run([ch(path)]).mode, `${r.glob} as ${path}`).toBe('all');
    }
    expect(run([ch('packages/a/src.ts', 'D')]).mode, 'deleted code').toBe('all');
    expect(run([ch('packages/a/src.ts', 'R100')]).mode, 'renamed code').toBe('all');
    expect(run([ch('newtop/x.ts')]).mode, 'unknown top-level entry').toBe('all');
    expect(run([ch('packages/a/thing.weird')]).mode, 'unknown file kind').toBe('all');
    expect(run([ch('packages/a/package.json', 'M', ['"version": "2"'], ['"version": "1"'])]).mode, 'a manifest').toBe('all');
    expect(run([]).mode, 'an empty diff').toBe('all');
    expect(plan(graph(), { changes: [ch('packages/a/src.ts')], docsOnly: false, forceAll: 'not a pull_request run' }).mode).toBe('all');
    const g = graph();
    g.graph['packages/a/src.ts']!.unresolved.push('./gone');
    expect(plan(g, { changes: [ch('packages/a/src.ts')], docsOnly: false }).mode, 'unresolved import').toBe('all');
  });

  test('a run that is not a PR plans everything, unless a manual run previews named paths', () => {
    const at = (env: Record<string, string>) => ciChanges(env as NodeJS.ProcessEnv);
    expect('why' in at({ GITHUB_EVENT_NAME: 'push' }), 'a push').toBe(true);
    expect('why' in at({ GITHUB_EVENT_NAME: 'workflow_dispatch' }), 'a manual run').toBe(true);
    expect('why' in at({ GITHUB_EVENT_NAME: 'push', CI_AFFECTED_AS_IF: 'README.md' }), 'as-if only on a manual run').toBe(true);
    expect('why' in at({ GITHUB_EVENT_NAME: 'workflow_dispatch', CI_AFFECTED_AS_IF: 'README.md', CI_AFFECTED: 'off' }), 'off wins').toBe(true);
    expect('why' in at({ GITHUB_EVENT_NAME: 'workflow_dispatch', CI_AFFECTED_AS_IF: '../x.ts' }), 'a path outside').toBe(true);
    expect('why' in at({ GITHUB_EVENT_NAME: 'workflow_dispatch', CI_AFFECTED_AS_IF: 'a.ts;b' }), 'an odd path').toBe(true);
    // The ci:full label on the PR, read from the event payload.
    const dir = mkdtempSync(join(tmpdir(), 'ci-affected-label-'));
    const payload = (labels: string[]) => { const f = join(dir, `${labels.join('-') || 'none'}.json`); writeFileSync(f, JSON.stringify({ pull_request: { labels: labels.map((name) => ({ name })) } })); return f; };
    expect(at({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: payload(['ci:full', 'bug']) })).toEqual({ why: 'the PR has the ci:full label' });
    expect(at({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: payload(['bug']) })).not.toEqual({ why: 'the PR has the ci:full label' });
    const docs = at({ GITHUB_EVENT_NAME: 'workflow_dispatch', CI_AFFECTED_AS_IF: 'README.md' });
    expect(docs).toMatchObject({ docsOnly: true, preview: true, changes: [{ status: 'M', path: 'README.md' }] });
    const code = at({ GITHUB_EVENT_NAME: 'workflow_dispatch', CI_AFFECTED_AS_IF: ' scripts/ci-test-lane.ts  packages/none/gone.ts ' });
    expect(code).toMatchObject({ docsOnly: false, changes: [{ status: 'M', path: 'scripts/ci-test-lane.ts' }, { status: 'D', path: 'packages/none/gone.ts' }] });
  });

  test('a deleted or renamed file that is not code still reaches the tests that name it', () => {
    expect(picked([ch('apps/x/SKILL.md', 'D')])).toContain('scripts/named.test.ts');
  });

  test('an import that did not resolve on the importer side runs everything when it may be the changed file', () => {
    const g = graph();
    g.graph['packages/a/mid.ts']!.unresolvedAt = ['packages/b/other'];
    expect(plan(g, { changes: [ch('packages/b/other.ts')], docsOnly: false }).mode).toBe('all');
    expect(plan(g, { changes: [ch('packages/a/src.ts')], docsOnly: false }).mode).toBe('subset');
    g.graph['packages/a/mid.ts']!.unresolvedAt = ['packages/b'];
    expect(plan(g, { changes: [ch('packages/b/other.ts')], docsOnly: false }).mode, 'a workspace package folder').toBe('all');
    // A file no test runs does not count.
    g.graph['packages/a/mid.ts']!.unresolvedAt = [];
    g.graph['tests/manual/x.ts'] = N([], { unresolvedAt: ['packages/b/other'] });
    expect(plan(g, { changes: [ch('packages/b/other.ts')], docsOnly: false }).mode).toBe('subset');
  });

  test('a manifest that only adds exports plans file by file', () => {
    expect(run([ch('packages/a/package.json', 'M', ['"./x": "./x.ts",'], [])]).mode).toBe('subset');
  });

  test('docs only runs no test and no gated job', () => {
    const p = run([ch('README.md')], true);
    expect(p.mode).toBe('docs');
    expect(p.tests).toEqual([]);
    expect([...p.unit.lanes, ...p.dom.lanes]).toEqual([]);
    expect(p.gates.every((d) => !d.run)).toBe(true);
    expect(p.semgrep.mode).toBe('skip');
  });

  test('lanes: a small set gets one lane per kind, a heavy lane only for its files, the guards stay in Checks', () => {
    const p = run([ch('packages/b/other.ts')]);
    expect(p.unit.lanes).toEqual(['unit-1']);
    expect(p.dom.lanes).toEqual(['dom-1']);
    expect(p.dom.files).toEqual([DOM_FILE]);
    expect(p.unit.files).toContain(DOM_FILE);
    expect(p.unit.files).not.toContain('tests/never-touch-the-real-inbox.test.ts');
    expect(run([ch('packages/c/heavy.ts')]).unit.lanes).toEqual(['heavy-mod', 'unit-1']);
  });

  test('a file naming a test by its path (a lane list) is reached by a change to that test, not by what the test reaches', () => {
    const g = graph();
    g.graph['scripts/lanes.ts'] = N([], { refs: ['packages/a/mid.test.ts'] });
    g.graph['scripts/lanes.test.ts'] = N(['scripts/lanes.ts']);
    g.files.push('scripts/lanes.ts', 'scripts/lanes.test.ts');
    const picks = (path: string) => plan(g, { changes: [ch(path)], docsOnly: false }).tests.map((t) => t.path);
    expect(picks('packages/a/src.ts')).toContain('packages/a/mid.test.ts');
    expect(picks('packages/a/src.ts')).not.toContain('scripts/lanes.test.ts');
    expect(picks('packages/a/mid.test.ts')).toContain('scripts/lanes.test.ts');
    // A data file a test reads by path still reaches it, as before.
    expect(picks('packages/a/data.json')).toContain('scripts/reads.test.ts');
  });

  test('a tree-scanning test alone starts no job; a reached test does', () => {
    const g = graph();
    g.graph['tests/entry-assets.test.ts'] = N([], { listsRepo: true });
    g.graph['packages/ui/hooks/useFileBrowser.test.tsx'] = N(['packages/ui/hooks/useFileBrowser.ts']);
    g.graph['packages/ui/hooks/useFileBrowser.ts'] = N();
    g.files.push('tests/entry-assets.test.ts', 'packages/ui/hooks/useFileBrowser.test.tsx', 'packages/ui/hooks/useFileBrowser.ts');
    const gate = (p: ReturnType<typeof plan>, key: string) => p.gates.find((d) => d.key === key)!.run;
    expect(gate(plan(g, { changes: [ch('packages/b/other.ts')], docsOnly: false }), 'opencode')).toBe(false);
    expect(gate(plan(g, { changes: [ch('packages/ui/hooks/useFileBrowser.ts')], docsOnly: false }), 'file_browser')).toBe(true);
  });
});

describe('a website-only change', () => {
  test('only apps/marketing changed: the website plan, with every site test, the tests the change reaches and the guards; no app suite', () => {
    const p = run([ch('apps/marketing/src/pages/index.astro')]);
    expect(p.mode).toBe('site');
    expect(p.site.unit).toEqual(['apps/marketing/site.test.ts', 'packages/a/reads-site.test.ts', ...SITE_GUARDS, ...CORE_GUARDS]);
    expect(p.site.dom).toEqual([]);
    // No Checks (the workflow reads the mode), no lane, no gated job; the tree-scanning tests stay out.
    expect([...p.unit.lanes, ...p.dom.lanes, ...p.unit.files, ...p.dom.files]).toEqual([]);
    expect(p.gates.every((d) => !d.run)).toBe(true);
    expect(p.tests.map((t) => t.path)).not.toContain('tests/scan.test.ts');
    // With docs, and with a site test changed, still the website plan.
    expect(run([ch('apps/marketing/src/lib/site.ts'), ch('README.md'), ch('docs/guide.md')]).mode).toBe('site');
    expect(run([ch('apps/marketing/site.test.ts')]).mode).toBe('site');
  });

  test('the site and app code: the full plan as before, never the website one', () => {
    for (const other of ['packages/a/src.ts', 'packages/ui/shortcuts.ts', 'apps/skills/core/x/SKILL.md', 'apps/hook/server/index.ts', '.github/workflows/test.yml', 'bun.lock']) {
      const p = run([ch('apps/marketing/src/pages/index.astro'), ch(other)]);
      expect(p.mode, other).not.toBe('site');
      expect(p.site, other).toEqual({ unit: [], dom: [] });
    }
    const mixed = run([ch('apps/marketing/src/lib/site.ts'), ch('packages/a/src.ts')]);
    expect(mixed.mode).toBe('subset');
    expect(mixed.unit.files).toEqual(expect.arrayContaining(['packages/a/mid.test.ts', 'tests/scan.test.ts']));
    expect(websiteOnly([ch('docs/guide.md')]), 'docs alone are not the website').toBe(false);
    expect(websiteOnly([]), 'nothing is not the website').toBe(false);
  });

  test('every safety valve still runs everything; a runtime site file or one that reaches a heavy lane plans as before', () => {
    expect(run([ch('apps/marketing/package.json', 'M', ['"astro": "6"'], ['"astro": "5"'])]).mode).toBe('all');
    expect(run([ch('apps/marketing/tsconfig.json')]).mode).toBe('all');
    expect(run([ch('apps/marketing/src/lib/site.ts', 'D')]).mode).toBe('all');
    expect(run([ch('apps/marketing/public/assets/icon-sets/v1/index.json')]).mode, 'the product fetches it').not.toBe('site');
    const g = graph();
    g.graph[HEAVY_FILE]!.refs.push('apps/marketing/src/pages/index.astro');
    const heavy = plan(g, { changes: [ch('apps/marketing/src/pages/index.astro')], docsOnly: false });
    expect(heavy.mode).toBe('subset');
    expect(heavy.notes.join(' ')).toContain('a website-only change, but it reaches');
    // A site change whose reached test starts a test.yml gated job keeps the ordinary plan, with that job.
    const gated = graph();
    gated.graph['packages/ui/hooks/useFileBrowser.test.tsx'] = N([], { refs: ['apps/marketing/src/pages/index.astro'] });
    gated.files.push('packages/ui/hooks/useFileBrowser.test.tsx');
    const viaGate = plan(gated, { changes: [ch('apps/marketing/src/pages/index.astro')], docsOnly: false });
    expect(viaGate.mode).not.toBe('site');
    expect(viaGate.gates.find((d) => d.key === 'file_browser')!.run).toBe(true);
    expect(viaGate.notes.join(' ')).toContain('a website-only change, but it reaches file-browser DOM test');
  });

  test('the Website job and the site lane run the guards that scan every test file for a live endpoint', () => {
    expect(SITE_GUARDS).toEqual(['tests/daily-ping-live-guard.test.ts', 'tests/feedback-live-url.test.ts']);
    for (const f of SITE_GUARDS) expect(existsSync(join(repoRoot, f)), f).toBe(true);
    expect(SITE_GUARDS.filter((f) => CORE_GUARDS.includes(f))).toEqual([]);
    expect(run([ch('apps/marketing/src/pages/index.astro')]).site.unit).toEqual(expect.arrayContaining(SITE_GUARDS));
  });

  test('test.yml: the Website job builds the site, then runs the plan\'s list in one lane, the DOM ones again', () => {
    const job = workflow('test.yml').jobs.site!;
    const runs = (job.steps ?? []).map((s) => s.run?.trim());
    const build = runs.indexOf('bun run build:marketing');
    const unit = (job.steps ?? []).findIndex((s) => s.run?.trim() === 'bun run scripts/ci-test-lane.ts unit-1');
    const dom = (job.steps ?? []).findIndex((s) => s.run?.trim() === 'bun run scripts/ci-test-lane.ts dom-1');
    expect(build >= 0 && build < unit && unit < dom).toBe(true);
    expect(job.steps![unit]!.env).toEqual({ CI_AFFECTED_TESTS: '${{ needs.plan.outputs.site_tests }}', CI_AFFECTED_SHARDS: '1' });
    expect(job.steps![dom]!.env).toEqual({ CI_AFFECTED_TESTS: '${{ needs.plan.outputs.site_dom_tests }}', CI_AFFECTED_SHARDS: '1' });
    expect(job.steps![dom]!.if).toBe("needs.plan.outputs.site_dom_tests != '[]'");
    expect(workflow('test.yml').jobs.plan!.outputs).toMatchObject({ site_tests: '${{ steps.plan.outputs.site_tests }}', site_dom_tests: '${{ steps.plan.outputs.site_dom_tests }}' });
    expect(JSON.stringify(job)).not.toContain('secrets.');
  });
});

describe('the phone contract (apps/mobile/contract)', () => {
  test('a contract file reaches only the tests that name it; the contract number is data', () => {
    const g = graph();
    const data = ['apps/mobile/contract/vectors/x.json', 'apps/mobile/contract/VERSION'];
    g.graph['tests/mobile-x.test.ts'] = N([], { refs: data });
    g.files.push('tests/mobile-x.test.ts', ...data);
    for (const f of data) {
      const p = plan(g, { changes: [ch(f)], docsOnly: false });
      expect(p.mode, f).toBe('subset');
      expect(p.tests.filter((t) => t.why !== 'scanner').map((t) => t.path), f).toEqual(['tests/mobile-x.test.ts']);
    }
  });

  test('the contract check runs only in mobile-contract.yml, on ubuntu, never on a PR', () => {
    const runners = (script: string) => files.flatMap((file) =>
      Object.entries(workflow(file).jobs).flatMap(([id, job]) => ((job.steps ?? []).some((s) => s.run?.includes(script)) ? [`${file} ${id}`] : [])),
    );
    expect(runners('scripts/mobile/check.ts')).toEqual(['mobile-contract.yml contract']);
    const wf = workflow('mobile-contract.yml') as Workflow & { on: Record<string, { paths?: string[]; branches?: string[] } | null> };
    expect(Object.values(wf.jobs).map((j) => j['runs-on'])).toEqual(['ubuntu-24.04']);
    expect(wf.on.pull_request).toBeUndefined();
  });

  test('an Inbox pull request starts no mobile job', () => {
    const started = (changed: string[], pick: (file: string, job: Job) => boolean) => files.flatMap((file) => {
      const wf = workflow(file);
      const pr = wf.on.pull_request;
      if (pr === undefined) return [];
      const paths = pr?.paths;
      if (paths && !changed.some((f) => paths.some((g) => new Bun.Glob(g).match(f)))) return [];
      return Object.entries(wf.jobs).flatMap(([id, job]) => (pick(file, job) ? [`${file} ${id}`] : []));
    });
    // A new route module is added to ROUTE_FILES in inbox-window-routes.ts (an invented module stands for it).
    const inbox = ['packages/server/inbox.ts', 'packages/core/inbox-types.ts', 'packages/inbox/api.ts', 'packages/inbox/components/Thread.tsx', 'packages/server/inbox-window-routes.ts', 'packages/server/inbox-new-route.ts', 'docs/agent-guides/server-and-storage.md'];
    const mobile = (file: string, job: Job) => file.startsWith('mobile-') || String(job['runs-on'] ?? '').includes('macos');
    expect(started(inbox, mobile), 'an Inbox-only pull request').toEqual([]);
    // Nor does any other workflow run a mobile script (a `bun scripts/mobile/all.ts --check` step in test.yml, say).
    const runsMobile = files.filter((f) => !f.startsWith('mobile-')).flatMap((file) =>
      Object.entries(workflow(file).jobs).flatMap(([id, job]) => (job.steps ?? []).filter((st) => st.run?.includes('scripts/mobile/')).map(() => `${file} ${id}`)),
    );
    expect(runsMobile, 'a workflow other than mobile-*.yml running scripts/mobile/').toEqual([]);
  });
});

describe('the Inbox\'s tests and the mobile contract', () => {
  /**
   * The only scripts/mobile/ modules a test may import, each with why. Each imports nothing but node: builtins and
   * the others here, so no Inbox change can break a test through it. Everything else there (the generators, door.ts,
   * schema.ts, words.ts, rules.ts, check.ts) reads the live product against tables only the mobile scripts
   * keep: that is scripts/mobile/check.ts's, in the mobile-contract workflow.
   */
  const ALLOWED: Record<string, string> = {
    'scripts/mobile/lib.ts': "paths, JSON text and emit, which a test runs on a temp folder",
    'scripts/mobile/tokens.ts': 'the color conversions, on fixed values (its CSS read is buildTokens, which a test never calls)',
    'scripts/mobile/flows.ts': 'the list of flow files: tests/mobile-flows.test.ts checks their citation form, and only a mobile pull request edits a flow',
  };
  /** What a test that imports one of them must not call: a generator or builder, a contract path, a read of the checkout, a check of committed files. */
  const LIVE = /\b(generate|build)[A-Z]\w*\(|\bOUT\.|VERSION_FILE|STREAM_FIXTURE|STREAM_VECTORS|readRepoText\(|emit\((?:[^()]|\([^()]*\))*,\s*true\s*\)/;
  const transpilers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }), js: new Bun.Transpiler({ loader: 'js' }) };
  const transpiler = (f: string) => (f.endsWith('.tsx') ? transpilers.tsx : /\.[cm]?ts$/.test(f) ? transpilers.ts : transpilers.js);
  const trackedSet = new Set(tracked);
  const once = <T,>(read: (f: string) => T) => {
    const seen = new Map<string, T>();
    return (f: string): T => (seen.has(f) ? seen.get(f)! : (seen.set(f, read(f)), seen.get(f)!));
  };
  const code = once((f) => readFileSync(join(repoRoot, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1'));
  /** The repository files a file imports by a relative path. */
  const importsOf = once((f) => transpiler(f).scanImports(readFileSync(join(repoRoot, f), 'utf8')).flatMap(({ path }) => {
    if (!path.startsWith('.')) return [path];
    const base = relative(repoRoot, resolve(repoRoot, dirname(f), path));
    return [['', '.ts', '.tsx', '/index.ts'].map((x) => base + x).find((c) => trackedSet.has(c)) ?? base];
  }));
  const testFiles = tracked.filter((f) => /\.test\.[cm]?[jt]sx?$/.test(f));
  /** Where the generated contract lives: the phone's own folder, and the shared files the phone installs from @plannotator/core. */
  const CONTRACT_DIRS = ['apps/mobile/contract/', 'packages/core/contract/'];
  /** A test names a contract file by its repository path, or, inside the folder that holds `contract/`, by a relative one (`contract/door.json`, `./contract/…`, `../contract/…`). */
  const namesContract = (f: string, src: string) => CONTRACT_DIRS.some((dir) => src.includes(dir) || (f.startsWith(dir.slice(0, -'contract/'.length)) && /['"`](?:\.{1,2}\/)*contract\//.test(src)));
  /**
   * The tests allowed to read a contract file, each with why. A reader here must only check that a file loads and
   * holds one top-level key, never its generated contents, so a wire change that regenerates the contract cannot fail it.
   */
  const CONTRACT_READERS: Record<string, string> = {
    'packages/core/phone-client-imports.test.ts': "resolves the phone's data paths through @plannotator/core's exports map and checks each loads as JSON with one key",
  };

  test('a test imports from scripts/mobile/ only the modules that read nothing of the product, and reads no contract file', () => {
    const reaching = testFiles.flatMap((f) => importsOf(f).filter((i) => i.startsWith('scripts/mobile/') && !(i in ALLOWED)).map((i) => `${f} imports ${i}`));
    expect(reaching).toEqual([]);
    for (const [module] of Object.entries(ALLOWED)) {
      expect(importsOf(module).filter((i) => !i.startsWith('node:') && !(i in ALLOWED)), `${module} imports only node: and the allowed modules`).toEqual([]);
    }
    const users = testFiles.filter((f) => importsOf(f).some((i) => i in ALLOWED));
    expect(users.filter((f) => LIVE.test(code(f))), 'a test calling a generator or reading a contract file through the allowed modules').toEqual([]);
    // The picker's own tests name contract paths as changes to plan, never read them.
    const picker = (f: string) => /^scripts\/ci-[\w-]+\.test\.ts$/.test(f);
    expect(testFiles.filter((f) => !picker(f) && !(f in CONTRACT_READERS) && namesContract(f, code(f))), 'a test naming a contract file').toEqual([]);
    for (const f of Object.keys(CONTRACT_READERS)) expect(namesContract(f, code(f)), `${f} is listed as a contract reader but names no contract file`).toBe(true);
  });

  test('the guard sees what it guards: a forbidden import, a generator call and a check of committed files', () => {
    expect(LIVE.test("expect(emit(generateDoor(), true)).toEqual([])")).toBe(true);
    expect(LIVE.test("emit(outputs, true, dir)")).toBe(false);
    expect(LIVE.test("readRepoText(OUT.schema)")).toBe(true);
    expect(importsOf('tests/mobile-vectors.test.ts')).toContain('scripts/mobile/lib.ts');
    // A contract file named from anywhere by its repository path, or from inside its own package by a relative one.
    expect(namesContract('tests/x.test.ts', "readFileSync('packages/core/contract/door.json')")).toBe(true);
    expect(namesContract('tests/x.test.ts', "readFileSync('apps/mobile/contract/VERSION')")).toBe(true);
    expect(namesContract('packages/core/x.test.ts', 'import door from "./contract/door.json";')).toBe(true);
    expect(namesContract('packages/core/sub/x.test.ts', "readFileSync(new URL('../contract/words.json', import.meta.url))")).toBe(true);
    expect(namesContract('apps/mobile/x.test.ts', "readFileSync('contract/tokens.json')")).toBe(true);
    expect(namesContract('packages/ui/x.test.ts', "const s = 'contract/door.json';")).toBe(false);
  });
});

describe('paths built from parts', () => {
  const repo = '/r';
  const files = new Set(['packages/review-editor/App.tsx', 'packages/shared/inbox/connection.ts', 'packages/ui/themes/dark.css', 'packages/ui/themes/light.css', 'packages/x/a/package.json', 'packages/x/b/package.json', 'tests/fixtures/x.ts']);
  const refs = (code: string, at = '/r/packages/review-editor/utils/pin.test.ts', trace?: PathRead[]) => builtPathRefs(code, at, repo, files, trace).sort();

  test('a join or resolve of literal segments from the file, the repo root or a local binding', () => {
    expect(refs("readFileSync(join(import.meta.dir, '..', 'App.tsx'), 'utf8')"), 'the source pin').toEqual(['packages/review-editor/App.tsx']);
    expect(refs("const ROOT = resolve(import.meta.dir, '../../..');\nconst x = join(ROOT, 'packages', 'shared', 'inbox', 'connection.ts');"), 'a ROOT binding').toEqual(['packages/shared/inbox/connection.ts']);
    expect(refs("contract(join(import.meta.dir, '..', '..', 'shared', 'inbox', 'connection.ts'))"), 'the drift guard').toEqual(['packages/shared/inbox/connection.ts']);
    expect(refs("const f = join(someDir(), 'packages', 'shared', 'inbox', 'connection.ts')"), 'a base it cannot tell: from the repo root').toEqual(['packages/shared/inbox/connection.ts']);
  });

  test('new URL, a template, a folder joined with one of the file\'s own names', () => {
    expect(refs("readFile(new URL('../App.tsx', import.meta.url))")).toEqual(['packages/review-editor/App.tsx']);
    expect(refs("const R = resolve(import.meta.dir, '../../..'); const p = `${R}/packages/review-editor/App.tsx`")).toEqual(['packages/review-editor/App.tsx']);
    expect(refs("const T = join(import.meta.dir, '../../ui/themes');\nfor (const f of ['dark.css', 'light.css']) readFileSync(join(T, f))")).toEqual(['packages/ui/themes/dark.css', 'packages/ui/themes/light.css']);
    expect(refs("const P = resolve(import.meta.dir, '../../x');\nfor (const id of ids) readFileSync(join(P, id, 'package.json'))")).toEqual(['packages/x/a/package.json', 'packages/x/b/package.json']);
  });

  test('a read of the checkout by a path it cannot tell is flagged; a read of a temp folder is not', () => {
    const trace: PathRead[] = [];
    refs("const ROOT = resolve(import.meta.dir, '..');\nfunction read(name: string) { return readFileSync(join(ROOT, name), 'utf8'); }", undefined, trace);
    expect(trace.some((r) => r.fn === 'readFileSync' && r.checkout)).toBe(true);
    const scratch: PathRead[] = [];
    refs("const dir = mkdtempSync(join(tmpdir(), 'x-'));\nreadFileSync(join(dir, name))", undefined, scratch);
    expect(scratch.some((r) => r.checkout)).toBe(false);
  });
});

describe('tree-scanning tests', () => {
  test('a listing of the checkout, or of a folder it cannot trace, makes a scanner; a listing of a temp folder does not', () => {
    expect(listsCheckout("const files = Bun.spawnSync(['git', 'ls-files'])")).toBe(true);
    expect(listsCheckout("readdirSync(join(import.meta.dir, 'fixtures'))")).toBe(true);
    expect(listsCheckout('function walk(dir: string) { for (const e of readdirSync(dir)) {} }'), 'a parameter').toBe(true);
    expect(listsCheckout("const root = mkdtempSync(join(tmpdir(), 'x'));\nconst pids = join(root, 'pids');\nreaddirSync(pids)")).toBe(false);
    expect(listsCheckout("let dir: string | null = null;\nbeforeEach(() => { dir = mkdtempSync('/tmp/x'); });\nreaddirSync(join(dir!, 'data'))")).toBe(false);
    expect(listsCheckout("expect(readdirSync(join(w.dataDir, 'inbox'))).toEqual([])")).toBe(false);
  });
});

describe('gates', () => {
  const runs = (wf: string, changes: Change[], mode: 'subset' | 'all' | 'docs' = 'subset', reasons: string[] = [], g?: Graph) =>
    Object.fromEntries(decideGates(wf, mode, reasons, changes, undefined, g).map((d) => [d.key, d.run]));

  test('the smoke runs for what the binary is built from, and skips the rest', () => {
    const bin: Graph = { files: [], graph: { [SMOKE_ROOTS[0]!]: N(['apps/hook/server/cli.ts']), 'apps/hook/server/cli.ts': N(['packages/server/vcs.ts']) } };
    expect(runs('browser-smoke.yml', [ch('packages/server/vcs.ts')], 'subset', [], bin).smoke, 'in the closure of the binary entry').toBe(true);
    expect(runs('browser-smoke.yml', [ch('packages/inbox/x.tsx')], 'subset', [], bin).smoke, "inbox-e2e.yml's list").toBe(true);
    expect(runs('browser-smoke.yml', [ch('apps/marketing/src/x.astro')], 'subset', [], bin).smoke).toBe(false);
    expect(runs('browser-smoke.yml', [ch('apps/marketing/src/x.astro')]).smoke, 'no graph to check: it runs').toBe(true);
  });

  test('fast-tier gates all run on a run-everything change; Windows only for its own paths and its fail-safe', () => {
    const helper = [ch('tests/helpers/x.ts')];
    expect(Object.values(runs('security.yml', helper, 'all', ['helper']))).toEqual([true, true]);
    expect(Object.values(runs('windows.yml', helper, 'all', ['helper'])).some(Boolean)).toBe(false);
    expect(Object.values(runs('windows.yml', [ch('bun.lock')], 'all', ['lockfile'])).every(Boolean)).toBe(true);
    expect(Object.values(runs('windows.yml', [], 'all', ['not a pull_request run'])).every(Boolean)).toBe(true);
    const win = runs('windows.yml', [ch('scripts/install.cmd')]);
    expect(win.install_cmd && win.qwen && win.uninstall).toBe(true);
    expect(win.install_ps1 || win.diagram_engine || win.pi_runtime).toBe(false);
  });

  test('the Claude Code engine harness runs for the companion plugin and the marketplace that lists both plugins', () => {
    expect(runs('test.yml', [ch('apps/hook-run/hooks/register.ts')]).claude_code_mod).toBe(true);
    expect(runs('test.yml', [ch('.claude-plugin/marketplace.json')]).claude_code_mod).toBe(true);
    expect(runs('test.yml', [ch('apps/hook/hooks/mod/register.ts')]).claude_code_mod).toBe(true);
    expect(runs('test.yml', [ch('apps/marketing/src/x.astro')]).claude_code_mod).toBe(false);
  });

  test('Trivy and zizmor run for .github, Trivy also for a manifest', () => {
    expect(runs('security.yml', [ch('.github/dependabot.yml')])).toEqual({ trivy: true, zizmor: true });
    expect(runs('security.yml', [ch('apps/x/package.json')])).toEqual({ trivy: true, zizmor: false });
    expect(runs('security.yml', [ch('packages/shared/call-flow-runtime/x/package-lock.json')]).trivy, 'a lockfile Trivy reads').toBe(true);
    expect(runs('security.yml', [ch('packages/a/src.ts')])).toEqual({ trivy: false, zizmor: false });
  });

  test('Semgrep scans the changed files it reads, everything on its config or a doubt, nothing for docs', () => {
    expect(semgrepPlan('subset', [ch('packages/a/src.ts'), ch('packages/a/x.css'), ch('packages/a/gone.ts', 'D')])).toMatchObject({ mode: 'files', files: ['packages/a/src.ts'] });
    expect(semgrepPlan('subset', [ch('packages/a/x.css')]).mode).toBe('skip');
    expect(semgrepPlan('subset', [ch('.semgrep.yml')]).mode).toBe('full');
    expect(semgrepPlan('subset', [ch('packages/a/we ird.ts')]).mode).toBe('full');
    expect(semgrepPlan('all', []).mode).toBe('full');
    expect(semgrepPlan('docs', [ch('README.md')]).mode).toBe('skip');
  });
});

describe('a push to main', () => {
  const RUN = 500;
  const sha = (c: string) => c.repeat(40);

  test("its base is the newest passed main run older than this one, as deploy.yml's BEFORE_SHA; anything else is no base", () => {
    const runs = { workflow_runs: [{ id: 700, head_sha: sha('c') }, { id: RUN, head_sha: sha('b') }, { id: 420, head_sha: sha('a') }, { id: 300, head_sha: sha('9') }] };
    expect(lastPassedSha(runs, RUN), 'a newer run and this one are left out').toBe(sha('a'));
    expect(lastPassedSha({ workflow_runs: [{ id: 700, head_sha: sha('c') }] }, RUN), 'the first run on main').toBeNull();
    expect(lastPassedSha({ workflow_runs: [{ id: 400, head_sha: 'main' }] }, RUN), 'not a commit id').toBeNull();
    for (const odd of [null, {}, { workflow_runs: 'x' }, { message: 'Bad credentials' }]) expect(lastPassedSha(odd, RUN)).toBeNull();
    // deploy.yml reads the same list and takes the same run, so the plan starts where the last deploy came from.
    const deploy = readFileSync(join(WF_DIR, 'deploy.yml'), 'utf8');
    expect(deploy).toContain(`repos/\${REPOSITORY}/${PASSED_MAIN_RUNS}`);
    expect(deploy).toContain('BEFORE_SHA="$(jq -r "[.workflow_runs[] | select(.id < ${TEST_RUN_ID})] | first | .head_sha // empty" <<< "$RUNS")"');
  });

  test('only the marketing site, the docs and root Markdown are light; product code, skills, workflows and manifests are not', () => {
    for (const f of ['apps/marketing/src/styles/spaces/page.css', 'apps/marketing/src/pages/index.astro', 'apps/marketing/public/assets/x.png', 'docs/agent-guides/inbox.md', 'adr/0001-x.md', 'README.md', 'AGENTS.md', 'LICENSE-MIT', '.github/assets/shot.png']) {
      expect(pushLight(f), f).toBe(true);
    }
    for (const f of ['packages/server/inbox.ts', 'apps/hook/server/index.ts', 'apps/skills/core/plannotator/SKILL.md', 'apps/opencode-plugin/commands/plannotator-review.md', 'packages/ui/README.md', '.github/workflows/test.yml', 'bun.lock', 'package.json', 'scripts/ci-affected.ts', 'apps/portal/index.html']) {
      expect(pushLight(f), f).toBe(false);
    }
  });

  test('a site file the product fetches at runtime is never light, so a picker miss cannot reach people through a light push', () => {
    for (const f of [
      'apps/marketing/public/assets/icon-sets/v1/index.json', 'apps/marketing/public/assets/decisions/v1/banner-dark.png',
      'apps/marketing/public/assets/hosted/personal-agents-b-light.webp', 'apps/marketing/public/assets/inbox-film-poster.jpg',
      'apps/marketing/public/assets/ask-this-session-poster.jpg', 'apps/marketing/public/assets/tui-herdr-lite-poster.jpg',
      'apps/marketing/src/lib/inbox-cloud-agent.md', 'apps/marketing/src/lib/inbox-muse.md', 'apps/marketing/src/pages/[inbox]/muse.md.ts',
    ]) expect(pushLight(f), f).toBe(false);
    // Every plannotator.ai asset or agent page the shipped code names maps to a path that is not light
    // (a new one fails here until PUSH_RUNTIME_SITE covers it). `${MEDIA_BASE_URL}/x` is the announcement dialogs' form.
    const lines = Bun.spawnSync(['git', 'grep', '-h', '-E', 'https://plannotator\\.ai/(assets|inbox/[A-Za-z0-9-]+\\.md)|MEDIA_BASE_URL\\}/', '--', 'packages', 'apps', ':!apps/marketing', ':!*.test.*', ':!**/test/**', ':!**/tests/**'], { cwd: repoRoot }).stdout.toString();
    const paths = new Set<string>();
    for (const m of lines.matchAll(/https:\/\/plannotator\.ai\/assets\/([^"'`\s$]+)/g)) paths.add(`apps/marketing/public/assets/${m[1]}`);
    for (const m of lines.matchAll(/MEDIA_BASE_URL\}\/([^"'`\s]+)/g)) paths.add(`apps/marketing/public/assets/${m[1]}`);
    for (const m of lines.matchAll(/https:\/\/plannotator\.ai\/inbox\/([A-Za-z0-9-]+)\.md/g)) paths.add(`apps/marketing/src/lib/inbox-${m[1]}.md`).add(`apps/marketing/src/pages/[inbox]/${m[1]}.md.ts`);
    expect(paths.size).toBeGreaterThan(5);
    expect([...paths].filter((p) => pushLight(p))).toEqual([]);
  });

  // A throwaway main with history: base (code, site, docs), then the pushes.
  const dir = mkdtempSync(join(tmpdir(), 'ci-affected-push-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'ci', GIT_AUTHOR_EMAIL: 'ci@example.invalid', GIT_COMMITTER_NAME: 'ci', GIT_COMMITTER_EMAIL: 'ci@example.invalid' };
  const git = (...args: string[]) => {
    const r = Bun.spawnSync(['git', ...args], { cwd: dir, env: gitEnv });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.toString().trim();
  };
  let writes = 0;
  const commit = (...files: string[]) => {
    for (const f of files) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), `${f} ${writes++}\n`); }
    git('add', '-A');
    git('commit', '-q', '-m', files.join(' '));
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const base = commit('packages/server/x.ts', 'apps/marketing/src/styles/page.css', 'docs/guide.md', 'README.md');
  const site = commit('apps/marketing/src/styles/page.css');
  const code = commit('packages/server/x.ts');
  const site2 = commit('apps/marketing/src/styles/page.css');
  const docs = commit('README.md', 'docs/guide.md');

  /** The plan's view of a push of HEAD, with main's passed runs and the compare answer faked (no network, no gh). */
  const at = async (head: string, passed: string | null, opts: { env?: Record<string, string>; compare?: string; fails?: boolean } = {}) => {
    git('checkout', '-q', '--detach', head);
    const calls: string[] = [];
    const api: RepoApi = async (p) => {
      calls.push(p);
      if (opts.fails) throw new Error('GitHub API 502');
      if (p === PASSED_MAIN_RUNS) return { workflow_runs: [{ id: RUN + 1, head_sha: head }, ...(passed ? [{ id: RUN - 1, head_sha: passed }] : [])] };
      const [from, to] = p.replace(/^compare\//, '').split('...');
      if (opts.compare) return { status: opts.compare };
      return { status: from === to ? 'identical' : Bun.spawnSync(['git', 'merge-base', '--is-ancestor', from!, to!], { cwd: dir }).exitCode === 0 ? 'ahead' : 'behind' };
    };
    const env = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_RUN_ID: String(RUN), ...opts.env } as NodeJS.ProcessEnv;
    return { got: await pushChanges(env, api, dir), calls };
  };

  test('a range plans from the last passed commit, over every commit since, never just the parent', async () => {
    const one = (await at(site, base)).got;
    expect(one).toMatchObject({ base, docsOnly: false, changes: [{ status: 'M', path: 'apps/marketing/src/styles/page.css' }] });
    // site2's parent is code: a run that diffed from the parent would skip code's tests if code's own run was replaced.
    const replaced = (await at(site2, site)).got;
    expect('changes' in replaced && replaced.base).toBe(site);
    expect('changes' in replaced && replaced.changes.map((c) => c.path).sort()).toEqual(['apps/marketing/src/styles/page.css', 'packages/server/x.ts']);
    expect((await at(site2, code)).got).toMatchObject({ base: code, changes: [{ path: 'apps/marketing/src/styles/page.css' }] });
    expect((await at(docs, site2)).got, 'docs only').toMatchObject({ docsOnly: true });
  });

  test('a code range is planned as a PR would be (the light tier), whichever commit holds the code', async () => {
    for (const [head, passed] of [[code, site], [code, base], [site2, base], [docs, site]] as const) {
      const got = (await at(head, passed)).got;
      expect('changes' in got && got.changes.map((c) => c.path), `${head.slice(0, 7)} from ${passed.slice(0, 7)}`).toContain('packages/server/x.ts');
    }
  });

  test('no base, an API error, a rewritten history, CI_AFFECTED=off or another branch runs everything', async () => {
    const why = async (...args: Parameters<typeof at>) => { const got = (await at(...args)).got; return 'why' in got ? got.why : 'planned'; };
    expect(await why(site, null)).toContain('no earlier passed Test run');
    expect(await why(site, base, { fails: true })).toContain('could not be read: GitHub API 502');
    expect(await why(site, base, { compare: 'diverged' })).toContain('diverged');
    expect(await why(site, site), 'the same commit again: an empty range').toContain('identical');
    expect(await why(site, base, { env: { CI_AFFECTED: 'off' } })).toBe('the repo variable CI_AFFECTED is off');
    expect(await why(site, base, { env: { GITHUB_REF: 'refs/heads/other' } })).toContain('not a pull_request run or a push to main');
    expect(await why(site, base, { env: { GITHUB_RUN_ID: '' } })).toContain('without a run id');
    expect((await at(site, base, { env: { CI_AFFECTED: 'off' } })).calls, 'off asks nothing').toEqual([]);
  });

  test('a light run never runs the full lanes: the tree-wide lane counts as one, and a plan that does not fit keeps the PR\'s own tests, nearest first', () => {
    const fixed = Array.from({ length: 170 }, (_, i) => `tests/wide-${i}.test.ts`);
    const base = run([ch('packages/server/x.ts')]);
    const subset = (unit: string[], dom: string[] = []) => ({ ...base, mode: 'subset' as const, tests: [], unit: { lanes: ['unit-1'], files: [...fixed, ...unit], shards: 1 }, dom: { lanes: dom.length ? ['dom-1'] : [], files: dom, shards: dom.length ? 1 : 0 } });
    const many = (n: number, at = 'packages/server') => Array.from({ length: n }, (_, i) => `${at}/t${i}.test.ts`);
    // 170 tree-wide files and 200 affected ones: 1 + 3 lanes, within the limit.
    const fits = lightPlan(subset(many(200)), fixed);
    expect(fits.mode).toBe('subset');
    expect(fits.unit.lanes).toEqual(['unit-1', 'unit-2', 'unit-3', 'unit-4']);
    expect(fits.unit.files).toHaveLength(370);
    // One more lane's worth does not fit: the tree-wide lane and the PR's own tests, the farthest ones left.
    const own = [
      { path: 'packages/server/x.test.ts', why: 'changed' as const, via: 'packages/server/x.test.ts' },
      // Tests that only reach the change (not import it): held to LIGHT_OWN_LANES.
      ...many(170, 'packages/server/near').map((path) => ({ path, why: 'reaches' as const, via: 'packages/server/x.ts' })),
    ];
    const wide = lightPlan(subset(many(260)), fixed, own);
    expect(wide.mode).toBe('smoke');
    expect(wide.reasons[0]).toContain('over the light limit');
    expect(wide.unit.lanes).toEqual(['unit-1', 'unit-2', 'unit-3']);
    expect(wide.unit.files).toContain('packages/server/x.test.ts');
    // The changed test runs outside the budget; 2 lanes of the nearest after it.
    expect(wide.own!.run).toHaveLength(1 + 2 * 80);
    expect(wide.own!.left.map((o) => o.path)).toEqual(own.slice(161).map((o) => o.path));
    // `all`: the same, and the heavy-only jobs are off on every light run, whatever their gate says.
    const all = lightPlan({ ...base, mode: 'all', reasons: ['bun.lock: the lockfile'] }, fixed, own.slice(0, 3));
    expect(all).toMatchObject({ mode: 'smoke', unit: { lanes: ['unit-1', 'unit-2'], shards: 2 }, dom: { lanes: [] } });
    expect(all.gates.filter((d) => ['opencode', 'claude_code_mod'].includes(d.key)).map((d) => d.run)).toEqual([false, false]);
    // A website-only plan keeps the Website job; docs run nothing.
    expect(lightPlan({ ...base, mode: 'site' }, fixed).unit).toEqual(base.unit);
    // The smoke list: the tree-wide tests at the top of tests/, less what Checks runs, the DOM list and the heavy lanes.
    const list = lightSmoke();
    expect(list.length).toBeGreaterThan(20);
    expect(list.every((f) => /^tests\/[^/]+\.test\.tsx?$/.test(f) && !CORE_GUARDS.includes(f) && !domList().includes(f))).toBe(true);
  });

  test("a PR's changed test files always run, outside the extra-lane budget: unit ones in the tree-wide lane, DOM ones in a DOM lane, heavy-lane ones in their lane", () => {
    const fixed = Array.from({ length: 170 }, (_, i) => `tests/wide-${i}.test.ts`);
    const base = run([ch('package.json')]);
    const heavyTest = HEAVY_LANES['heavy-mod']![0]!;
    const domTest = domList()[0]!;
    const changed = [heavyTest, domTest, 'packages/server/a.test.ts', 'apps/pi-extension/b.test.ts'].map((path) => ({ path, why: 'changed' as const, via: path }));
    // Nearer tests than the budget holds come after them; they may be left, the changed ones never are.
    const near = Array.from({ length: 400 }, (_, i) => ({ path: `packages/server/near-${i}.test.ts`, why: 'reaches' as const, via: 'packages/server/x.ts' }));
    const p = lightPlan({ ...base, mode: 'all', reasons: ['package.json: the root manifest'] }, fixed, [...changed, ...near]);
    expect(p.mode).toBe('smoke');
    expect(p.own!.left.filter((o) => o.why === 'changed')).toEqual([]);
    expect(p.unit.files).toEqual(expect.arrayContaining([heavyTest, 'packages/server/a.test.ts', 'apps/pi-extension/b.test.ts']));
    expect(p.unit.lanes).toContain('heavy-mod');
    expect(p.dom.files).toContain(domTest);
    expect(p.dom.lanes).toEqual(['dom-1']);
    // The budget still bounds the rest: the tree-wide lane plus LIGHT_OWN_LANES unit lanes of nearer tests.
    expect(p.unit.lanes.filter((l) => l.startsWith('unit-'))).toHaveLength(1 + LIGHT_OWN_LANES);
    expect(p.own!.left.length).toBeGreaterThan(0);
    // Changed unit tests alone open no lane of their own: they join the tree-wide lane.
    const alone = lightPlan({ ...base, mode: 'all', reasons: ['package.json: the root manifest'] }, fixed, changed.slice(2));
    expect(alone.unit.lanes).toEqual(['unit-1']);
    expect(alone.unit.files).toEqual(expect.arrayContaining(['packages/server/a.test.ts', 'apps/pi-extension/b.test.ts']));
  });

  test('#4876: every test that imports a changed hub file runs, a lane per UNIT_FILES_PER_LANE of them; past LIGHT_DIRECT_LANES lanes they share them', () => {
    const fixed = Array.from({ length: 170 }, (_, i) => `tests/wide-${i}.test.ts`);
    const base = { ...run([ch('packages/server/inbox.ts')]), mode: 'all' as const, reasons: ['the affected tests need 15 lanes'] };
    const importers = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `packages/server/inbox-t${String(i).padStart(4, '0')}.test.ts`, why: 'same folder' as const, via: 'packages/server/inbox.ts' }));
    const unitLanes = (q: ReturnType<typeof lightPlan>) => q.unit.lanes.filter((l) => l.startsWith('unit-')).length;
    // One more importer than a lane holds opens one more lane: none waits, and the lanes stay as full as before.
    for (const n of [250, 320, 321, 400, 401]) {
      const q = lightPlan(base, fixed, importers(n));
      expect(q.own!.left, `${n}`).toEqual([]);
      expect(unitLanes(q), `${n}`).toBe(1 + Math.ceil(n / UNIT_FILES_PER_LANE));
    }
    // Tests that only reach the change fill the room left in those lanes, and open none: the importers took LIGHT_OWN_LANES' lanes.
    const hub = importers(250);
    const p = lightPlan(base, fixed, hub);
    const far = Array.from({ length: 100 }, (_, i) => ({ path: `apps/x/far-${i}.test.ts`, why: 'reaches' as const, via: 'packages/server/inbox.ts' }));
    const withFar = lightPlan(base, fixed, [...hub, ...far]);
    expect(withFar.unit.lanes).toEqual(p.unit.lanes);
    const room = Math.ceil(hub.length / UNIT_FILES_PER_LANE) * UNIT_FILES_PER_LANE - hub.length;
    expect(withFar.own!.left.length).toBe(far.length - room);
    expect(withFar.own!.left.every((o) => o.why === 'reaches')).toBe(true);
    // Far past what LIGHT_DIRECT_LANES lanes hold, in this folder and others: still none waits; the lanes stop at the cap and take more files each.
    const otherFolder = Array.from({ length: 300 }, (_, i) => ({ path: `apps/hook/server/far-${i}.test.ts`, why: 'importer' as const, via: 'packages/server/inbox.ts' }));
    const huge = [...importers(2000), ...otherFolder];
    const q = lightPlan(base, fixed, huge);
    expect(q.own!.left).toEqual([]);
    expect(q.own!.run).toHaveLength(huge.length);
    expect(unitLanes(q)).toBe(1 + LIGHT_DIRECT_LANES);
    expect(q.unit.shards).toBe(1 + LIGHT_DIRECT_LANES);
  });

  test("changed tests of every kind plus more importers than LIGHT_DIRECT_LANES lanes hold, in `all` mode: everything that imports runs and the lanes stay within the cap", () => {
    const fixed = Array.from({ length: 170 }, (_, i) => `tests/wide-${i}.test.ts`);
    const base = { ...run([ch('package.json')]), mode: 'all' as const, reasons: ['package.json: the root manifest'] };
    const heavyTest = HEAVY_LANES['heavy-mod']![0]!;
    const domTest = domList()[0]!;
    const changed = [heavyTest, domTest, 'packages/server/a.test.ts'].map((path) => ({ path, why: 'changed' as const, via: path }));
    const importers = Array.from({ length: 1000 }, (_, i) => ({ path: `packages/server/imp-${i}.test.ts`, why: 'same folder' as const, via: 'packages/server/x.ts' }));
    const reaches = Array.from({ length: 50 }, (_, i) => ({ path: `apps/x/r-${i}.test.ts`, why: 'reaches' as const, via: 'packages/server/x.ts' }));
    const p = lightPlan(base, fixed, [...changed, ...importers, ...reaches]);
    expect(p.unit.files).toEqual(expect.arrayContaining([heavyTest, 'packages/server/a.test.ts']));
    expect(p.dom.files).toContain(domTest);
    // The tree-wide lane, LIGHT_DIRECT_LANES for the importers, the changed DOM test's lane and the changed heavy test's lane.
    expect(p.unit.lanes.filter((l) => l.startsWith('unit-'))).toHaveLength(1 + LIGHT_DIRECT_LANES);
    expect(p.unit.lanes.length + p.dom.lanes.length).toBeLessThanOrEqual(1 + LIGHT_DIRECT_LANES + 1 + 1);
    // Only the tests that merely reach the change wait: every changed test and every importer runs.
    expect(p.own!.left.map((o) => o.why)).toEqual(reaches.map(() => 'reaches'));
  });

  test('a light run says plainly when none of the tests that reach the change ran, and when no browser test runs before merge', () => {
    const fixed = ['tests/wide.test.ts'];
    const reached = Array.from({ length: 500 }, (_, i) => ({ path: `apps/hook/server/t${i}.test.ts`, why: 'reached' as const, via: 'apps/hook/server/index.ts' }));
    const base = { ...run([ch('apps/hook/server/index.ts')]), mode: 'subset' as const, reasons: ['the affected tests need 9 lanes'], tests: reached };
    const none = lightPlan({ ...base, unit: { lanes: Array.from({ length: 9 }, (_, i) => `unit-${i + 1}`), files: reached.map((t) => t.path), shards: 9 } }, fixed, []);
    expect(none.own!.run).toEqual([]);
    expect(none.notes.join('\n')).toContain('none of the 500 test files that reach this change ran');
    expect(none.notes.join('\n')).toContain('bun run ci:affected --print');
    expect(browserNote(['M\tapps/hook/server/index.ts'])).toContain('no browser test runs before merge');
    expect(browserNote(['A\ttests/e2e/inbox-board.spec.ts'])).toContain('heavy.yml --ref <branch>');
    expect(browserNote(['M\tscripts/ci-heavy.ts', 'M\tdocs/x.md'])).toBeNull();
    expect(none.notes.some((n) => n.startsWith('no browser test'))).toBe(true);
  });

  test('a light run whose change the picker cannot tell runs every lane of Test, not the smoke lane', () => {
    const out = join(mkdtempSync(join(tmpdir(), 'ci-unknown-')), 'out');
    writeFileSync(out, '');
    const r = Bun.spawnSync(['bun', 'run', join(repoRoot, 'scripts/ci-affected.ts'), 'plan'], {
      cwd: repoRoot,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', GITHUB_EVENT_NAME: 'workflow_dispatch', CI_TIER: 'light', CI_AFFECTED_AS_IF: 'a;b', GITHUB_OUTPUT: out },
    });
    expect(r.exitCode).toBe(0);
    const outputs = Object.fromEntries(readFileSync(out, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    expect(outputs.mode).toBe('all');
    expect(JSON.parse(outputs.unit_lanes!)).toEqual(laneNames().filter((l) => !l.startsWith('dom-')));
    expect(JSON.parse(outputs.dom_lanes!)).toEqual(laneNames().filter((l) => l.startsWith('dom-')));
    expect(r.stdout.toString()).toContain('more testing, not less');
  });

  test('a PR with the ci:full label, CI_AFFECTED=off or a heavy run is not a light run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-light-'));
    const event = (labels: string[]) => { const f = join(dir, `${labels.join('-') || 'none'}.json`); writeFileSync(f, JSON.stringify({ pull_request: { labels: labels.map((name) => ({ name })) } })); return f; };
    const pr = (labels: string[]) => ({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: event(labels), CI_TIER: 'light' });
    expect(lightRun(pr([]))).toBe(true);
    expect(lightRun(pr(['ci:e2e']))).toBe(true);
    expect(lightRun(pr(['ci:full']))).toBe(false);
    expect(lightRun({ ...pr([]), CI_AFFECTED: 'off' })).toBe(false);
    expect(lightRun({ GITHUB_EVENT_NAME: 'schedule', CI_TIER: 'heavy' })).toBe(false);
    expect(lightRun({ GITHUB_EVENT_NAME: 'push', CI_TIER: 'light' })).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test('a light range still gets every safety valve of the plan', () => {
    // pushChanges only lets the range through; plan() still runs everything on a manifest, a tsconfig or deleted code there.
    expect(run([ch('apps/marketing/package.json', 'M', ['"astro": "6"'], ['"astro": "5"'])]).mode).toBe('all');
    expect(run([ch('apps/marketing/tsconfig.json')]).mode).toBe('all');
    expect(run([ch('apps/marketing/src/lib/x.ts', 'D')]).mode).toBe('all');
  });

  test('the plan job reads with a read-only token, handed only to the live draft read (before any PR code) and to the picker on a push', () => {
    const job = workflow('test.yml').jobs.plan! as Job & { permissions?: Record<string, string> };
    expect(job.permissions).toEqual({ contents: 'read', actions: 'read', 'pull-requests': 'read' });
    const picker = job.steps!.find((s) => s.run?.includes('ci-affected.ts')) as Step & { env?: Record<string, string> };
    expect(picker.env?.GH_TOKEN).toBe("${{ github.event_name == 'push' && github.token || '' }}");
    // The draft read runs first: no checkout, no install script of the PR's has run when it holds the token.
    const draft = job.steps![0] as Step & { id?: string; env?: Record<string, string> };
    expect(draft.id).toBe('draft');
    expect(draft.env?.GH_TOKEN).toBe('${{ github.token }}');
    for (const s of job.steps!) if (s !== picker && s !== draft) expect(JSON.stringify(s), s.name ?? s.run).not.toContain('github.token');
  });
});

// The real graph of this checkout: needs `bun install` and vendor.sh (the Checks job runs both first).
describe('the real graph', () => {
  const generated = existsSync(join(repoRoot, 'apps/pi-extension/generated'));
  const g = buildGraph();

  // Real PRs the light tier must not leave untested (the review of #4854): each light plan has the PR's own
  // test files in its lanes (the DOM-list ones in a DOM lane), within LIGHT_MAX_LANES lanes.
  describe("a light run always runs the PR's own tests", () => {
    const tests = testFiles(g);
    const fixed = lightFixed(lightSmoke(), scannerTests(g, tests));
    const list = new Set(domList());
    const parse = (s: string) => s.trim().split(/\s+/).map((e) => { const [st, path] = e.split(':'); return ch(path!, st); });
    const cases: [string, Change[]][] = [
      ['#4837, board bulk move', parse(`M:apps/inbox/index.css M:docs/agent-guides/inbox-machines.md M:docs/agent-guides/inbox-notifications-and-agents.md M:docs/agent-guides/server-and-storage.md M:packages/core/contract/door.json M:packages/core/inbox-types.ts M:packages/inbox/App.tsx M:packages/inbox/board/BoardCard.tsx M:packages/inbox/board/BoardList.tsx M:packages/inbox/board/BoardPage.tsx A:packages/inbox/board/PhoneBoard.tsx A:packages/inbox/board/boardChanged.test.ts A:packages/inbox/board/boardChanged.ts A:packages/inbox/board/boardSelect.css A:packages/inbox/board/bulkMove.test.ts A:packages/inbox/board/bulkMove.ts A:packages/inbox/board/cardPick.tsx A:packages/inbox/board/useBoardSelect.tsx M:packages/inbox/boardProjectFilter.test.tsx A:packages/inbox/boardSelect.fixtures.tsx A:packages/inbox/boardSelect.test.tsx A:packages/inbox/boardSelectMoves.test.tsx A:packages/inbox/boardSelectPhone.test.tsx A:packages/server/inbox-cards-move.test.ts M:packages/server/inbox-devices.ts M:packages/server/inbox-outbox.test.ts M:packages/server/inbox-outbox.ts M:packages/server/inbox.ts A:packages/shared/inbox/store-cards-move.test.ts M:packages/shared/inbox/store.ts M:tests/dom-test-list.txt A:tests/e2e/inbox-board-bulk-move.spec.ts M:tests/e2e/shard-times.json M:tests/inbox-size-ceilings.json`)],
      ['#4829, attachment approval', parse(`M:apps/hook/hooks/mod/inbox-contract.ts M:apps/hook/hooks/mod/inbox-default-tools.ts M:apps/hook/server/inbox-help.ts M:apps/mobile/contract/schema/wire.schema.json M:docs/agent-guides/inbox-files-and-guides.md M:docs/agent-guides/server-and-storage.md A:packages/core/inbox-attachment-verdict.test.ts M:packages/core/inbox-attachments.ts M:packages/core/inbox-review.ts M:packages/core/inbox-types.ts M:packages/inbox/api.ts A:packages/inbox/attachmentApproval.test.tsx A:packages/inbox/attachmentApprovalSteps.test.tsx A:packages/inbox/components/AttachmentApproval.tsx M:packages/inbox/components/AttachmentPane.tsx M:packages/inbox/components/AttachmentTiles.tsx M:packages/inbox/components/OpenIn.tsx M:packages/inbox/components/RowBadge.tsx M:packages/inbox/components/ViewHead.tsx M:packages/inbox/data/queries/files.ts M:packages/inbox/fileSource.tsx M:packages/inbox/inbox.css M:packages/inbox/markAllRead.ts M:packages/inbox/reaskAll.test.ts A:packages/server/inbox-attachment-approval-route.test.ts A:packages/server/inbox-attachment-approval-wait.test.ts A:packages/server/inbox-attachment-approval.test.ts A:packages/server/inbox-attachment-approval.ts M:packages/server/inbox-attachments.ts M:packages/server/inbox-devices.test.ts A:packages/server/inbox-far-approval.test.ts M:packages/server/inbox-far-read.ts M:packages/server/inbox-far-send.ts M:packages/server/inbox-far-tags.ts M:packages/server/inbox-mcp-far-reply.ts M:packages/server/inbox-mcp.ts M:packages/server/inbox.ts M:packages/shared/inbox/connection.ts M:packages/shared/inbox/store.ts M:packages/ui/components/DecisionControl.tsx M:scripts/inbox-sim.ts M:tests/dom-test-list.txt A:tests/e2e/inbox-attachment-approval.spec.ts M:tests/e2e/shard-times.json M:tests/inbox-size-ceilings.json`)],
      ['a source file and its own test', [ch('packages/inbox/board/bulkMove.ts'), ch('packages/inbox/board/bulkMove.test.ts')]],
      ['the Inbox store alone', [ch('packages/shared/inbox/store.ts')]],
      // The second review's reproduction: a manifest forces `all`, and four changed tests of four kinds all run.
      ['a manifest, a mod test, a DOM test and two unit tests', [ch('package.json'), ch('apps/hook/hooks/mod/inbox.test.ts'), ch('packages/inbox/ack.test.tsx'), ch('packages/server/inbox-outbox.test.ts'), ch('apps/pi-extension/inbox.test.ts')]],
      // Hot files whose tests sit in other folders, or run the CLI: some of them run.
      ['the server entry alone', [ch('apps/hook/server/index.ts')]],
      ['the agent faces alone', [ch('packages/shared/inbox/agent-faces.ts')]],
      // #4876's miss: the Inbox server alone; about 250 tests import it, and the one that broke sorts late.
      ['the Inbox server alone', [ch('packages/server/inbox.ts')]],
    ];
    for (const [name, changes] of cases) {
      test(name, () => {
        const planned = plan(g, { changes, docsOnly: false });
        const mine = ownTests(g, changes, tests, planned.tests);
        const p = lightPlan(planned, fixed, mine);
        // The tree-wide lane, the direct importers' lanes (as many as they fill, up to LIGHT_DIRECT_LANES unit and DOM_SHARDS DOM), a DOM lane for the changed DOM tests, and the heavy lanes of changed tests and importers.
        const direct = mine.filter((o) => DIRECT_OWN.has(o.why));
        const heavy = new Set(Object.values(HEAVY_LANES).flat());
        const filledUnit = Math.ceil(direct.filter((o) => !list.has(o.path) && !heavy.has(o.path)).length / UNIT_FILES_PER_LANE);
        const filledDom = Math.ceil(direct.filter((o) => list.has(o.path)).length / DOM_FILES_PER_LANE);
        const heavyLanes = new Set([...changes.map((c) => c.path), ...direct.map((o) => o.path)].map((f) => Object.entries(HEAVY_LANES).find(([, fs]) => fs.includes(f))?.[0]).filter(Boolean)).size;
        expect(p.unit.lanes.length + p.dom.lanes.length, 'lanes').toBeLessThanOrEqual(1 + Math.max(Math.min(filledUnit, LIGHT_DIRECT_LANES) + Math.min(filledDom, DOM_SHARDS), LIGHT_OWN_LANES) + 1 + heavyLanes);
        expect(p.own?.left.filter((o) => DIRECT_OWN.has(o.why)) ?? [], 'a test that imports a changed file never waits').toEqual([]);
        expect(p.own?.left.filter((o) => o.why === 'changed') ?? [], 'a changed test is never left').toEqual([]);
        const own = changes.filter((c) => /\.test\.tsx?$/.test(c.path) && tests.includes(c.path) && !CORE_GUARDS.includes(c.path)).map((c) => c.path);
        for (const t of own) expect(list.has(t) ? p.dom.files : p.unit.files, t).toContain(t);
        if (name === 'a source file and its own test') expect(own).toEqual(['packages/inbox/board/bulkMove.test.ts']);
        if (name === 'the Inbox store alone') {
          // No test file changed: the tests next to it, those in its folder that import it, run.
          expect(p.unit.files).toContain('packages/shared/inbox/store-cards-move.test.ts');
        }
        if (name.startsWith('#')) expect(own.length, 'the PR has test files of its own').toBeGreaterThan(5);
        if (name.startsWith('a manifest')) expect(own).toHaveLength(4);
        if (name === 'the server entry alone' || name === 'the agent faces alone') expect(p.own!.run.length, 'some of its tests run').toBeGreaterThan(0);
        if (name === 'the agent faces alone') expect(p.own!.run.map((o) => o.path)).toContain('packages/server/inbox-agent-faces.test.ts');
        if (name === 'the Inbox server alone') {
          expect(p.unit.files).toContain('packages/server/inbox-decisions.test.ts');
          expect(p.own!.left.filter((o) => o.via === 'packages/server/inbox.ts'), 'no test that imports it waits').toEqual([]);
          // 50 more importers than today: still none waits, at most one lane per UNIT_FILES_PER_LANE more, and every planned lane runs its share.
          const more = Array.from({ length: 50 }, (_, i) => ({ path: `apps/x/inbox-more-${i}.test.ts`, why: 'importer' as const, via: 'packages/server/inbox.ts' }));
          const q = lightPlan(planned, fixed, [...mine, ...more]);
          expect(q.own!.left.filter((o) => o.via === 'packages/server/inbox.ts'), 'none of N+50 importers waits').toEqual([]);
          expect(q.unit.files).toEqual(expect.arrayContaining(more.map((o) => o.path)));
          expect(q.unit.shards).toBeLessThanOrEqual(p.unit.shards + Math.ceil(more.length / UNIT_FILES_PER_LANE));
          for (const lane of q.unit.lanes) expect(laneRuns(lane, { files: q.unit.files, shards: q.unit.shards }).length, lane).toBeGreaterThan(0);
        }
      });
    }
  });

  test('a change to a source file picks the test files that import it', () => {
    const p = plan(g, { changes: [ch('packages/ui/hooks/useFileBrowser.ts')], docsOnly: false });
    expect(p.mode).toBe('subset');
    expect(p.tests.map((t) => t.path)).toContain('packages/ui/hooks/useFileBrowser.test.tsx');
    expect(p.gates.find((d) => d.key === 'file_browser')!.run).toBe(true);
  });

  test("a light run checks the share portal's lazy parts whenever a file they depend on changes", () => {
    // The portal is built only by the heavy run and deploy; tests/portal-lazy-parts.test.ts is the light run's guard.
    const guard = 'tests/portal-lazy-parts.test.ts';
    const tests = testFiles(g);
    const fixed = lightFixed(lightSmoke(), scannerTests(g, tests));
    const files = ['packages/editor/App.tsx', 'packages/editor/components/AppHeader.tsx', 'packages/ui/components/Viewer.tsx', 'packages/ui/components/DocBadges.tsx',
      'packages/editor/lazyParts.tsx', 'packages/ui/components/viewerLazyParts.tsx', 'apps/portal/vite.config.ts', 'apps/portal/lazyImports.ts', 'apps/portal/check-budgets.ts'];
    for (const f of files) {
      const changes = [ch(f)];
      const planned = plan(g, { changes, docsOnly: false });
      expect(lightPlan(planned, fixed, ownTests(g, changes, tests, planned.tests)).unit.files, f).toContain(guard);
    }
  });

  // #5117 (Skip), #5242 (the first read's address): their PR checks passed and the window tests broke on main.
  describe('a change to the Inbox window runs the window tests on its PR', () => {
    const tests = testFiles(g);
    const fixed = lightFixed(lightSmoke(), scannerTests(g, tests));
    const light = (changes: Change[], docsOnly = false) => {
      const planned = plan(g, { changes, docsOnly });
      return lightPlan(planned, fixed, ownTests(g, changes, tests, planned.tests), windowTests(g, changes, tests));
    };
    const missed = ['packages/inbox/skipNote.test.tsx', 'packages/inbox/wordsOnlyTwoAsks.test.tsx', 'packages/inbox/endedSession.test.tsx', 'packages/inbox/replyFootPhone.test.tsx'];
    for (const f of ['packages/inbox/components/Thread.tsx', 'packages/inbox/api.ts', 'packages/server/inbox.ts', 'packages/ui/components/blocks/QuestionBlock.tsx']) {
      test(f, () => {
        const window = windowTests(g, [ch(f)], tests)!;
        expect(window.tests).toEqual(expect.arrayContaining(missed));
        const p = light([ch(f)]);
        expect(p.dom.files).toEqual(expect.arrayContaining(window.tests));
        expect(p.dom.shards).toBeLessThanOrEqual(LIGHT_DIRECT_LANES);
        if (p.dom.shards < LIGHT_DIRECT_LANES) expect(Math.ceil(p.dom.files.length / p.dom.shards), 'files per lane').toBeLessThanOrEqual(WINDOW_FILES_PER_LANE);
        for (const lane of p.dom.lanes) expect(laneRuns(lane, { files: p.dom.files, shards: p.dom.shards }).length, lane).toBeGreaterThan(0);
      });
    }
    test('a docs-only change, a test-only change or the review app alone runs none of them', () => {
      const window = windowTests(g, [ch('packages/inbox/App.tsx')], tests)!.tests;
      const cases: [Change[], boolean][] = [[[ch('docs/agent-guides/inbox-window.md')], true], [[ch('packages/inbox/skipNote.test.tsx')], false], [[ch('apps/review/index.tsx')], false]];
      for (const [changes, docs] of cases) {
        expect(windowTests(g, changes, tests), changes[0]!.path).toBeNull();
        const p = light(changes, docs);
        // The changed test itself and the tree-scanning ones (fixed) run anyway.
        expect(window.filter((t) => p.dom.files.includes(t) && !fixed.includes(t) && !changes.some((c) => c.path === t)), changes[0]!.path).toEqual([]);
      }
    });
  });

  test.skipIf(!generated)("a change to vendored source reaches Pi's tests through the generated copy", () => {
    const copy = g.files.find((f) => f.startsWith('apps/pi-extension/generated/') && g.graph[f]?.vendored)!;
    const source = g.graph[copy]!.vendored!;
    const p = plan(g, { changes: [ch(source)], docsOnly: false });
    expect(p.tests.some((t) => t.path.startsWith('apps/pi-extension/') && t.via === source), `${source} via ${copy}`).toBe(true);
  });

  test("the drift, parity and source-pin guards run for the file they read by a built path (the reviewer's misses)", () => {
    const cases: [string, string[]][] = [
      ['packages/review-editor/App.tsx', ['packages/review-editor/utils/autoViewedCallSites.test.ts', 'packages/review-editor/utils/codeNavHoverHandoff.test.ts', 'packages/review-editor/utils/decisionDraftGeneration.test.ts']],
      ['packages/shared/inbox/connection.ts', ['apps/hook/hooks/mod/inbox-contract.test.ts']],
      ['packages/shared/plannotator-tool.ts', ['apps/hook/hooks/mod/tool.test.ts']],
      ['packages/system/src/react.ts', ['packages/system/test/browser-safe.test.ts']],
      ['apps/amp-plugin/plannotator.ts', ['tests/data-dir-mirrors.test.ts']],
      ['apps/vscode-extension/src/guides/mcp/relay-script.ts', ['apps/vscode-extension/src/guides/ask/session.test.ts', 'apps/vscode-extension/src/guides/generation.test.ts', 'apps/vscode-extension/src/guides/vscode/asks.test.ts']],
      ['packages/shared/config.ts', ['scripts/install.test.ts']],
      ['packages/t3-code/hook.ts', ['scripts/install.test.ts']],
    ];
    for (const [source, tests] of cases) {
      const p = plan(g, { changes: [ch(source)], docsOnly: false });
      expect(p.mode, source).toBe('subset');
      for (const t of tests) expect(p.tests.map((x) => x.path), `${source} -> ${t}`).toContain(t);
    }
  });

  test('a deleted fixture, command or skill reaches the tests that name it', () => {
    const cases: [string, string][] = [
      ['apps/guides-show/build/fallback-viewer-pin.json', 'apps/guides-show/build/fallback-viewer-pin.test.ts'],
      ['apps/opencode-plugin/commands/plannotator-review.md', 'apps/opencode-plugin/postinstall.test.ts'],
      ['apps/skills/core/plannotator/SKILL.md', 'apps/pi-extension/bundled-skill.test.ts'],
    ];
    for (const [gone, t] of cases) expect(plan(g, { changes: [ch(gone, 'D')], docsOnly: false }).tests.map((x) => x.path), gone).toContain(t);
  });

  test("what a test preload loads runs everything; the smoke runs for the binary entry's own imports", () => {
    expect(preloadClosure(g)).toContain('packages/shared/data-dir.ts');
    expect(plan(g, { changes: [ch('packages/shared/data-dir.ts')], docsOnly: false }).mode).toBe('all');
    const smoke = (path: string) => decideGates('browser-smoke.yml', 'subset', [], [ch(path)], undefined, g)[0]!.run;
    expect(smoke('apps/hook/server/cli.ts')).toBe(true);
    expect(smoke('apps/marketing/src/pages/index.astro')).toBe(false);
  });

  test("no mobile test runs for a wire change, the window's code or the shared UI's (the contract's check is the mobile-contract workflow)", () => {
    // Picked at all: a tree-scanning mobile test would run on every pull request. tests/mobile-flows.test.ts may run
    // (the flows name the window's files it cites), but it reads only the flow files, which only a mobile PR edits.
    // Without apps/pi-extension/generated (no vendor.sh run here), plan() adds every Pi test, which tips a change to a
    // packages/ file over the full-lanes threshold. That fallback is not what this case is about, so then it plans on
    // the same graph marked as vendored; the missing copies' edges reach only Pi's own tests, never tests/mobile-*.
    // A file most of the window's tests import (inbox-types.ts) reaches over the same threshold as the suite grows: the
    // graph also gets as many test files again that nothing imports, so the plan is always the reached subset.
    const unreached = testFiles(g).map((_, i) => `tests/(unreached ${i}).test.ts`);
    const wg: Graph = { ...g, files: [...g.files, ...unreached, ...(generated ? [] : ['apps/pi-extension/generated/(not vendored here)'])] };
    const picks = (path: string) => {
      const p = plan(wg, { changes: [ch(path)], docsOnly: false });
      expect(p.mode, path).toBe('subset');
      return p.tests.filter((t) => t.path.startsWith('tests/mobile-') && t.path !== 'tests/mobile-flows.test.ts').map((t) => t.path);
    };
    for (const changed of ['packages/core/inbox-wire-models.ts', 'packages/core/inbox-types.ts', 'packages/core/inbox-scheduled-types.ts', 'packages/server/inbox-devices.ts', 'packages/core/inbox-delivery-line.ts', 'packages/inbox/api.ts', 'packages/inbox/sharedEvents.ts', 'packages/inbox/components/Thread.tsx', 'packages/ui/components/Viewer.tsx']) {
      expect(picks(changed), changed).toEqual([]);
    }
  });

  test('a site-only PR or push plans the Website job alone: every site test, no lane, no OpenCode 2 package, no mod harness, no UI smoke', () => {
    const site = testFiles(g).filter((f) => f.startsWith('apps/marketing/'));
    expect(site).toContain('apps/marketing/security-build.test.ts');
    for (const path of ['apps/marketing/src/styles/spaces/page.css', 'apps/marketing/src/pages/workspaces/index.astro', 'apps/marketing/public/assets/x.png']) {
      const p = plan(g, { changes: [ch(path)], docsOnly: false });
      expect(p.mode, path).toBe('site');
      expect([...p.unit.lanes, ...p.dom.lanes], path).toEqual([]);
      expect(p.gates.filter((d) => d.run).map((d) => d.key), path).toEqual([]);
      expect(p.site.unit, path).toEqual(expect.arrayContaining([...site, ...CORE_GUARDS]));
      expect(p.site.unit.length, path).toBeLessThan(p.total / 20);
    }
  });

  test('the site and a shared package it imports plan as app code: the ordinary plan, Checks and lanes included', () => {
    const p = plan(g, { changes: [ch('apps/marketing/src/pages/index.astro'), ch('packages/ui/shortcuts/index.ts')], docsOnly: false });
    expect(p.mode).not.toBe('site');
    expect(p.unit.lanes.length).toBeGreaterThan(0);
    expect(p.site).toEqual({ unit: [], dom: [] });
    // As with no site file at all.
    const alone = plan(g, { changes: [ch('packages/ui/shortcuts/index.ts')], docsOnly: false });
    expect([p.mode, p.unit.lanes, p.dom.lanes]).toEqual([alone.mode, alone.unit.lanes, alone.dom.lanes]);
  });

  test('the tree-scanning set includes the guards that read the whole tree', () => {
    const p = plan(g, { changes: [ch('README.md')], docsOnly: false });
    const scanners = p.tests.filter((t) => t.why === 'scanner').map((t) => t.path);
    expect(scanners).toContain('scripts/dom-test-allowlist.test.ts');
    expect(scanners.length).toBeLessThan(p.total / 5);
  });
});
