/**
 * Bitbucket Cloud in Reviews, against the compiled binary and the fake Bitbucket API (workspace `acme` and `ws/repo`,
 * people's pictures served by the fake on loopback). The failures these guard, from a live workspace: a PR page header
 * reading "+0 −0 · 0 files" while its diff has files; every row's picture answering 404 (asked by display name, never
 * allowed for bitbucket.org); a project whose remote ends in `/` listed as `acme/harbor/`.
 *
 * The Inbox runs under the test sandbox (PLANNOTATOR_TEST_SANDBOX), as the GitHub and GitLab avatar specs' do: only there does
 * the avatar route fetch a loopback http picture. Outside it the route fetches https on Atlassian's avatar hosts only.
 *
 * Screenshots: set PLANNOTATOR_BB_SHOTS to a folder (the checks are soft, so every picture is taken).
 */

import { expect, test, type Page } from './inbox-test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { E2E_LAUNCH_OFF, inboxScratch, removeInboxScratch, scratchEnv } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shotsDir = process.env.PLANNOTATOR_BB_SHOTS;
const TOKEN = 'fake-token-never-real-1234567890';

/** The page as it is, 1440 wide, then 390 wide (a phone), then back. */
async function shot(page: Page, name: string) {
  if (!shotsDir) return;
  mkdirSync(shotsDir, { recursive: true });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shotsDir, `${name}-1440.png`) });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shotsDir, `${name}-390.png`) });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(500);
}

function startFakeBitbucket(): Promise<{ apiUrl: string; proc: ChildProcess }> {
  const proc = spawn('bun', [join(repo, 'tests/test-fixtures/bitbucket/fake-bitbucket.ts'), '--acme', '--avatars-here'], {
    cwd: repo,
    env: { PATH: process.env.PATH ?? '', PLANNOTATOR_BITBUCKET_TOKEN: TOKEN },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise((done, fail) => {
    const lines = createInterface({ input: proc.stdout! });
    lines.once('line', (apiUrl) => done({ apiUrl: apiUrl.trim(), proc }));
    proc.once('exit', (code) => fail(new Error(`fake Bitbucket exited with ${code}`)));
  });
}

test.describe('Bitbucket Cloud in Reviews', () => {
  let url = '';
  let root = '';
  let fake: ChildProcess | null = null;

  test.beforeAll(async () => {
    expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
    root = inboxScratch('plannotator-inbox-bitbucket-lists-e2e-');
    const started = await startFakeBitbucket();
    fake = started.proc;
    writeFileSync(join(root, 'data', 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF }));
    const env = { ...scratchEnv(root), PATH: process.env.PATH ?? '', PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BITBUCKET_API_URL: started.apiUrl, PLANNOTATOR_BITBUCKET_TOKEN: TOKEN };
    const inbox = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(inbox.status, inbox.stderr).toBe(0);
    url = inbox.stdout.trim();

    const harbor = scratchProject(join(root, 'src'), 'harbor');
    spawnSync('git', ['remote', 'add', 'origin', 'https://bitbucket.org/acme/harbor/'], { cwd: harbor });
    const wsRepo = scratchProject(join(root, 'src'), 'repo');
    spawnSync('git', ['remote', 'add', 'origin', 'git@bitbucket.org:ws/repo.git'], { cwd: wsRepo });
    const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
    try {
      await agent.send({ project_path: harbor, subject: 'Harbor webhooks', body: 'Working on the webhook retries.' });
      await agent.send({ project_path: wsRepo, subject: 'Add mul and greet', body: 'Opened the PR.' });
    } finally {
      await agent.close().catch(() => {});
    }
  });

  test.afterAll(async () => {
    await removeInboxScratch(root);
    fake?.kill('SIGTERM');
  });

  test('rows carry their pictures; the PR page leaves size out until its diff is read, then shows it', async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    expect((await page.request.post(`${url}api/inbox/settings`, { data: { code_review: { on: true } } })).status()).toBe(200);
    await page.goto(`${url}#reviews`);
    const list = page.locator('[data-pulls-list]');
    // The remote's trailing slash is not part of the repository's name.
    const harbor12 = list.locator('[data-pulls-row="bitbucket.org/acme/harbor#12:pull"]');
    await expect.soft(harbor12).toBeVisible({ timeout: 20_000 });
    // The avatar route itself answers the author's picture by login (bob-t's nickname), and Ada Novak's (no nickname) by
    // her display name: a failure here is the route, not the window.
    for (const login of ['bob-t', 'Ada Novak']) {
      const picture = await page.request.get(`${url}api/inbox/pulls/avatar?host=bitbucket.org&login=${encodeURIComponent(login)}`);
      expect.soft(picture.status(), `${login}: ${await picture.text().catch(() => '')}`).toBe(200);
      expect.soft(picture.headers()['content-type']).toBe('image/png');
    }
    await harbor12.click();
    await expect.soft(harbor12.locator('[data-pulls-avatar]').first()).toHaveAttribute('data-pulls-avatar', 'shown');
    // What a person reads is a name, never an account id.
    await expect.soft(list).not.toContainText('557058:');
    await expect.soft(page.locator('[data-launchpad]')).not.toContainText('557058:');
    await shot(page, 'list-row');

    // A single PR's tile on the board opens its launchpad.
    const tile = '[data-prs-page] [data-pr-tile="bitbucket.org/ws/repo#1:pull"]';
    await page.locator('[data-launchpad] .ib-pr-bar [aria-label="Close"]').click();
    await page.locator(tile).click();
    const pad = page.locator('[data-launchpad]');
    await expect.soft(pad).toBeVisible();
    await expect.soft(pad).not.toContainText('0 files');
    await expect.soft(pad.locator('.ib-lp-size')).toHaveCount(0);
    await shot(page, 'pr-header-before-diff');

    await pad.locator('[data-pulls-open-diff]').click();
    await expect.soft(page.locator('[data-pull-review]')).toBeVisible();
    // A fresh page on the board (a reload would reopen the review it was on).
    await page.goto('about:blank');
    await page.goto(`${url}#reviews`);
    await page.locator(tile).click();
    await expect.soft(page.locator('[data-launchpad] .ib-lp-size')).toBeVisible({ timeout: 20_000 });
    await expect.soft(page.locator('[data-launchpad]')).toContainText(/\d+ files?/);
    await shot(page, 'pr-header-after-diff');
    await page.close();
  });
});
