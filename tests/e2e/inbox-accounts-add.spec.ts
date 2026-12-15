/**
 * Settings → Experimental → Several accounts, then the Accounts page's Add account and Remove, in a real browser
 * against the compiled binary under a temp PLANNOTATOR_DATA_DIR and HOME. The Inbox's whole PATH is a fake `claude`
 * (below): it signs in only with the code typed in the page's box, and signs out. The real Claude Code is never run.
 *
 * What only the full stack shows: the switch opening the routes, the sign-in's code reaching `claude`, the new folder's
 * row arriving by itself, the same account refused, and Remove's DELETE (with the page's session) signing it out.
 * PNGs land in .local/proof/inbox-accounts-add/.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const proofDir = join(resolve(process.env.PLANNOTATOR_E2E_PROOF_DIR ?? join(repo, '.local/proof')), 'inbox-accounts-add');

let url = '';
let bin = '';
let dataDir = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  rmSync(proofDir, { recursive: true, force: true });
  mkdirSync(proofDir, { recursive: true });
  const root = inboxScratch('plannotator-inbox-accounts-add-e2e-');
  bin = join(root, 'bin');
  dataDir = join(root, 'data');
  mkdirSync(bin, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  // `auth login` prints the link, then saves the account named in `uuid` only once `the-code` is typed; `auth logout` forgets it.
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh
BIN='${bin}'
printf "%s %s|%s\\n" "$1" "$2" "\${CLAUDE_CONFIG_DIR:-main}" >> "$BIN/calls.log"
if [ "$1 $2" = "auth logout" ]; then /bin/rm -f "$CLAUDE_CONFIG_DIR/.claude.json"; exit 0; fi
if [ "$1 $2" = "auth login" ]; then
  echo "If the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&client_id=stand-in"
  printf "Paste code here if prompted > "; read typed
  [ "$typed" = "the-code" ] || exit 1
  printf '{"oauthAccount":{"accountUuid":"%s"}}' "$(/bin/cat "$BIN/uuid")" > "$CLAUDE_CONFIG_DIR/.claude.json"; exit 0
fi
exit 2
`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
  writeFileSync(join(bin, 'uuid'), 'side-account');
  const env = {
    PATH: bin,
    // A sandboxed Inbox finds `claude` only here, never the person's.
    PLANNOTATOR_TEST_CLAUDE_DIR: bin,
    HOME: root,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_TEST_ACCOUNTS_CACHE_MS: '0',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

const calls = () => (existsSync(join(bin, 'calls.log')) ? readFileSync(join(bin, 'calls.log'), 'utf8').trim().split('\n') : []);
const folders = () => (existsSync(join(dataDir, 'accounts', 'claude')) ? readdirSync(join(dataDir, 'accounts', 'claude')) : []);

async function open(page: Page, hash: string) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(`${url}${hash}`);
}

async function shot(page: Page, name: string) {
  await page.mouse.move(40, 0);
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(proofDir, `${name}.png`) });
}

test('off by default: no Add account; the Settings switch turns it on and saves it', async ({ page }) => {
  await open(page, '#accounts');
  await expect(page.locator('[data-accounts-page]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-ov-add-open]')).toHaveCount(0);

  await open(page, '#settings/capabilities');
  const row = page.locator('[data-settings-experimental] [data-settings-accounts-switch]');
  await expect(row).toBeVisible({ timeout: 20_000 });
  const sw = row.getByRole('switch', { name: 'Several accounts' });
  await expect(sw).toHaveAttribute('aria-checked', 'false');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')).experimental).toEqual({ accounts: true });
  await row.scrollIntoViewIfNeeded();
  await shot(page, '0-settings-switch-on');
});

test('Add account: named, signed in with the code from the sign-in page, and its row arrives with Remove', async ({ page }) => {
  test.setTimeout(60_000);
  await open(page, '#accounts');
  await page.locator('[data-ov-add-open]').click();
  await page.getByLabel('Account name').fill('side project');
  await shot(page, '1-name');
  await page.getByRole('button', { name: 'Sign in with Claude' }).click();
  const signing = page.locator('[data-ov-add="signing"]');
  await expect(signing).toBeVisible({ timeout: 15_000 });
  await expect(signing.locator('[data-ov-copy-link]')).toBeVisible();
  await shot(page, '2-signing-in');
  await signing.getByPlaceholder('Code from the sign-in page').fill('the-code');
  await signing.getByRole('button', { name: 'Send code' }).click();
  const added = page.locator('[data-ov-row]', { hasText: 'side project' });
  await expect(added).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-ov-add]')).toHaveCount(0);
  expect(folders()).toHaveLength(1);
  // Main is never offered for removal; the added row is.
  await expect(page.locator('[data-ov-row="claude-code:self:1"] .ib-ov-rm')).toHaveCount(0);
  await added.locator('[aria-expanded="false"]').click();
  await expect(added.getByRole('button', { name: 'Remove side project' })).toHaveCSS('opacity', '1');
  // Opening the actions keeps the account name aligned with its status.
  const middle = async (part: string) => {
    const box = (await added.locator(part).boundingBox())!;
    return box.y + box.height / 2;
  };
  expect(Math.abs((await middle('.ib-u-id')) - (await middle('[data-ov-problem]')))).toBeLessThan(2);
  await page.screenshot({ path: join(proofDir, '3-added.png') });
});

test('the same account again adds nothing and names its row', async ({ page }) => {
  test.setTimeout(60_000);
  await open(page, '#accounts');
  await page.locator('[data-ov-add-open]').click();
  await page.getByLabel('Account name').fill('again');
  await page.getByRole('button', { name: 'Sign in with Claude' }).click();
  const signing = page.locator('[data-ov-add="signing"]');
  await expect(signing).toBeVisible({ timeout: 15_000 });
  await signing.getByPlaceholder('Code from the sign-in page').fill('the-code');
  await signing.getByRole('button', { name: 'Send code' }).click();
  const duplicate = page.locator('[data-ov-add="duplicate"]');
  await expect(duplicate).toBeVisible({ timeout: 20_000 });
  await expect(duplicate).toContainText('That sign-in was side project, already on the list. Nothing was added.');
  await expect.poll(folders).toHaveLength(1);
  await shot(page, '4-already-there');
});

test('Remove signs that folder out and its row goes', async ({ page }) => {
  await open(page, '#accounts');
  const added = page.locator('[data-ov-row]', { hasText: 'side project' });
  await expect(added).toBeVisible({ timeout: 20_000 });
  await added.locator('[aria-expanded="false"]').click();
  await added.getByRole('button', { name: 'Remove side project' }).click();
  await expect(added).toHaveCount(0, { timeout: 20_000 });
  expect(calls().filter((line) => line.startsWith('auth logout'))).toHaveLength(1);
  expect(folders()).toEqual([]);
  await shot(page, '5-removed');
});
