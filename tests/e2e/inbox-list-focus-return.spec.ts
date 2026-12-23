/**
 * Focus goes back to a row far down a long list, though the list draws only the rows near the view: back from a thread
 * that covered it, and when a window made wider shows it again. Both ask from an effect, where React draws nothing.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { InboxStore } from '../../packages/shared/inbox/store';
import { NO_BROWSER } from '../helpers/no-browser';
import { refuseRealDataDir } from '../helpers/real-data-dir';
import { inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(resolve(__dirname, '../..'), '.local/plannotator'));
const ROWS = 400;
const FAR = ROWS - 1 - 60;
let url = '';
const order: string[] = new Array(ROWS);

test.beforeAll(() => {
  test.setTimeout(180_000);
  const root = inboxScratch('plannotator-inbox-focus-return-e2e-');
  const scratch = scratchEnv(root, { home: root });
  refuseRealDataDir(scratch.PLANNOTATOR_DATA_DIR, 'tests/e2e/inbox-list-focus-return.spec.ts');
  let clock = Date.parse('2026-11-20T09:00:00Z');
  const store = InboxStore.open(scratch.PLANNOTATOR_DATA_DIR, { now: () => new Date((clock += 7_000)) });
  const project = store.ensureProject({ name: 'harbor', root: '/src/harbor' });
  for (let place = ROWS - 1; place >= 0; place--) {
    order[place] = store.sendMessage({ project_id: project.id, author: { kind: 'agent', host: 'claude-code', session: `ses_${place}`, name: null }, subject: `Row ${place}`, body: `Step ${place} finished.`, reply_to: null, thread: null }).message.id;
  }
  const env = { ...scratch, PATH: process.env.PATH ?? '', PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_TEST_SANDBOX: root };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 120_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(scratch.PLANNOTATOR_DATA_DIR);
  url = started.stdout.trim().replace(/\/+$/, '');
  expect(url).not.toContain(':59812');
});
test.afterAll(() => removeInboxScratch());

const row = (page: Page, place: number) => page.locator(`.ib-lbody [data-thread-id="${order[place]}"]`);
const back = (page: Page) => page.locator('section.ib-pane [data-stack-back]');

for (const arm of ['main', 'ours']) {
  test.describe(arm, () => {
    const warned: string[] = [];
    test.beforeEach(async ({ page, context }) => {
      warned.length = 0;
      page.on('console', (m) => void (/flushSync/.test(m.text()) && warned.push(m.text())));
      await context.addCookies([{ name: 'pn-spike-arm', value: arm, url }]);
    });
    test.afterEach(() => expect(warned).toEqual([]));
    const drawn = async (page: Page) => (arm === 'ours' ? expect(await page.locator('.ib-lbody [data-thread-id]').count()).toBeLessThan(200) : undefined);

    test('back from a thread far down that covered the list: its row has focus', async ({ page }) => {
      await page.setViewportSize({ width: 800, height: 800 });
      await page.goto(url);
      await row(page, 0).focus();
      await page.keyboard.press('End');
      await expect(row(page, ROWS - 1)).toBeFocused();
      for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowUp');
      await expect(row(page, FAR)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(back(page)).toBeFocused();
      await drawn(page);
      await page.keyboard.press('Enter');
      await expect(row(page, FAR)).toBeFocused();
    });

    test('back from a thread opened by its link, the list never scrolled to it: its row has focus', async ({ page }) => {
      await page.setViewportSize({ width: 800, height: 800 });
      await page.goto(`${url}#thread=${order[FAR]}`);
      await back(page).click();
      await drawn(page);
      await expect(row(page, FAR)).toBeFocused();
    });

    test('a window made wider shows the list again: the row that had focus has it', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${url}#thread=${order[5]}`);
      await row(page, 0).focus();
      await page.keyboard.press('End');
      for (let i = 0; i < 60; i++) await page.keyboard.press('ArrowUp');
      await expect(row(page, FAR)).toBeFocused();
      await page.setViewportSize({ width: 800, height: 900 });
      await expect(back(page)).toBeFocused();
      await page.setViewportSize({ width: 1440, height: 900 });
      await drawn(page);
      await expect(row(page, FAR)).toBeFocused();
    });
  });
}
