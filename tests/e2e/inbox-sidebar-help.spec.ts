/**
 * The sidebar's "?" and its Help menu (components/HelpMenu.tsx; the owner's pick, 2026-11-30, option A "Settings keeps
 * its word, ? takes the keyboard's place"), in a real browser against the built binary:
 *
 *  - The foot's last row is Settings, "?" (named Help), light/dark, in that Tab order. Enter on "?" opens the menu on
 *    its first row; the rows are What's new, Keyboard shortcuts, Take the tour (when this Inbox has one), Docs,
 *    Feedback, Common questions; Escape closes it with focus back on "?".
 *  - Feedback opens the dialog on Message, Common questions on its own tab (focus on that tab), Keyboard shortcuts the
 *    map; closing each puts focus back on "?".
 *  - A layout saved by an older Inbox that hid both Feedback and the keyboard button reads as Help hidden: no "?",
 *    light/dark still there, Customize sidebar's Help switch off, and the `?` key still opens the map.
 *
 * The menu's rows and the dot in happy-dom: packages/inbox/helpMenu.test.tsx; the phone's sheet:
 * packages/inbox/phoneSidebarSheet.test.tsx. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContext, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { E2E_GROUP_TIP_SEEN, E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch, scratchEnv } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const builtBinary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const PAST = '2026-10-01T10:00:00.000Z';

const contexts: BrowserContext[] = [];

/** An Inbox with a few agent threads, the one-time cards behind the person; `extra` joins its config.json. */
async function world(browser: Browser, extra: Record<string, unknown> = {}): Promise<Page> {
  const root = inboxScratch('plannotator-inbox-sidebar-help-e2e-');
  const env = { PATH: process.env.PATH ?? '', ...scratchEnv(root), PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_FEEDBACK_URL: 'http://127.0.0.1:9/feedback' };
  const dataDir = env.PLANNOTATOR_DATA_DIR;
  const src = join(root, 'src');
  mkdirSync(src, { recursive: true });
  const seeded = spawnSync('bun', [join(repo, 'tests/e2e/inbox-board-reveal-seed.ts'), dataDir, src, '0.5'], { cwd: repo, encoding: 'utf8', env });
  expect(seeded.status, seeded.stderr).toBe(0);
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      ...E2E_LAUNCH_OFF,
      inboxTour: { version: 2, seen_at: PAST, skipped_at: PAST },
      inboxNotifications: { dismissed: true },
      inboxAgentNotes: { offered: true, asked: ['claude-code', 'codex', 'opencode', 'pi', 'gemini', 'qwen', 'cursor'] },
      inboxReveals: { ...E2E_GROUP_TIP_SEEN, sidebar_tip: { shownAt: PAST } },
      ...extra,
    }),
  );
  const started = spawnSync(builtBinary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto(started.stdout.trim());
  await expect(side(page)).toBeVisible();
  return page;
}

const side = (page: Page) => page.getByRole('complementary', { name: 'Inbox navigation' });
const help = (page: Page) => side(page).locator('[data-help-button]');
const menu = (page: Page) => page.locator('[data-help-menu]');
const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el?.getAttribute('data-help-item') ?? (el?.hasAttribute('data-help-button') ? '?' : el?.hasAttribute('data-theme-toggle') ? 'theme' : (el?.textContent ?? ''));
  });

/** Opens the menu from "?" with the keyboard and picks `item`, moving with the arrows. */
async function pick(page: Page, item: string): Promise<void> {
  await help(page).focus();
  await page.keyboard.press('Enter');
  await expect(menu(page)).toBeVisible();
  // Each press waits for focus to land on the next row: read at once, a slow move looked like no move and the loop ran past.
  for (let i = 0; i < 8; i++) {
    const at = await focused(page);
    if (at === item) break;
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => focused(page)).not.toBe(at);
  }
  await expect.poll(() => focused(page)).toBe(item);
  await page.keyboard.press('Enter');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(() => {
  expect(existsSync(builtBinary), `build the binary first: ${builtBinary}`).toBe(true);
});

test.afterAll(async () => {
  try {
    for (const context of contexts) await context.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

test('the foot row is Settings, Usage, "?", light/dark; the menu opens on Enter, holds its rows in order, and Escape puts focus back on "?"', async ({ browser }) => {
  const page = await world(browser);
  const row = side(page).locator('.ib-setrow');
  await expect(row.getByRole('button')).toHaveCount(4);
  await expect(help(page)).toHaveAccessibleName('Help');
  // No Feedback row any more, and no keyboard button.
  await expect(side(page).locator('.ib-side-foot').getByRole('button', { name: 'Feedback', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-shortcut-map-button]')).toHaveCount(0);

  await row.getByRole('button', { name: 'Settings' }).focus();
  await page.keyboard.press('Tab');
  await expect(row.locator('[data-accounts-nav]')).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await focused(page)).toBe('?');
  await page.keyboard.press('Tab');
  expect(await focused(page)).toBe('theme');

  await help(page).focus();
  await page.keyboard.press('Enter');
  await expect(menu(page)).toBeVisible();
  await expect(menu(page)).toHaveAccessibleName('Help');
  const rows = await menu(page).locator('[data-help-item]').evaluateAll((els) => els.map((el) => el.getAttribute('data-help-item')));
  expect(rows.filter((r) => r !== 'whats-new' && r !== 'tour')).toEqual(['shortcuts', 'docs', 'feedback', 'questions', 'connect', 'new-inbox']);
  expect(rows.indexOf('shortcuts')).toBeLessThan(rows.indexOf('docs'));
  expect(await focused(page)).toBe(rows[0]);
  await expect(menu(page).locator('[data-help-version]')).toHaveText(/^Plannotator \S+$/);
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  expect(await focused(page)).toBe('?');
});

test('Feedback opens on Message, Common questions on its tab, Keyboard shortcuts the map; each closes back to "?"', async ({ browser }) => {
  const page = await world(browser);
  const dialog = page.locator('dialog[open]');

  await pick(page, 'feedback');
  await expect(page.locator('[data-feedback-message]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await focused(page)).toBe('?');

  await pick(page, 'questions');
  await expect(page.locator('[data-feedback-tab="questions"]')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('[data-feedback-tab="questions"]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await focused(page)).toBe('?');

  await pick(page, 'shortcuts');
  await expect(page.locator('[data-dialog="shortcut-map"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-dialog="shortcut-map"]')).toHaveCount(0);
  expect(await focused(page)).toBe('?');
});

test('an older layout that hid Feedback and the keyboard button reads as Help hidden; light/dark stays and `?` still opens the map', async ({ browser }) => {
  const page = await world(browser, {
    inboxSidebar: {
      top: ['search', 'new-message', 'inbox', 'plans', 'board', 'scheduled', 'artifacts', 'reviews', 'drafts'],
      bottom: ['copy-prompt', 'feedback', 'usage', 'settings'],
      hidden: ['feedback', 'shortcuts'],
    },
    inboxSidebarRev: 3,
  });
  await expect(side(page).locator('.ib-setrow [data-theme-toggle]')).toBeVisible();
  await expect(help(page)).toHaveCount(0);

  await side(page).locator('[data-sidebar-item="settings"]').click({ button: 'right' });
  await expect(page.locator('[data-sidebar-toggle="help"]')).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('[data-sidebar-toggle="theme"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('[data-sidebar-toggle="feedback"], [data-sidebar-toggle="shortcuts"]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.locator('body').click({ position: { x: 900, y: 600 } });
  await page.keyboard.press('Shift+Slash');
  await expect(page.locator('[data-dialog="shortcut-map"]')).toBeVisible();
});
