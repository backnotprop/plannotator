/**
 * A run of commits as one diff (#4681): in the Commits panel a plain click reviews one commit, and a shift-click on a
 * second commit reviews every commit between the two (both included) as ONE diff, from the oldest commit's parent to
 * the newest commit. Real Chromium against the compiled binary's code review, on a scratch repository.
 */

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, expect, test, type Browser, type Page } from '@playwright/test';
import { openReview, reviewOf } from './review-scratch-session';

let browser: Browser;
test.beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
test.afterAll(async () => {
  await browser?.close();
});

const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
};

const row = (page: Page, subject: string) => page.locator('[data-review-sidebar] button', { hasText: subject });
const switchTo = (page: Page) =>
  page.waitForResponse((response) => response.url().endsWith('/api/diff/switch') && response.request().method() === 'POST');

test('shift-click reviews the commits between two picks as one diff, and a plain click goes back to one', async () => {
  const shas: Record<string, string> = {};
  const shorts: Record<string, string> = {};
  const session = await reviewOf('review-commit-range', { 'src/dock.ts': 'export const berths = 1;\n' }, { 'src/dock.ts': 'export const berths = 2;\n' }, {
    before: ({ cwd }) => {
      const commit = (subject: string, files: Record<string, string>) => {
        for (const [name, text] of Object.entries(files)) writeFileSync(join(cwd, name), text);
        git(cwd, 'add', '-A');
        git(cwd, 'commit', '-q', '-m', subject);
        shas[subject] = git(cwd, 'rev-parse', 'HEAD');
        shorts[subject] = git(cwd, 'rev-parse', '--short', 'HEAD');
      };
      commit('Raise berth count', {});
      commit('Add tide table', { 'src/tide.ts': "export const tide = 'high';\n" });
      commit('Add crane schedule', { 'src/crane.ts': 'export const cranes = 2;\n', 'src/dock.ts': 'export const berths = 3;\n' });
      commit('Tidy the berth table', { 'src/dock.ts': 'export const berths = 4;\n' });
    },
  });
  try {
    const { context, page } = await openReview(browser, session.url);
    await page.locator('[role="tab"][data-panel-view="commits"]').click();
    await expect(row(page, 'Tidy the berth table')).toHaveAttribute('aria-current', 'true', { timeout: 30_000 });

    const one = switchTo(page);
    await row(page, 'Add tide table').click();
    expect(((await (await one).json()) as { diffType: string }).diffType).toBe(`commit:${shas['Add tide table']}`);

    const range = switchTo(page);
    await row(page, 'Tidy the berth table').click({ modifiers: ['Shift'] });
    const combined = (await (await range).json()) as { diffType: string; rawPatch: string };
    expect(combined.diffType).toBe(`commits:${shas['Add tide table']}..${shas['Tidy the berth table']}`);
    // Every file the three commits touched, dock.ts from before the oldest (2) to after the newest (4).
    for (const file of ['src/tide.ts', 'src/crane.ts', 'src/dock.ts']) expect(combined.rawPatch).toContain(`b/${file}`);
    expect(combined.rawPatch).toContain('-export const berths = 2;');
    expect(combined.rawPatch).toContain('+export const berths = 4;');
    await expect(page.locator('[data-review-sidebar] button[aria-current="true"]')).toHaveCount(3);
    await expect(row(page, 'Raise berth count')).not.toHaveAttribute('aria-current', 'true');
    // One line names the range above its diff: the count and both ends' short shas.
    await expect(page.locator('[data-commit-range-line]')).toHaveText(
      `3 commits · ${shorts['Add tide table']}..${shorts['Tidy the berth table']}`,
    );

    const back = switchTo(page);
    await row(page, 'Add crane schedule').click();
    expect(((await (await back).json()) as { diffType: string }).diffType).toBe(`commit:${shas['Add crane schedule']}`);
    await expect(page.locator('[data-review-sidebar] button[aria-current="true"]')).toHaveCount(1);
    await context.close();
  } finally {
    await session.close();
  }
});
