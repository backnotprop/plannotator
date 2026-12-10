/**
 * Settings → Accounts → Plannotator, signed out, in a real browser against the compiled binary, under a temp
 * PLANNOTATOR_DATA_DIR and HOME. A person who never signs in sees one new row here and nothing anywhere else: no
 * banner, no prompt, no badge on the list. The sign-in address is a closed loopback port (the Playwright config pins
 * PLANNOTATOR_ACCOUNT_URL), so nothing is reached; signed out, the Inbox asks nothing of it anyway.
 * The row's states and focus are packages/inbox/plannotatorAccountSettings.test.tsx.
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

let url = '';

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-account-e2e-');
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_ACCOUNT_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

test('signed out: one Account row with Sign in in Settings → Accounts, and no sign-in prompt anywhere else', async ({ page }) => {
  await page.goto(url);
  await expect(page.locator('.ib-listcol')).toBeVisible();
  await expect(page.getByText('Sign in', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Not signed in')).toHaveCount(0);

  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/inbox/account');
  await page.goto(`${url.replace(/\/$/, '')}/#settings/accounts`);
  expect(await (await answered).json()).toEqual({ state: 'signed_out', error: null, relay_needs_sign_in: false });
  const section = page.locator('[data-settings-plannotator-account]');
  await expect(section.getByRole('heading', { name: 'Plannotator' })).toBeVisible();
  await expect(section.locator('[data-plannotator-account="signed-out"]')).toContainText('Not signed in');
  await expect(section.getByRole('button')).toHaveCount(1);
  await expect(section.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(section.locator('[role="alert"]')).toHaveCount(0);
});
