/**
 * Super threads in a real browser against the compiled binary (`plannotator inbox --background` under a temp
 * PLANNOTATOR_DATA_DIR, the `super` switch on through PLANNOTATOR_EXPERIMENTAL, "Start agents" off, a PATH of the
 * system's own tools, so no `gh` and no agent): New super thread, made from GitHub's Checks starter; its thread arrives
 * (the route the dialog's Try it uses to drop one synthetic event, so GitHub is never asked); Delete from its settings;
 * Undo in the toast brings it back with its thread.
 *
 * One Inbox: the two-Inbox path (a super thread on a linked computer) is proved against real Inboxes in
 * packages/server/inbox-super-linked.test.ts. Build the binary first (see inbox.spec.ts).
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const TITLE = 'Retry the uploader when the socket drops';

let url = '';

interface Super {
  id: string;
  name: string;
}

/** The Inbox's own super threads, read from it (never the page). */
async function supers(): Promise<Super[]> {
  const answer = await fetch(new URL('/api/inbox/super', url), { headers: { Accept: 'application/json' } });
  expect(answer.status).toBe(200);
  return ((await answer.json()) as { super: Super[] }).super;
}

/** A press in the window: its Origin and page session, as Try it sends one. */
async function press(path: string, body: Record<string, unknown>): Promise<Response> {
  const health = (await (await fetch(new URL('/api/inbox/health', url))).json()) as { serverSession: string };
  const origin = new URL(url).origin;
  return fetch(new URL(path, url), { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ serverSession: health.serverSession, idempotency_key: `e2e-${Date.now()}`, ...body }) });
}

/** The sidebar's Super threads group, opened. */
async function openGroup(page: Page): Promise<void> {
  const head = page.locator('[data-sidebar-section="super"]').first();
  await expect(head).toBeVisible();
  if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-super-e2e-');
  const home = join(root, 'home');
  const dataDir = join(root, 'data');
  for (const dir of [home, dataDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ ...E2E_LAUNCH_OFF }));
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    PLANNOTATOR_TEST_SANDBOX: root,
    HOME: home,
    NO_ANON_PING: '1',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_EXPERIMENTAL: 'super',
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_SPACES_URL: 'http://127.0.0.1:9',
    GH_TOKEN: 'sandbox-not-a-token',
    GH_PROMPT_DISABLED: '1',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  url = started.stdout.trim();
});

test.afterAll(async () => {
  await removeInboxScratch();
});

test('New super thread from GitHub, its thread arrives, Delete, and Undo brings it back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // The event's title is on the row's preview line.
  const { serverSession } = (await (await fetch(new URL('/api/inbox/health', url))).json()) as { serverSession: string };
  const look = await fetch(new URL('/api/inbox/settings', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows: ['smallNames'], serverSession }) });
  expect(look.ok).toBe(true);
  await page.goto(url);
  await openGroup(page);

  // New super thread: GitHub's Checks starter, then Start watching.
  await page.locator('[data-super-add]').first().click();
  await page.locator('[data-super-starter="checks"]').click();
  await page.locator('[data-super-save]').click();
  await expect.poll(async () => (await supers()).map((s) => s.name)).toEqual(['Checks']);
  const [made] = await supers();
  const row = page.locator(`[data-super-row="${made!.id}"]`);
  await expect(row).toContainText('Checks');

  // Its thread arrives: one synthetic event, as Try it drops it.
  const sent = await press(`/api/inbox/super/${encodeURIComponent(made!.id)}/test`, { title: TITLE, external_key: 'gh:acme/harbor#212', url: 'https://github.com/acme/harbor/pull/212' });
  expect(sent.status).toBe(200);
  await expect(page.getByText(TITLE).first()).toBeVisible({ timeout: 20_000 });

  // Delete from its settings (the row's menu, then the settings' More menu).
  await row.click({ button: 'right' });
  await page.locator('[data-super-menu] [role="menuitem"]').first().click();
  await expect(page.locator('[data-super-edit]')).toBeVisible();
  await page.locator('[data-super-more]').click();
  await page.locator('[data-super-act="delete"]').click();
  await expect.poll(async () => (await supers()).length).toBe(0);
  await expect(row).toHaveCount(0);

  // Undo: back in the Inbox and in the group, with its thread.
  await page.locator('[data-toast-undo]').click();
  await expect.poll(async () => (await supers()).map((s) => s.id)).toEqual([made!.id]);
  await expect(row).toContainText('Checks');
  await expect(page.getByText(TITLE).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("This computer's app search with no Composio key asks for the key in place", async ({ page }) => {
  await page.goto(url);
  await openGroup(page);
  await page.locator('[data-super-add]').first().click();
  await page.locator('[data-super-source="local"]').click();
  await page.locator('[data-super-add-app]').click();
  await expect(page.locator('[data-super-app-needs-key]')).toBeVisible();
  await expect(page.locator('[data-super-key-input]')).toBeFocused();
  await expect(page.locator('[data-super-app-add-input]')).toHaveCount(0);
});
