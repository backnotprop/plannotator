/**
 * Guard for the CI tiers (docs/agent-guides/project-and-development.md,
 * "CI tiers").
 *
 * Each failure this catches would let a PR skip a heavy suite its change
 * touches, start one again on every label, or leave main without its runs:
 *  - a heavy workflow that waits for a label, reruns on a label, or still has
 *    a `Full CI (all green)` gate (no merge script reads it any more);
 *  - a heavy workflow with no path rule on a PR (it would run on every PR) or
 *    one that does not run when its own workflow file changes;
 *  - a heavy workflow running again after every merge to main, or losing the
 *    nightly and manual runs that cover main and that a release dispatches
 *    before its tag;
 *  - the fast tier rerunning (and cancelling itself) on every label change;
 *  - the full browser suite (inbox-e2e.yml) running on a PR without its label,
 *    losing its two-hourly run on main, its head check or its blame job, or a
 *    PR's `ci:e2e` run not being held to its gate, or a run going on after
 *    the label is removed (or starting when any label is removed);
 *  - the browser smoke no longer starting on a PR (its gate job decides);
 *  - during the draft-lanes trial, Test's unit and DOM lanes running on a
 *    draft, not starting when it is marked ready, or skipped on a ready PR,
 *    on main or on a manual run.
 * The label and draft rules are checked by evaluating the workflows' own
 * conditions for each event (`evaluate`), not by their spelling.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repoRoot = resolve(import.meta.dir, '..');
const GATE = 'Full CI (all green)';
const HEAVY = ['windows.yml', 'release.yml', 'inbox-pi.yml', 'inbox-claude-code.yml', 'relay.yml'];
const FAST = ['test.yml', 'security.yml', 'browser-smoke.yml', 'e2e-slice.yml'];
/** The full browser suite: on main every two hours, on a PR only with one of these labels. */
const E2E = 'inbox-e2e.yml';
const E2E_LABELS = ['ci:e2e', 'ci:e2e-all'];
/** Heavy workflows that cover main nightly; release.yml runs on its tags instead. */
const NIGHTLY = HEAVY.filter((file) => file !== 'release.yml');

type Job = { name?: string; if?: string; needs?: string | string[]; steps?: { run?: string }[] };
type Workflow = {
  on: {
    pull_request?: { types?: string[]; paths?: string[] };
    push?: { branches?: string[] } | null;
    schedule?: { cron: string }[];
    workflow_dispatch?: unknown;
  };
  concurrency?: { group: string };
  jobs: Record<string, Job>;
};

function workflow(file: string): Workflow {
  return Bun.YAML.parse(readFileSync(join(repoRoot, '.github/workflows', file), 'utf8')) as Workflow;
}

const needsOf = (job: Job) => (job.needs === undefined ? [] : [job.needs].flat());

/**
 * Evaluates a GitHub Actions expression (`${{ ... }}` or a bare `if:`) for one
 * event, so a test checks what a condition decides, not how it is spelled.
 * Enough of the language for these workflows: `&&`, `||` and `!` return
 * operands as in JavaScript, `==` / `!=` on strings, `contains`, `format`,
 * `cancelled`, and `labels.*.name`. Anything else it does not know throws.
 */
type Ctx = { github: Record<string, unknown>; needs?: Record<string, unknown>; steps?: Record<string, unknown> };
function evaluate(expression: string, ctx: Ctx): unknown {
  const whole = expression.trim().match(/^\$\{\{([\s\S]*)\}\}$/);
  if (!whole && expression.includes('${{')) {
    // A string with expressions inside (a concurrency group): each one is replaced by its value.
    return expression.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, inner: string) => String(evaluate(inner, ctx)));
  }
  const body = (whole ? whole[1]! : expression).replace(/\.labels\.\*\.name/g, '.labelNames');
  if (/[^\w\s.'!=&|(),{}\-\[\]:]/.test(body)) throw new Error(`unsupported expression: ${body}`);
  const contains = (hay: unknown, needle: string) => (Array.isArray(hay) || typeof hay === 'string' ? hay.includes(needle) : false);
  const format = (pattern: string, ...args: unknown[]) => pattern.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]));
  return new Function('github', 'needs', 'steps', 'contains', 'format', 'cancelled', `return (${body});`)(
    ctx.github, ctx.needs ?? {}, ctx.steps ?? {}, contains, format, () => false,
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

describe('CI tiers', () => {
  for (const file of HEAVY) {
    test(`${file}: runs on a PR when its paths change, with no label and no gate job`, () => {
      const wf = workflow(file);
      expect(wf.on.pull_request).toBeDefined();
      expect(wf.on.pull_request?.types ?? [], 'rerun by a label').not.toContain('labeled');
      expect(Object.values(wf.jobs).map((job) => job.name)).not.toContain(GATE);
      expect(JSON.stringify(wf.jobs)).not.toContain('ci:full');
      // Path rules: the workflow's own list, or (windows.yml) a gate job every other job needs.
      const paths = wf.on.pull_request?.paths;
      if (paths) expect(paths).toContain(`.github/workflows/${file}`);
      else {
        expect(wf.jobs.gate, `${file}: a path gate`).toBeDefined();
        for (const [id, job] of Object.entries(wf.jobs)) if (id !== 'gate') expect(needsOf(job), `${file}: ${id}`).toContain('gate');
      }
    });
  }

  for (const file of HEAVY) {
    test(`${file}: not run by a push to main`, () => {
      expect(workflow(file).on.push?.branches ?? []).not.toContain('main');
    });
  }

  for (const file of NIGHTLY) {
    test(`${file}: runs on main nightly and by hand`, () => {
      const { on } = workflow(file);
      expect(on.schedule?.length).toBe(1);
      expect('workflow_dispatch' in on).toBe(true);
    });
  }

  for (const file of FAST) {
    test(`${file}: fast tier, not rerun by a label and no gate`, () => {
      const wf = workflow(file);
      expect(wf.on.pull_request).toBeDefined();
      expect(wf.on.pull_request?.types ?? []).not.toContain('labeled');
      expect(Object.values(wf.jobs).map((job) => job.name)).not.toContain(GATE);
    });
  }

  describe(`${E2E}: the full browser suite`, () => {
    const wf = workflow(E2E);
    const labelChecks = E2E_LABELS.map((label) => `contains(github.event.pull_request.labels.*.name, '${label}')`);

    test('runs on a PR only with ci:e2e or ci:e2e-all, never for ci:full, and its gate needs every PR job', () => {
      expect(wf.on.pull_request?.types).toContain('labeled');
      const { 'full-ci': gate, head, blame, ...prJobs } = wf.jobs;
      expect(head && blame).toBeTruthy();
      expect(gate?.name).toBe(GATE);
      expect(gate!.if).toContain('!cancelled()');
      for (const check of labelChecks) expect(gate!.if).toContain(check);
      expect([...needsOf(gate!)].sort()).toEqual(Object.keys(prJobs).sort());
      for (const id of ['build', 'plan']) {
        const cond = wf.jobs[id]!.if ?? '';
        for (const check of labelChecks) expect(cond, id).toContain(check);
        expect(cond, id).not.toContain('ci:full');
      }
    });

    test('a push or a label event starts the suite only on a labelled PR; removing the label cancels the run in progress', () => {
      expect(wf.on.pull_request?.types).toEqual(expect.arrayContaining(['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled']));
      // [event, the PR's group (so it cancels the PR's run in progress) or a group of its own, the suite starts]
      const cases: [string, ReturnType<typeof prEvent>, 'pr' | 'own', boolean][] = [
        ['push, no label', prEvent('synchronize'), 'pr', false],
        ['push, draft with the label', prEvent('synchronize', { labels: ['ci:e2e'], draft: true }), 'pr', true],
        ['ci:e2e added', prEvent('labeled', { label: 'ci:e2e', labels: ['ci:e2e'] }), 'pr', true],
        ['ci:e2e-all added', prEvent('labeled', { label: 'ci:e2e-all', labels: ['ci:e2e-all'] }), 'pr', true],
        ['push to a labelled PR', prEvent('synchronize', { labels: ['ci:e2e'] }), 'pr', true],
        ['ci:e2e removed', prEvent('unlabeled', { label: 'ci:e2e', labels: [] }), 'pr', false],
        ['ci:e2e removed, ci:e2e-all stays', prEvent('unlabeled', { label: 'ci:e2e', labels: ['ci:e2e-all'] }), 'own', false],
        ['another label added to a labelled PR', prEvent('labeled', { label: 'ci:full', labels: ['ci:e2e', 'ci:full'] }), 'own', false],
        ['another label removed from a labelled PR', prEvent('unlabeled', { label: 'ci:full', labels: ['ci:e2e'] }), 'own', false],
      ];
      for (const [name, github, group, starts] of cases) {
        expect(evaluate(wf.concurrency!.group, { github }), name).toBe(group === 'pr' ? 'inbox-e2e-pr-7' : 'inbox-e2e-run-99');
        for (const id of ['build', 'plan', 'full-ci']) expect(Boolean(evaluate(wf.jobs[id]!.if!, { github })), `${name}: ${id}`).toBe(starts);
      }
      // Main: a scheduled run whose head check found no full run yet, and a manual run, start it.
      const needs = { head: { outputs: { run: 'true' } } };
      for (const id of ['build', 'plan']) {
        expect(Boolean(evaluate(wf.jobs[id]!.if!, { github: { event_name: 'schedule', run_id: 1, event: {} }, needs })), id).toBe(true);
        expect(Boolean(evaluate(wf.jobs[id]!.if!, { github: { event_name: 'workflow_dispatch', run_id: 1, event: {} }, needs: { head: { outputs: {} } } })), id).toBe(true);
      }
    });

    test('runs on main every two hours, only when the head job finds no full run of main\'s head, and by hand', () => {
      expect(wf.on.push?.branches ?? []).not.toContain('main');
      expect(wf.on.schedule?.map((s) => s.cron)).toEqual([expect.stringMatching(/^\d+ \*\/2 \* \* \*$/)]);
      expect('workflow_dispatch' in wf.on).toBe(true);
      expect(wf.jobs.head!.if).toBe("github.event_name == 'schedule'");
      expect(wf.jobs.head!.steps?.some((step) => step.run?.trim() === 'bun run scripts/ci-e2e-main.ts head')).toBe(true);
      for (const id of ['build', 'plan']) {
        expect(needsOf(wf.jobs[id]!), id).toEqual(['head']);
        expect(wf.jobs[id]!.if, id).toContain("github.event_name == 'schedule' && needs.head.outputs.run != 'false'");
        expect(wf.jobs[id]!.if, id).toContain("github.event_name == 'workflow_dispatch'");
      }
    });

    test('a red run on main, and only there, runs the blame job', () => {
      const blame = wf.jobs.blame!;
      expect(needsOf(blame)).toContain('inbox-window-e2e');
      expect(blame.if).toContain("needs.inbox-window-e2e.result == 'failure'");
      expect(blame.if).toContain("github.ref == 'refs/heads/main'");
      expect(blame.if).toContain("github.event_name != 'pull_request'");
      expect(blame.steps?.some((step) => step.run?.trim() === 'bun run scripts/ci-e2e-main.ts blame')).toBe(true);
    });
  });

  describe('test.yml: the draft-lanes trial (DRAFT-LANES TRIAL in the plan job)', () => {
    const wf = workflow('test.yml') as Workflow & { jobs: Record<string, Job & { outputs?: Record<string, string>; steps?: { name?: string; if?: string; run?: string }[] }> };
    const steps = { plan: { outputs: { unit_lanes: '["unit-1","heavy-mod"]', dom_lanes: '["dom-1"]', mode: 'all' } } };
    /** Does the unit / dom job start for this event? Through the plan job's outputs, as on GitHub. */
    function lanesStart(github: Record<string, unknown>) {
      const outputs = Object.fromEntries(Object.entries(wf.jobs.plan!.outputs!).map(([key, value]) => [key, evaluate(value, { github, steps })]));
      return ['unit', 'dom'].map((id) => Boolean(evaluate(wf.jobs[id]!.if!, { github, needs: { plan: { outputs } } })));
    }

    test('a draft runs the plan and Checks; marking it ready starts the unit and DOM lanes; a ready PR, main and manual runs run them', () => {
      expect(wf.on.pull_request?.types).toEqual(['opened', 'synchronize', 'reopened', 'ready_for_review']);
      const cases: [string, Record<string, unknown>, boolean][] = [
        ['draft opened', prEvent('opened', { draft: true }), false],
        ['push to a draft', prEvent('synchronize', { draft: true }), false],
        ['push to a draft with ci:e2e', prEvent('synchronize', { draft: true, labels: ['ci:e2e'] }), false],
        ['draft marked ready', prEvent('ready_for_review'), true],
        ['push to a ready PR', prEvent('synchronize'), true],
        ['PR opened ready', prEvent('opened'), true],
        ['push to main', { event_name: 'push', run_id: 1, event: {} }, true],
        ['manual run', { event_name: 'workflow_dispatch', run_id: 1, event: {} }, true],
      ];
      for (const [name, github, start] of cases) {
        expect(lanesStart(github), name).toEqual([start, start]);
        const checks = wf.jobs.checks!.if!;
        expect(Boolean(evaluate(checks, { github, needs: { plan: { outputs: { mode: 'all' } } } })), `${name}: checks`).toBe(true);
        const notice = wf.jobs.plan!.steps!.find((step) => step.name?.startsWith('Draft PR'))!;
        expect(Boolean(evaluate(notice.if!, { github })), `${name}: the draft notice`).toBe(!start);
      }
    });
  });

  test('browser-smoke.yml starts on every PR to main; its gate job picks whether the smoke runs', () => {
    const { on, jobs } = workflow('browser-smoke.yml');
    expect(on.pull_request).toBeDefined();
    expect(on.pull_request?.paths).toBeUndefined();
    expect(needsOf(jobs.smoke!)).toEqual(['gate']);
  });
});
