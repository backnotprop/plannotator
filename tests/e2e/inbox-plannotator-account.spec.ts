/**
 * Settings → Accounts → Plannotator in a real browser against the compiled binary, under a temp
 * PLANNOTATOR_DATA_DIR and HOME. The row shows only once the real sign-in site is live (ACCOUNT_SIGN_IN_LIVE in
 * packages/server/plannotator-account.ts, false until production launches); until then only an Inbox pointed at a
 * test site (PLANNOTATOR_ACCOUNT_URL) has it. So two Inboxes: one pointed at a closed loopback port (the "test site":
 * nothing is reached, and signed out the Inbox asks nothing of it anyway), whose person sees one new row and nothing
 * anywhere else; and one with no address at all, whose Accounts page has no Plannotator section and whose
 * `/api/inbox/account` answers 200 `{ state: "off" }` (so opening Settings logs no failed request). The row's states and focus are packages/inbox/plannotatorAccountSettings.test.tsx.
 */

import { expect, test } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

let testSite = '';
let off = '';

/** One Inbox under its own temp HOME and data dir; `accountUrl` null: no sign-in address at all. */
function start(accountUrl: string | null): string {
  const root = inboxScratch('plannotator-inbox-account-e2e-');
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
    ...(accountUrl ? { PLANNOTATOR_ACCOUNT_URL: accountUrl } : {}),
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
  expect(started.status, started.stderr).toBe(0);
  return started.stdout.trim();
}

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  testSite = start('http://127.0.0.1:9');
  off = start(null);
});

test.afterAll(async () => {
  await removeInboxScratch();
});

test('pointed at a test site, signed out: one Account row with Sign in in Settings → Accounts, and no sign-in prompt anywhere else', async ({ page }) => {
  await page.goto(testSite);
  await expect(page.locator('.ib-listcol')).toBeVisible();
  await expect(page.getByText('Sign in', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Not signed in')).toHaveCount(0);

  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/inbox/account');
  await page.goto(`${testSite.replace(/\/$/, '')}/#settings/accounts`);
  expect(await (await answered).json()).toEqual({ state: 'signed_out', error: null, relay_needs_sign_in: false });
  const section = page.locator('[data-settings-plannotator-account]');
  await expect(section.getByRole('heading', { name: 'Plannotator' })).toBeVisible();
  await expect(section.locator('[data-plannotator-account="signed-out"]')).toContainText('Not signed in');
  await expect(section.getByRole('button')).toHaveCount(1);
  await expect(section.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(section.locator('[role="alert"]')).toHaveCount(0);
});

test('signing in off (not live, no test site): no Plannotator section in Settings → Accounts, and its read says off (no failed request)', async ({ page }) => {
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/inbox/account');
  await page.goto(`${off.replace(/\/$/, '')}/#settings/accounts`);
  const response = await answered;
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ state: 'off' });
  await expect(page.getByRole('heading', { name: 'Accounts' }).first()).toBeVisible();
  await expect(page.locator('[data-settings-plannotator-account]')).toHaveCount(0);
  await expect(page.getByText('Not signed in')).toHaveCount(0);
});
