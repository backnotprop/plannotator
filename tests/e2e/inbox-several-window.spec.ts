/**
 * Several Inboxes in the window. What can regress: on a phone, a delete whose Undo is under the sheet, or a sheet that
 * stays up and asks for a new Inbox; focus on the page itself once what had it is gone.
 */
import { expect, test, type Page } from './inbox-test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { computer, press, read, stopComputers, type Computer } from './linked-computers';

test.setTimeout(120_000);
test.use({ actionTimeout: 15_000 });

let here: Computer;
const inboxes = async () => (await read<{ inboxes: { id: string; name: string }[] }>(here, '/api/inbox/inboxes')).inboxes;

test.beforeAll(async () => {
  here = await computer('Laptop', { project: 'harbor', subject: 'Rollback order', body: 'Ready.' }, ({ dataDir }) => {
    const config = join(dataDir, 'config.json');
    writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, 'utf8')), inboxMultipleInboxes: true }));
  });
});
test.afterAll(stopComputers);
test.beforeEach(async () => {
  for (const { id } of (await inboxes()).slice(1)) await press(here, `/api/inbox/inboxes/${id}`, { deleted: true });
});

test('a phone: Delete closes the sheet, never turned into New Inbox, and Undo can be pressed', async ({ browser }) => {
  for (const names of [['Home'], ['Home', 'Garden']]) {
    for (const name of names) await press(here, '/api/inbox/inboxes', { name, colour: 'green' });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await page.goto(here.url);
    await page.locator('.ib-ibx-title').tap();
    await page.locator('[data-ibx-edit-open]').tap();
    await page.getByLabel('Name of Home').tap();
    await page.evaluate(() => {
      new MutationObserver(() => document.querySelector('[data-ibx-sheet] [data-ibx-new]') && document.documentElement.setAttribute('data-asked-new', '')).observe(document.body, { childList: true, subtree: true });
    });
    await page.locator('[data-ibx-sheet]').getByRole('button', { name: 'Delete' }).tap();
    await expect(page.locator('[data-ibx-sheet]')).toHaveCount(0);
    expect(await page.locator('html').getAttribute('data-asked-new')).toBeNull();
    await page.locator('.ib-tell').getByRole('button', { name: /^Undo/ }).tap();
    await expect.poll(async () => (await inboxes()).map((one) => one.name)).toContain('Home');
    await context.close();
    for (const { id } of (await inboxes()).slice(1)) await press(here, `/api/inbox/inboxes/${id}`, { deleted: true });
  }
});

test('by keyboard, focus is never left on the page: editing, a delete, its Undo, a switch, the last row moved', async ({ page }) => {
  await press(here, '/api/inbox/inboxes', { name: 'Home', colour: 'green' });
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(here.url);
  const name = page.locator('.ib-ibx-head');
  const heading = page.locator('.ib-main h1');
  const pressOn = async (at: ReturnType<Page['locator']>) => {
    await at.focus();
    await page.keyboard.press('Enter');
  };

  const row = page.locator('[data-thread-id]').filter({ hasText: 'Rollback order' });
  await row.focus();
  await page.keyboard.press('Shift+F10');
  await pressOn(page.locator('[data-move-inbox-item]'));
  await pressOn(page.locator('[data-move-inbox]').filter({ hasText: 'Home' }));
  await expect(row).toHaveCount(0);
  await expect(name).toBeFocused();

  await pressOn(name);
  await pressOn(page.locator('[data-ibx]').filter({ hasText: 'Home' }));
  await expect(name).toHaveText('Home');
  await expect(name).toBeFocused();

  await pressOn(name);
  await pressOn(page.locator('[data-ibx-edit-open]'));
  await expect(page.getByLabel('Name of Inbox')).toBeFocused();
  const remove = page.locator('[data-ibx-card]').getByRole('button', { name: 'Delete' });
  // The swap focuses its first field once more on the next frame.
  await expect(async () => {
    await page.getByLabel('Name of Home').focus();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await expect(remove).toBeVisible({ timeout: 500 });
  }).toPass();
  await pressOn(remove);
  await expect(name).toHaveCount(0);
  await expect(heading).toBeFocused();

  await pressOn(page.locator('.ib-tell').getByRole('button', { name: /^Undo/ }));
  await expect(name).toBeFocused();
});
