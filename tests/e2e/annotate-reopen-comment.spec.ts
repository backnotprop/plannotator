/** A saved Markdown highlight brings its comment back after the desktop panel is collapsed. */
import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inboxScratch, removeInboxScratch, scratchEnv } from './inbox-scratch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));

test.use({ actionTimeout: 10_000 });

test('clicking a saved Markdown highlight reopens its comment', async ({ page, context }) => {
  expect(existsSync(binary), 'build the scratch binary first').toBe(true);
  const root = inboxScratch('plannotator-reopen-comment-e2e-');
  const file = join(root, 'notes.md');
  writeFileSync(file, '# Payouts\n\n**Retries**\n');
  const readyFile = join(root, 'ready.jsonl');
  const child = spawn(binary, ['annotate', file], {
    cwd: root,
    stdio: 'ignore',
    env: {
      ...scratchEnv(root),
      PATH: process.env.PATH ?? '',
      PLANNOTATOR_READY_FILE: readyFile,
      PLANNOTATOR_SKIP_BROWSER_OPEN: '1',
      PLANNOTATOR_INBOX_CONNECT: '0',
    },
  });
  const exited = once(child, 'exit');

  try {
    const ready = () => existsSync(readyFile) ? readFileSync(readyFile, 'utf8') : '';
    await expect.poll(ready).toContain('"url"');
    const { url } = JSON.parse(ready().trim().split('\n')[0]) as { url: string };
    await context.addCookies([
      { name: 'plannotator-plan-look-choice-resolved', value: 'true', url },
      { name: 'plannotator-announce-tui-herdr-seen', value: '1', url },
      { name: 'plannotator-announce-inbox-seen', value: '1', url },
    ]);
    await page.goto(url);

    await page.locator('article').getByText('Retries', { exact: true }).click();
    await page.locator('.annotation-toolbar button.text-annotation-comment').click();
    const composer = page.locator('[data-comment-popover]');
    const comment = 'How many times should a payout retry?';
    await composer.locator('textarea').fill(comment);
    await composer.getByRole('button', { name: 'Save', exact: true }).click();

    const panel = page.locator('[data-annotation-panel]');
    const card = panel.getByText(comment, { exact: true });
    await expect(card).toBeVisible();
    await page.locator('[data-collapse="right"]').click();
    await expect(panel).toBeHidden();

    await page.locator('article mark').filter({ hasText: 'Retries' }).click();
    await expect(card).toBeVisible();
  } finally {
    // inbox-guard: own child (the annotate CLI this test spawned, never an Inbox).
    child.kill('SIGTERM');
    await exited;
    await removeInboxScratch(root);
  }
});
