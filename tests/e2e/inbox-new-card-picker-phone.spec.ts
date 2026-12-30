/**
 * On a phone, the Board's New card gives the card from the same sheet New message's To opens, whole and in reach; a tap
 * on a row makes the card and gives it. The regression: the list stood off the screen. Chromium and WebKit.
 * PLANNOTATOR_PICKER_SHOTS: also writes a picture, 390 wide.
 */
import { devices, expect, test } from './inbox-test';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { binary, computer, poll, press, read, stopComputers } from './linked-computers';

const shots = process.env.PLANNOTATOR_PICKER_SHOTS;

test('a phone: New card\'s agent list is a sheet on the screen, and a tap gives the card', async ({ browser, browserName }) => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const { defaultBrowserType: _ignored, ...iphone } = devices['iPhone 13'] as (typeof devices)['iPhone 13'] & { defaultBrowserType?: string };
  const context = await browser.newContext({ ...iphone, viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  try {
    const studio = await computer('Studio', { project: 'harbor', subject: 'Berth scheduler holds two ships in one slot', body: 'Fixed, with a test for each case.' });
    await press(studio, '/api/inbox/settings', { board: { on: true } });
    await press(studio, '/api/inbox/board/intro', {});
    poll(studio, { session: 'ses-studio-1', host: 'claude-code', project: 'harbor', label: 'Berth scheduler fix' }, 20);
    await expect.poll(async () => JSON.stringify(await read(studio, '/api/inbox/sessions')), { timeout: 30_000 }).toContain('ses-studio-1');

    const page = await context.newPage();
    await page.goto(`${new URL(studio.url).origin}/#board`);
    await page.locator('[data-board-new]').first().click();
    const dialog = page.locator('dialog[data-dialog="new-card"]');
    await dialog.locator('[data-new-card-title]').fill('Sort by customer');
    await dialog.locator('[data-card-give]').tap();
    const sheet = page.locator('[data-compose-to-sheet]');
    const row = sheet.locator('[data-compose-session="ses-studio-1"]');
    await expect(row).toBeInViewport({ ratio: 1 });
    await page.waitForTimeout(500);
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${browserName}.png`) });
    }
    await expect(sheet).toBeInViewport({ ratio: 1 });
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await row.tap();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('.ib-bcard', { hasText: 'Sort by customer' })).toContainText('Not picked up yet');
  } finally {
    await context.close();
    await stopComputers();
  }
});
