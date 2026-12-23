/**
 * Guard for the CI tiers (docs/agent-guides/project-and-development.md,
 * "CI tiers"): the light tier on every PR and push to main, the heavy run
 * (heavy.yml) on main every 3 hours, by hand and before a release.
 *
 * Each failure this catches would put a heavy load back on PRs or merges, or
 * leave main or a release without the full suites:
 *  - a heavy suite running on a PR or a push again, keeping a schedule of its
 *    own (a second timer beside heavy.yml), or no longer called by heavy.yml;
 *  - any workflow reading the `ci:e2e` label again;
 *  - heavy.yml losing its 3-hourly run, its head check (skip when main's head
 *    already had a heavy run), its manual trigger, or a concurrency group that
 *    queues instead of cancelling a running heavy run;
 *  - its one check (Heavy CI (all green)) not waiting for every suite, or
 *    running in a scheduled run that skipped, or waiting (with any re-run of
 *    failed jobs) for the hunt for the breaking merge, which must start on
 *    its own when a red heavy run on main ends;
 *  - test.yml's heavy jobs running on a PR or a push, or skipped on a heavy run;
 *  - a release that can attest, release or publish without the heavy gate;
 *  - a Test or Security job running on a draft PR, not starting when it is
 *    marked ready, or skipped on a ready PR or on main; a draft's run not
 *    saying why nothing ran; "a draft" decided from the event's copy of the
 *    PR instead of its live state (a push and "ready" seconds apart once left
 *    a ready PR's lanes skipped), or an unreadable state skipping them.
 * Conditions are checked by evaluating the workflows' own expressions for each
 * event (`evaluate`), not by their spelling.
 */
import { describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HUNT_TITLE } from './ci-heavy';

const repoRoot = resolve(import.meta.dir, '..');
const WF_DIR = join(repoRoot, '.github/workflows');
const GATE = 'Heavy CI (all green)';
/** The suites heavy.yml calls: never on a PR or a push, no timer of their own. */
const CALLED = ['test.yml', 'inbox-e2e.yml', 'browser-smoke.yml', 'windows.yml', 'inbox-pi.yml', 'inbox-claude-code.yml', 'dast.yml', 'inbox-speed.yml'];
const HEAVY_ONLY = CALLED.filter((f) => f !== 'test.yml').concat('e2e-slice.yml');
/** No test run on a PR or a merge (the owner, 2026-12-16): these once ran there and must not again. */
const NO_PR_OR_PUSH = ['test.yml', 'security.yml', 'release.yml', 'mobile-contract.yml'];

type Job = { name?: string; if?: string; needs?: string | string[]; uses?: string; permissions?: Record<string, string>; outputs?: Record<string, string>; steps?: { name?: string; if?: string; run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }[] };
type Workflow = {
  name?: string;
  'run-name'?: string;
  on: {
    pull_request?: { types?: string[]; paths?: string[] } | null;
    push?: { branches?: string[]; tags?: string[] } | null;
    schedule?: { cron: string }[];
    workflow_dispatch?: unknown;
    workflow_call?: unknown;
    workflow_run?: unknown;
  };
  concurrency?: { group: string; 'cancel-in-progress'?: boolean | string };
  jobs: Record<string, Job>;
};

function workflow(file: string): Workflow {
  return Bun.YAML.parse(readFileSync(join(WF_DIR, file), 'utf8')) as Workflow;
}

const needsOf = (job: Job) => (job.needs === undefined ? [] : [job.needs].flat());

/**
 * Evaluates a GitHub Actions expression (`${{ ... }}` or a bare `if:`) for one
 * event, so a test checks what a condition decides, not how it is spelled.
 * Enough of the language for these workflows: `&&`, `||` and `!` return
 * operands as in JavaScript, `==` / `!=` on strings, `contains`, `format`,
 * `cancelled`, `inputs` and `labels.*.name`. Anything else it does not know throws.
 */
type Ctx = { github: Record<string, unknown>; needs?: Record<string, unknown>; steps?: Record<string, unknown>; inputs?: Record<string, unknown> };
function evaluate(expression: string, ctx: Ctx): unknown {
  const whole = expression.trim().match(/^\$\{\{([\s\S]*)\}\}$/);
  if (!whole && expression.includes('${{')) {
    // A string with expressions inside (a concurrency group): each one is replaced by its value.
    return expression.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, inner: string) => String(evaluate(inner, ctx)));
  }
  const body = (whole ? whole[1]! : expression).replace(/\.labels\.\*\.name/g, '.labelNames');
  if (/[^\w\s.'!=&|(),{}\-\[\]:/]/.test(body)) throw new Error(`unsupported expression: ${body}`);
  const contains = (hay: unknown, needle: string) => (Array.isArray(hay) || typeof hay === 'string' ? hay.includes(needle) : false);
  const format = (pattern: string, ...args: unknown[]) => pattern.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
  return new Function('github', 'needs', 'steps', 'inputs', 'contains', 'format', 'cancelled', 'fromJSON', `return (${body});`)(
    ctx.github, ctx.needs ?? {}, ctx.steps ?? {}, ctx.inputs ?? {}, contains, format, () => false, (s: string) => JSON.parse(s),
  );
}

/** The `github` context of a PR event (pull request 7, run 99). */
function prEvent(action: string, { labels = [] as string[], label = undefined as string | undefined, draft = false } = {}) {
  return {
    event_name: 'pull_request',
    run_id: 99,
    // GitHub's `github.event.label.name` is null on an event without a label.
    event: { action, label: { name: label ?? null }, pull_request: { number: 7, draft, labelNames: labels } },
  };
}

/** [event, its contexts, is it a heavy run?] */
const EVENTS: [string, Ctx, boolean][] = [
  ['PR', { github: prEvent('synchronize') }, false],
  ['push to main', { github: { event_name: 'push', run_id: 1, ref: 'refs/heads/main', event: {} } }, false],
  ['heavy run, scheduled', { github: { event_name: 'schedule', run_id: 1, event: {} } }, true],
  ['heavy run, by hand', { github: { event_name: 'workflow_dispatch', run_id: 1, event: {} } }, true],
  ['Test preview by hand', { github: { event_name: 'workflow_dispatch', run_id: 1, event: {} }, inputs: { as_if_changed: 'packages/ui/x.ts' } }, false],
];

describe('CI tiers', () => {
  test('no workflow reads the ci:e2e label any more', () => {
    for (const file of readdirSync(WF_DIR).filter((f) => f.endsWith('.yml'))) {
      const text = readFileSync(join(WF_DIR, file), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
      expect(text, file).not.toMatch(/ci:e2e|labeled/);
    }
  });

  for (const file of NO_PR_OR_PUSH) {
    test(`${file}: a PR or a push to main starts no run; it still runs by hand`, () => {
      const { on } = workflow(file);
      expect(on.pull_request, 'a PR trigger').toBeUndefined();
      expect(on.push?.branches, 'a push to a branch').toBeUndefined();
      expect('workflow_dispatch' in on, 'run by hand').toBe(true);
    });
  }

  for (const file of HEAVY_ONLY) {
    test(`${file}: never on a PR or a push, and no timer of its own (heavy.yml is the timer)`, () => {
      const { on } = workflow(file);
      expect(on.pull_request, 'a PR trigger').toBeUndefined();
      expect(on.push, 'a push trigger').toBeUndefined();
      expect(on.schedule, 'a schedule of its own').toBeUndefined();
      expect('workflow_dispatch' in on, 'run by hand').toBe(true);
    });
  }

  describe('heavy.yml: the heavy run', () => {
    const wf = workflow('heavy.yml');
    const { head, pick, apps, 'heavy-ci': gate, ...suites } = wf.jobs;

    test('runs on main every 3 hours and by hand, never on a PR or a push, and calls every heavy suite', () => {
      expect(wf.on.schedule?.map((s) => s.cron)).toEqual([expect.stringMatching(/^\d+ \*\/3 \* \* \*$/)]);
      expect('workflow_dispatch' in wf.on).toBe(true);
      expect(wf.on.pull_request).toBeUndefined();
      expect(wf.on.push).toBeUndefined();
      expect(Object.values(suites).map((job) => job.uses).sort()).toEqual(CALLED.map((f) => `./.github/workflows/${f}`).sort());
      for (const file of CALLED) expect('workflow_call' in workflow(file).on, file).toBe(true);
    });

    test('a scheduled run queues behind a running one and never cancels it; a manual run has a group of its own', () => {
      expect(wf.concurrency?.['cancel-in-progress']).toBe(false);
      const group = (github: Record<string, unknown>) => evaluate(wf.concurrency!.group, { github });
      expect(group({ event_name: 'schedule', run_id: 1 })).toBe(group({ event_name: 'schedule', run_id: 2 }));
      expect(group({ event_name: 'workflow_dispatch', run_id: 1 })).not.toBe(group({ event_name: 'workflow_dispatch', run_id: 2 }));
      expect(group({ event_name: 'workflow_dispatch', run_id: 1 })).not.toBe(group({ event_name: 'schedule', run_id: 1 }));
    });

    test('a scheduled run whose head check found a heavy run of main\'s head skips every suite and the gate; a manual run runs them', () => {
      expect(head!.if).toBe("github.event_name == 'schedule'");
      expect(head!.steps?.some((step) => step.run?.trim() === 'bun run scripts/ci-e2e-main.ts head')).toBe(true);
      const cases: [string, Record<string, unknown>, Record<string, unknown>, boolean][] = [
        ['scheduled, head not covered', { event_name: 'schedule' }, { head: { outputs: { run: 'true' } } }, true],
        ['scheduled, head already had one', { event_name: 'schedule' }, { head: { outputs: { run: 'false' } } }, false],
        ['scheduled, the lookup failed', { event_name: 'schedule' }, { head: { outputs: {} } }, true],
        ['by hand (no head job)', { event_name: 'workflow_dispatch' }, { head: { outputs: {} } }, true],
      ];
      for (const [name, github, needs, runs] of cases) {
        for (const [id, job] of Object.entries({ ...suites, 'heavy-ci': gate! })) {
          expect(needsOf(job), id).toContain('head');
          expect(Boolean(evaluate(job.if!, { github, needs })), `${name}: ${id}`).toBe(runs);
        }
      }
    });

    test('a partial run (`lanes`) runs only the picked suites, and its check never carries the full run\'s name', () => {
      const dispatch = { event_name: 'workflow_dispatch' };
      const name = (inputs: Record<string, unknown>, github: Record<string, unknown> = dispatch) => evaluate(gate!.name!, { github, inputs });
      expect(name({}, { event_name: 'schedule' })).toBe(GATE);
      expect(name({ lanes: '' })).toBe(GATE);
      expect(name({ lanes: 'Test / Unit tests (unit-4)' })).not.toBe(GATE);
      expect(Boolean(evaluate(pick!.if!, { github: { event_name: 'schedule' } })), 'no pick job in a scheduled run').toBe(false);
      expect(Boolean(evaluate(pick!.if!, { github: dispatch, inputs: { lanes: '' } })), 'nor in a full run by hand').toBe(false);
      expect(Boolean(evaluate(pick!.if!, { github: dispatch, inputs: { lanes: 'Test' } }))).toBe(true);
      const needs = { head: { outputs: {} }, pick: { outputs: { suites: '["test"]' } } };
      for (const [id, job] of Object.entries(suites)) {
        expect(needsOf(job), id).toContain('pick');
        expect(Boolean(evaluate(job.if!, { github: dispatch, needs, inputs: { lanes: 'Test / Unit tests (unit-4)' } })), id).toBe(id === 'test');
        expect(Boolean(evaluate(job.if!, { github: dispatch, needs: { head: { outputs: {} }, pick: { outputs: {} } }, inputs: { lanes: 'x' } })), `${id}, pick failed`).toBe(false);
      }
    });

    test('the apps are built once, whenever a suite can run; a suite handed them builds none of its own, and one run by hand still builds', () => {
      for (const [github, needs, runs] of [
        [{ event_name: 'schedule' }, { head: { outputs: { run: 'true' } } }, true],
        [{ event_name: 'schedule' }, { head: { outputs: { run: 'false' } } }, false],
        [{ event_name: 'workflow_dispatch' }, { head: { outputs: {} }, pick: { outputs: { suites: '["windows"]' } } }, true],
      ] as const) expect(Boolean(evaluate(apps!.if!, { github, needs })), JSON.stringify(needs)).toBe(runs);
      const handed = Object.entries(suites).filter(([, job]) => (job as { with?: Record<string, string> }).with?.apps === 'heavy-apps');
      // Not Test: only its OpenCode 2 job builds the apps, and its plan, Checks and lanes must not wait for them.
      expect(handed.map(([id]) => id).sort()).toEqual(['browser-smoke', 'dast', 'inbox-claude-code', 'inbox-pi', 'inbox-speed']);
      expect(needsOf(suites.test!)).not.toContain('apps');
      for (const [id, job] of handed) {
        expect(needsOf(job), id).toContain('apps');
        const steps = Object.values(workflow(job.uses!.replace('./.github/workflows/', '')).jobs).flatMap((j) => j.steps ?? []);
        const builds = steps.filter((step) => /bun run build:(review|hook)/.test(step.run ?? ''));
        const download = steps.filter((step) => step.uses?.startsWith('actions/download-artifact@') && step.with?.name === '${{ inputs.apps }}');
        expect(download.map((step) => step.if), id).toEqual(['inputs.apps']);
        expect(builds.length, id).toBeGreaterThan(0);
        for (const step of builds) {
          expect(Boolean(evaluate(step.if!, { github: {}, inputs: { apps: 'heavy-apps' } })), `${id}: ${step.name} in a heavy run`).toBe(false);
          expect(Boolean(evaluate(step.if!, { github: {}, inputs: {} })), `${id}: ${step.name} run by hand`).toBe(true);
        }
      }
    });

    test('its one check waits for every suite and gives the verdict', () => {
      expect(evaluate(gate!.name!, { github: { event_name: 'schedule' } })).toBe(GATE);
      expect([...needsOf(gate!)].sort()).toEqual(['head', 'pick', ...Object.keys(suites)].sort());
      expect(gate!.steps?.some((step) => step.run?.trim() === 'bun run scripts/ci-heavy.ts summary')).toBe(true);
      expect(gate!.permissions).toEqual({ contents: 'read', actions: 'read' });
    });

    // Inside the run, the hunt (up to 3 hours) held back the verdict and any re-run of failed jobs by 15 to 181 minutes.
    test('its check never waits for the hunt for the breaking merge: no suite runs it, and it starts when a red heavy run on main ends', () => {
      const hunts = (file: string) => Object.values(workflow(file).jobs).some((job) => job.steps?.some((step) => step.run?.includes('ci-e2e-main.ts blame')));
      for (const file of ['heavy.yml', ...CALLED]) expect(hunts(file), file).toBe(false);
      const blame = workflow('e2e-blame.yml');
      expect(hunts('e2e-blame.yml')).toBe(true);
      expect(blame.on.workflow_run).toEqual({ workflows: [wf.name], types: ['completed'], branches: ['main'] });
      const ended = (run: Record<string, unknown>) =>
        Boolean(evaluate(blame.jobs.blame!.if!, { github: { event_name: 'workflow_run', repository: 'acme/p', event: { workflow_run: { conclusion: 'failure', path: '.github/workflows/heavy.yml', event: 'schedule', head_branch: 'main', head_repository: { full_name: 'acme/p' }, ...run } } } }));
      expect(ended({}), 'a red heavy run on main').toBe(true);
      expect(ended({ event: 'workflow_dispatch' }), 'one started by hand is read by whoever started it').toBe(false);
      for (const [why, run] of [
        ['green', { conclusion: 'success' }],
        ['cancelled', { conclusion: 'cancelled' }],
        ['on a branch', { head_branch: 'feat' }],
        ['from a fork', { head_repository: { full_name: 'fork/p' } }],
        ['another workflow', { path: '.github/workflows/e2e-slice.yml' }],
        ['a push', { event: 'push' }],
      ] as const) expect(ended(run), why).toBe(false);
      // It hunts the attempt that ended, and downloads that attempt's failed specs, even when a re-run is already going.
      const steps = blame.jobs.blame!.steps!;
      const huntStep = steps.find((step) => step.run?.includes('ci-e2e-main.ts hunt'))!;
      expect(evaluate(huntStep.env!.RED_ATTEMPT!, { github: { event: { workflow_run: { run_attempt: 1 } } } })).toBe(1);
      const download = steps.find((step) => step.uses?.startsWith('actions/download-artifact@'))!;
      expect(evaluate(String(download.with!.pattern), { github: {}, steps: { hunt: { outputs: { attempt: '1' } } } })).toBe('e2e-failed-*-1');
      // The red summary tells where the hunt appears by this title.
      expect(evaluate(blame['run-name']!, { github: { event: { workflow_run: { id: 123 } } } })).toBe(`${HUNT_TITLE}123`);
      expect(evaluate(blame['run-name']!, { github: { event: {} }, inputs: { run: '77' } })).toBe(`${HUNT_TITLE}77`);
    });
  });

  describe('test.yml: light on a PR and a push, everything on a heavy run', () => {
    const wf = workflow('test.yml');
    const HEAVY_JOBS = ['site', 'opencode-v2', 'claude-code-mod', 'guides-show', 'portal-budget'];
    const picker = wf.jobs.plan!.steps!.find((step) => step.run?.includes('ci-affected.ts plan'))!;

    test('the heavy jobs run only on a heavy run; Checks, unit and DOM run on every tier; the plan knows the tier', () => {
      const needs = { plan: { outputs: { mode: 'subset', unit_lanes: '["unit-1"]', dom_lanes: '["dom-1"]' } } };
      for (const [name, ctx, heavy] of EVENTS) {
        for (const id of HEAVY_JOBS) expect(Boolean(evaluate(wf.jobs[id]!.if!, { ...ctx, needs })), `${name}: ${id}`).toBe(heavy);
        for (const id of ['checks', 'unit', 'dom']) expect(Boolean(evaluate(wf.jobs[id]!.if!, { ...ctx, needs })), `${name}: ${id}`).toBe(true);
        expect(evaluate(picker.env!.CI_TIER!, ctx), `${name}: CI_TIER`).toBe(heavy ? 'heavy' : 'light');
        // A website-only change builds the site before merge, on every tier.
        expect(Boolean(evaluate(wf.jobs.site!.if!, { ...ctx, needs: { plan: { outputs: { mode: 'site' } } } })), `${name}: site, website-only`).toBe(true);
      }
    });
  });

  describe('a draft PR runs no checks (test.yml and security.yml); marking it ready runs them', () => {
    type Step = NonNullable<Job['steps']>[number] & { id?: string };
    // [workflow, the job that reads the draft state live, the jobs a PR can run]
    const FILES: [string, string, string[]][] = [
      ['test.yml', 'plan', ['checks', 'unit', 'dom', 'site']],
      ['security.yml', 'changes', ['gitleaks', 'semgrep', 'trivy', 'zizmor']],
    ];

    /** What a live draft step writes, run as GitHub runs it (bash -e), with a stand-in `gh` that answers `answer` or fails. */
    function liveDraft(step: Step, answer: string | 'fail'): { output: string; args: string } {
      const dir = mkdtempSync(join(tmpdir(), 'ci-draft-live-'));
      try {
        const out = join(dir, 'output');
        writeFileSync(out, '');
        writeFileSync(join(dir, 'gh'), `#!/usr/bin/env bash\necho "$*" > "${dir}/args"\n${answer === 'fail' ? 'echo "HTTP 403" >&2; exit 1' : `printf '%s\\n' '${answer}'`}\n`);
        chmodSync(join(dir, 'gh'), 0o755);
        const proc = Bun.spawnSync(['bash', '-e', '-c', step.run!], {
          env: { PATH: `${dir}:${process.env.PATH}`, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: join(dir, 'summary'), GH_TOKEN: 'stand-in', REPO: 'acme/widgets', PR_NUMBER: '7' },
        });
        expect(proc.exitCode, `the draft step must never fail (gh answered ${answer})`).toBe(0);
        return { output: readFileSync(out, 'utf8').trim(), args: existsSync(join(dir, 'args')) ? readFileSync(join(dir, 'args'), 'utf8').trim() : '' };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    for (const [file, gateId, jobIds] of FILES) {
      const wf = workflow(file);
      const gate = wf.jobs[gateId]!;
      const steps = gate.steps! as Step[];
      const draftStep = steps.find((step) => step.id === 'draft')!;

      test(`${file}: the draft state is read live from the API, first; anything but "true" (false, an error, garbage) is not a draft`, () => {
        expect(draftStep.if).toBe("github.event_name == 'pull_request' && github.event.action != 'ready_for_review'");
        expect(steps.indexOf(draftStep), "before checkout: none of the PR's code has run").toBe(0);
        expect(gate.permissions?.['pull-requests']).toBe('read');
        expect(liveDraft(draftStep, 'true')).toEqual({ output: 'draft=true', args: 'api repos/acme/widgets/pulls/7 --jq .draft' });
        expect(liveDraft(draftStep, 'false').output).toBe('draft=false');
        expect(liveDraft(draftStep, 'fail').output).toBe('draft=false');
        expect(liveDraft(draftStep, 'null').output).toBe('draft=false');
      });

      test(`${file}: a draft runs nothing past the draft read and says so; a ready PR, main and manual runs run every job`, () => {
        // [name, event, what the API would answer (undefined: no answer), do the jobs run?]
        const cases: [string, Record<string, unknown>, string | undefined, boolean][] = [
          ['draft opened', prEvent('opened', { draft: true }), 'true', false],
          ['push to a draft', prEvent('synchronize', { draft: true }), 'true', false],
          ['draft marked ready', prEvent('ready_for_review'), 'false', true],
          // Marking ready is never read from the API: a stale "still a draft" answer would skip the one run it starts.
          ['draft marked ready, the API still says draft', prEvent('ready_for_review'), 'true', true],
          ['push to a ready PR', prEvent('synchronize'), 'false', true],
          ['PR opened ready', prEvent('opened'), 'false', true],
          // 2026-12-10 (#4858): pushed to a draft, marked ready 3 s later; the push's run (its event still saying draft) cancelled the ready run.
          ['push event says draft, the PR is ready now', prEvent('synchronize', { draft: true }), 'false', true],
          ['event says draft, the live read gave nothing', prEvent('synchronize', { draft: true }), undefined, true],
          ['push to main', { event_name: 'push', run_id: 1, event: {} }, undefined, true],
        ];
        for (const [name, github, live, run] of cases) {
          const reads = Boolean(evaluate(draftStep.if!, { github }));
          const stepCtx = { draft: { outputs: live === undefined || !reads ? {} : { draft: live } } };
          // The gate job's own steps: on a draft only the draft read and its notice run.
          const ran = steps.filter((step) => step.if === undefined || Boolean(evaluate(step.if, { github, steps: stepCtx })));
          if (run) expect(ran.length, `${name}: ${gateId} plans`).toBeGreaterThan(2);
          else expect(ran.map((step) => step.id === 'draft' || /marked ready/.test(step.name ?? '')), `${name}: ${gateId} stops after the draft read`).toEqual(ran.map(() => true));
          // The gate's outputs as the other jobs read them: a planned run that picked every lane.
          const outputs = { mode: 'all', unit_lanes: '["unit-1"]', dom_lanes: '["dom-1"]', semgrep: 'all', trivy: 'true', zizmor: 'true', draft: evaluate(gate.outputs!.draft!, { github, steps: stepCtx }) };
          for (const id of jobIds) {
            if (id === 'site') continue; // runs only on a website-only change; its draft term is checked below
            expect(Boolean(evaluate(wf.jobs[id]!.if!, { github, needs: { [gateId]: { outputs } } })), `${name}: ${id}`).toBe(run);
          }
        }
        if (file === 'test.yml') {
          const site = (draft: string) => Boolean(evaluate(wf.jobs.site!.if!, { github: prEvent('synchronize'), needs: { plan: { outputs: { mode: 'site', draft } } } }));
          expect([site('true'), site('false')]).toEqual([false, true]);
        }
        // The draft's run names why nothing ran.
        const notice = file === 'test.yml' ? steps.find((step) => /marked ready/.test(step.name ?? ''))!.run! : draftStep.run!;
        expect(notice).toMatch(/run when marked ready/);
        expect(notice).toContain('GITHUB_STEP_SUMMARY');
      });
    }
  });

  test('every called workflow gets from its caller every permission its jobs ask for (else GitHub rejects the run before it starts)', () => {
    type Perms = Record<string, string> | string | undefined;
    const RANK: Record<string, number> = { none: 0, read: 1, write: 2 };
    /** A permission block as scope -> level; `read-all` / `write-all` cover every scope. */
    const level = (perms: Perms, scope: string) =>
      typeof perms === 'string' ? (perms === 'write-all' ? 2 : perms === 'read-all' ? 1 : 0) : RANK[perms?.[scope] ?? 'none']!;
    const scopes = (perms: Perms) => (typeof perms === 'object' && perms ? Object.keys(perms) : []);
    let calls = 0;
    for (const file of readdirSync(WF_DIR).filter((f) => f.endsWith('.yml'))) {
      const caller = Bun.YAML.parse(readFileSync(join(WF_DIR, file), 'utf8')) as Workflow & { permissions?: Perms };
      for (const [id, job] of Object.entries(caller.jobs)) {
        const called = job.uses?.match(/^\.\/\.github\/workflows\/(.+\.yml)$/)?.[1];
        if (!called) continue;
        calls++;
        const granted = (job as { permissions?: Perms }).permissions ?? caller.permissions;
        const target = Bun.YAML.parse(readFileSync(join(WF_DIR, called), 'utf8')) as Workflow & { permissions?: Perms };
        for (const [calledId, calledJob] of Object.entries(target.jobs)) {
          const asked = (calledJob as { permissions?: Perms }).permissions ?? target.permissions;
          for (const scope of scopes(asked)) {
            expect(level(granted, scope), `${file} job ${id} -> ${called} job ${calledId}: ${scope}`).toBeGreaterThanOrEqual(level(asked, scope));
          }
        }
      }
    }
    expect(calls, 'heavy.yml calls its suites').toBeGreaterThanOrEqual(CALLED.length);
  });

  test('no workflow decides on the event payload\'s draft flag (the event\'s copy of a PR can be stale)', () => {
    for (const file of readdirSync(WF_DIR).filter((f) => f.endsWith('.yml'))) {
      const code = readFileSync(join(WF_DIR, file), 'utf8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
      expect(code, file).not.toContain('pull_request.draft');
    }
  });

  test('release.yml: nothing is attested, released or published without a green heavy run on the tagged commit', () => {
    const { jobs } = workflow('release.yml');
    const gate = jobs['heavy-gate']!;
    expect(gate.if).toBe(jobs['release-eligibility']!.if);
    expect(gate.steps?.some((step) => step.run?.trim() === 'bun run scripts/ci-heavy.ts gate')).toBe(true);
    expect(gate.permissions).toEqual({ contents: 'read', actions: 'read' });
    const checkout = gate.steps?.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['fetch-depth'], 'the test-only fix rule diffs the tag against an earlier commit: it needs main\'s history').toBe(0);
    for (const id of ['attest', 'npm-publish']) expect(needsOf(jobs[id]!), id).toContain('heavy-gate');
    expect(needsOf(jobs.release!)).toContain('attest');
  });

  /**
   * Which jobs of release.yml run, by GitHub's rules: a job whose `if` calls no
   * status function runs only when every job before it, all the way up, has
   * succeeded; one that calls one (`!cancelled()`) is judged by its `if` alone.
   * `fails` are the jobs that fail when they run; `signing` is whether the
   * Apple secrets are set (build's macos-signing output).
   */
  function releaseRun(github: Record<string, unknown>, fails: string[] = [], signing = false): Record<string, string> {
    const { jobs } = workflow('release.yml');
    const result: Record<string, string> = {};
    const ancestors = (id: string): string[] => needsOf(jobs[id]!).flatMap((n) => [n, ...ancestors(n)]);
    const settle = (id: string): string => {
      if (result[id]) return result[id]!;
      for (const n of needsOf(jobs[id]!)) settle(n);
      const cond = (jobs[id]!.if ?? 'true')
        .replace(/startsWith\(github\.ref, '([^']+)'\)/g, (_, prefix: string) => String(String(github.ref).startsWith(prefix)))
        .replace(/needs\.([\w-]+)\./g, "needs['$1'].")
        .replace(/\.outputs\.([\w-]+)/g, ".outputs['$1']");
      const outputs = { build: { 'macos-signing': String(signing) } } as Record<string, Record<string, string>>;
      const needs = Object.fromEntries(needsOf(jobs[id]!).map((n) => [n, { result: result[n], outputs: outputs[n] ?? {} }]));
      const ok = /\b(always|cancelled|success|failure)\(/.test(cond) || ancestors(id).every((a) => result[a] === 'success');
      return (result[id] = !(ok && evaluate(cond, { github, needs })) ? 'skipped' : fails.includes(id) ? 'failure' : 'success');
    };
    for (const id of Object.keys(jobs)) settle(id);
    return result;
  }
  const TAG = { event_name: 'push', ref: 'refs/tags/v1.2.3', event: {} };
  const DRY = { event_name: 'workflow_dispatch', ref: 'refs/heads/main', event: { inputs: { 'dry-run': 'true' } } };
  const PUBLISH = ['attest', 'release', 'npm-publish'];

  test('release.yml: on a tag the test job starts after heavy-gate, so its reuse check sees the heavy run the gate waited for', () => {
    const { jobs } = workflow('release.yml');
    expect(needsOf(jobs.test!)).toContain('heavy-gate');
    for (const signing of [false, true]) {
      const run = releaseRun(TAG, [], signing);
      for (const id of Object.keys(jobs)) expect(run[id], `${id}, signing ${signing}`).toBe('success');
    }
  });

  test('release.yml: a failed or skipped job before them never lets a release or a publish run', () => {
    const { jobs } = workflow('release.yml');
    expect(releaseRun(TAG, ['heavy-gate']).test).toBe('skipped');
    for (const id of Object.keys(jobs).filter((j) => !PUBLISH.includes(j))) {
      const run = releaseRun(TAG, [id], true);
      for (const out of ['release', 'npm-publish']) expect(run[out], `${id} failed, ${out}`).toBe('skipped');
    }
  });

  // sign-macos replaces the binaries artifact with signed bytes: a job that read
  // it first would checksum, attest or ship the unsigned ones.
  test('release.yml: every job that reads the binaries artifact runs after sign-macos', () => {
    const { jobs } = workflow('release.yml');
    const after = (id: string): boolean => needsOf(jobs[id]!).some((n) => n === 'sign-macos' || after(n));
    const readers = Object.keys(jobs).filter((id) => id !== 'sign-macos' && jobs[id]!.steps?.some((step) => step.uses?.startsWith('actions/download-artifact@') && step.with?.name === 'binaries'));
    expect(readers.length).toBeGreaterThanOrEqual(5);
    for (const id of readers) expect(after(id), id).toBe(true);
  });

  test('release.yml: a dry run (heavy-gate skipped) still tests, builds, smokes and packs, and publishes nothing', () => {
    for (const signing of [false, true]) {
      const run = releaseRun(DRY, [], signing);
      expect(run['heavy-gate']).toBe('skipped');
      expect(run['sign-macos']).toBe('success');
      for (const id of ['test', 'build', 'smoke-binaries', 'pi-extension-ai-runtime-windows', 'install-script-smoke', 'npm-package', 'release-security']) expect(run[id], id).toBe('success');
      for (const id of [...PUBLISH, 'viewer-pin-live', 'release-eligibility']) expect(run[id], id).toBe('skipped');
    }
  });
});
