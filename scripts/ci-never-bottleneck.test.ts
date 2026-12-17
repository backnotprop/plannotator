/**
 * The owner's rule that CI never holds up a merge or a website change. Each
 * failure here means CI would bottleneck the work again:
 *  (a) a workflow other than the deploys runs on a pull request or on a push to a branch;
 *  (b) the website's deploy waits for a full test run;
 *  (c) a manual deploy of the website is not possible.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const RULE = [
  'The owner, 2026-12-16: "If there\'s no merge conflicts, merge and we\'ll test pre-release." and "We have to make sure this never bottlenecks us again."',
  'No test or scan runs on a pull request or a merge to main. The full suite runs on main every 3 hours (heavy.yml) and before a release.',
  'A website change publishes in minutes after the site\'s own checks (deploy.yml, site-lane).',
].join(' ');

const WF_DIR = join(resolve(import.meta.dir, '..'), '.github/workflows');
/** The deploy workflows: they publish, they do not test, so they may start on a push. */
const DEPLOYS = ['deploy.yml', 'guides-show-deploy.yml'];

type Job = { if?: string; needs?: string | string[]; steps?: { id?: string; if?: string; env?: Record<string, string> }[] };
type Workflow = { on: unknown; jobs: Record<string, Job> };
const read = (file: string) => Bun.YAML.parse(readFileSync(join(WF_DIR, file), 'utf8')) as Workflow;
const triggers = (on: unknown): Record<string, unknown> =>
  typeof on === 'string' ? { [on]: null } : Array.isArray(on) ? Object.fromEntries(on.map((k) => [k, null])) : ((on ?? {}) as Record<string, unknown>);

describe('CI never bottlenecks a merge or a website change', () => {
  test('(a) no workflow but the deploys starts on a pull request or a push to a branch', () => {
    const found: string[] = [];
    for (const file of readdirSync(WF_DIR).filter((f) => /\.ya?ml$/.test(f) && !DEPLOYS.includes(f))) {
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
});
