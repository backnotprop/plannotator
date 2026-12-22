/**
 * On a phone, the Board's New card opens its agent list over the whole screen, with Back at the top. The regression:
 * the rule that places the list above To on a computer also held on a phone, so the list stood 54 px up and Back was
 * off the screen. Chromium and WebKit. PLANNOTATOR_PICKER_SHOTS: also writes a picture, 390 wide.
 */
import { devices, expect, test } from './inbox-test';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { binary, computer, poll, press, read, stopComputers } from './linked-computers';

const shots = process.env.PLANNOTATOR_PICKER_SHOTS;

test('a phone: New card\'s agent list fills the screen, and Back is on it and closes it', async ({ browser, browserName }) => {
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
    await dialog.locator('[data-new-card-mode="send"]').click();
    const list = dialog.locator('[data-compose-picker]');
    await expect(list).toBeVisible();
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await page.screenshot({ path: join(shots, `${browserName}.png`) });
    }
    const back = list.getByRole('button', { name: 'Back' });
    expect(await list.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    await expect(back).toBeInViewport({ ratio: 1 });
    await back.click();
    await expect(list).toHaveCount(0);
    await expect(dialog.locator('button[data-compose-to]')).toBeFocused();
  } finally {
    await context.close();
    await stopComputers();
  }
});
