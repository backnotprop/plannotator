/**
 * The phone's sidebar sheet draws the whole Tater mark. The sheet's brand clips its words at the close button, and
 * `.ib-brand span` gives the mark a -4 px margin, which cut the mark's left edge off until the brand's padding took it.
 * Build the binary first (see inbox.spec.ts). The PNG is written to .local/proof/phone-sheet-brand/.
 */

import { devices, expect, test, webkit, type Browser } from './inbox-test';
import { existsSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'phone-sheet-brand');

let url = '';
let browser: Browser | null = null;

test.beforeAll(() => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-sheet-brand-e2e-');
  const home = join(root, 'home');
  mkdirSync(home);
  const env = { PATH: process.env.PATH ?? '', HOME: home, PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
});

test.afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    await removeInboxScratch();
  }
});

test("the phone's sheet shows the whole Tater mark", async () => {
  browser = await webkit.launch({ args: [] });
  const page = await (await browser.newContext({ ...devices['iPhone 15'] })).newPage();
  await page.goto(url);
  await page.locator('.ib-lhead .ib-sb-trigger').click();
  const brand = page.locator('.ib-sb-sheet .ib-sheet-head .ib-brand');
  await brand.waitFor();
  await page.waitForTimeout(400);
  const [brandBox, markBox] = await Promise.all([brand.boundingBox(), brand.locator('.ib-tater').boundingBox()]);
  expect(markBox!.x, 'the mark starts inside the brand, which clips').toBeGreaterThanOrEqual(brandBox!.x);
  await page.screenshot({ path: join(proofDir, 'phone-sheet-brand.png') });
});
