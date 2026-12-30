/**
 * The owner's rule that CI never holds up a merge or a website change. Each
 * failure here means CI would bottleneck the work again:
 *  (a) a workflow other than the deploys and the two report-only looks runs on a pull request or on a push to a branch;
 *  (d) the look at main (main-look.yml) or the look at a fork's PR (fork-look.yml) could hold anything up;
 *  (b) the website's deploy waits for a full test run;
 *  (c) a manual deploy of the website is not possible.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const RULE = [
  'The owner, 2026-12-16: "If there\'s no merge conflicts, merge and we\'ll test pre-release." and "We have to make sure this never bottlenecks us again."',
  'No test or scan runs on a pull request or a merge to main, but exactly two report-only looks that nothing waits for: one after a merge to main (main-look.yml) and one on a pull request from a fork (fork-look.yml). The full suite runs on main every 3 hours (heavy.yml) and before a release.',
  'A website change publishes in minutes after the site\'s own checks (deploy.yml, site-lane).',
].join(' ');

const WF_DIR = join(resolve(import.meta.dir, '..'), '.github/workflows');
/** The deploy workflows: they publish, they do not test, so they may start on a push. */
const DEPLOYS = ['deploy.yml', 'guides-show-deploy.yml'];
/** The two report-only looks (scripts/main-look.ts), held to their shape by (d). */
const LOOKS = ['main-look.yml', 'fork-look.yml'];

type Step = { id?: string; if?: string; name?: string; run?: string; uses?: string; env?: Record<string, string>; 'continue-on-error'?: boolean };
type Job = { if?: string; needs?: string | string[]; 'runs-on'?: string; 'timeout-minutes'?: number; permissions?: Record<string, string>; steps?: Step[] };
type Workflow = { on: unknown; jobs: Record<string, Job>; permissions?: Record<string, string>; concurrency?: { 'cancel-in-progress'?: boolean } };
const read = (file: string) => Bun.YAML.parse(readFileSync(join(WF_DIR, file), 'utf8')) as Workflow;
const triggers = (on: unknown): Record<string, unknown> =>
  typeof on === 'string' ? { [on]: null } : Array.isArray(on) ? Object.fromEntries(on.map((k) => [k, null])) : ((on ?? {}) as Record<string, unknown>);

describe('CI never bottlenecks a merge or a website change', () => {
  test('(a) no workflow but the deploys starts on a pull request or a push to a branch', () => {
    const found: string[] = [];
    for (const file of readdirSync(WF_DIR).filter((f) => /\.ya?ml$/.test(f) && !DEPLOYS.includes(f) && !LOOKS.includes(f))) {
      const on = triggers(read(file).on);
      for (const key of ['pull_request', 'pull_request_target', 'merge_group']) if (key in on) found.push(`${file}: ${key}`);
      if ('push' in on) {
        const push = (on.push ?? {}) as { tags?: unknown; branches?: unknown; paths?: unknown };
        if (!push.tags || push.branches || push.paths) found.push(`${file}: push to a branch (only a tag push, for a release, is allowed)`);
      }
    }
    expect(found, `${RULE}\nInstead: give the workflow workflow_dispatch (anyone runs it by hand: gh workflow run <file> --ref <branch>) and, for the full suite, workflow_call from heavy.yml.`).toEqual([]);
  });

  const deploy = read('deploy.yml');
  const on = triggers(deploy.on);
  const lane = deploy.jobs['site-lane']!;

  test('(b) a push to the website publishes after the site lane alone, never after a full test run', () => {
    const why = `${RULE}\nInstead: keep the site lane (deploy.yml site-lane, scripts/site-lane.ts) on a push to apps/marketing/, needing no other job, judging the push's own change, and deploy-marketing taking its result.`;
    expect((on.push as { paths?: string[] } | undefined)?.paths ?? [], why).toContain('apps/marketing/**');
    expect(lane.needs, why).toBeUndefined();
    expect(lane.if ?? '', why).toContain("github.event_name == 'push'");
    expect(lane.steps?.find((s) => s.id === 'range')?.env?.PUSH_BEFORE, why).toBe('${{ github.event.before }}');
    expect((deploy.jobs['deploy-marketing']!.if ?? '').replace(/\s+/g, ' '), why).toContain("needs.site-lane.result == 'success' && needs.site-lane.outputs.publish == 'true'");
  });

  test('(c) the website can be deployed by hand in minutes, with no test run to wait for', () => {
    const why = `${RULE}\nInstead: keep workflow_dispatch on deploy.yml, the site lane running for target marketing, and the Test check skipped for it.`;
    expect('workflow_dispatch' in on, why).toBe(true);
    expect(lane.if ?? '', why).toContain("github.event_name == 'workflow_dispatch' && inputs.target == 'marketing'");
    const gate = deploy.jobs['detect-changes']!.steps!.find((s) => /Manual run needs/.test((s as { name?: string }).name ?? ''));
    expect(gate?.if ?? '', why).toContain("inputs.target != 'marketing'");
  });

  test('(d) the two looks are report only: one job each, a fixed trigger, nothing waits for them, and they wait for nothing', () => {
    const why = `${RULE}\nInstead: keep main-look.yml to one job on a push to main, and fork-look.yml to one job that only a fork's pull request starts, both on GitHub's runners, at most 10 minutes, never failing their job, reading only (no comments: they would notify people and could blame the wrong one); no other workflow or release script may read them.`;
    const shape = (file: string) => {
      const wf = read(file);
      const jobs = Object.values(wf.jobs);
      const job = jobs[0]!;
      const text = readFileSync(join(WF_DIR, file), 'utf8');
      return {
        jobs: jobs.length, needs: job.needs ?? null, runsOn: job['runs-on'], short: (job['timeout-minutes'] ?? 99) <= 10,
        look: job.steps?.find((s) => /scripts\/main-look\.ts run/.test(s.run ?? ''))?.['continue-on-error'] ?? false,
        secrets: /\bsecrets\.|\bvars\./.test(text), cancels: wf.concurrency?.['cancel-in-progress'],
        perms: { ...wf.permissions, ...job.permissions },
      };
    };
    expect(triggers(read('main-look.yml').on), why).toEqual({ push: { branches: ['main'] } });
    expect(shape('main-look.yml'), why).toEqual({
      jobs: 1, needs: null, runsOn: 'ubuntu-24.04', short: true, look: true, secrets: false, cancels: false,
      perms: { contents: 'read', actions: 'read' },
    });
    const fork = read('fork-look.yml');
    expect(triggers(fork.on), why).toEqual({ pull_request: null });
    expect(Object.values(fork.jobs)[0]!.if, why).toBe('github.event.pull_request.head.repo.fork == true');
    expect(shape('fork-look.yml'), why).toMatchObject({ jobs: 1, needs: null, runsOn: 'ubuntu-24.04', short: true, look: true, secrets: false, perms: { contents: 'read' } });
    const readers = [...readdirSync(WF_DIR).filter((f) => !LOOKS.includes(f)).map((f) => join(WF_DIR, f)),
      ...['ci-heavy.ts', 'release-gate-rerun.ts', 'ci-e2e-main.ts'].map((f) => join(import.meta.dir, f))]
      .filter((f) => /main-look|fork-look|Main look|Fork look/.test(readFileSync(f, 'utf8')));
    expect(readers, why).toEqual([]);
  });
});
