/**
 * Getting a pull request's or an issue's address out of the Inbox, in a real browser against the compiled binary under
 * a temp PLANNOTATOR_DATA_DIR and HOME (Chromium and WebKit). The hover card, the thread's list and the link preview
 * are answered by the spec (made-up repository); `gh` and `glab` are signed-out fakes, so no forge is reached.
 *
 * What regresses: a drag over an address alone on its line carried the link away, so nothing could be selected; a
 * drag that selects opens the link when it ends; Copy link missing from, or putting another address on the clipboard
 * from, the card in a message, the hover card or the thread's list; its "Copied" drawn under the card it is on, or widening a phone's page.
 *
 * Pictures go to .local/proof/copy-ref-link. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type BrowserContextOptions, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, E2E_LAUNCH_OFF, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = join(repo, '.local/proof/copy-ref-link');

const REPO = 'charlie-dunn/harbor';
const PULL = `https://github.com/${REPO}/pull/412`;
const RECEIPTS = `https://github.com/${REPO}/pull/415`;
const ISSUE = `https://github.com/${REPO}/issues/398`;
const TITLES: Record<number, string> = { 412: 'Retry the dock sync when the token expires', 415: 'Keep receipts when the sync retries', 398: 'The dock list stays empty after the token expires' };
const BODY = ['The dock sync retry is ready for you.', '', PULL, '', 'It closes this issue:', '', ISSUE, '', `The receipts change in ${RECEIPTS} can wait until tomorrow.`].join('\n');
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

let world: { url: string; thread: string; project: string; claude: SimAgent };

test.beforeAll(async () => {
  test.setTimeout(180_000);
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  mkdirSync(shots, { recursive: true });
  const root = inboxScratch('plannotator-copy-ref-link-');
  const dataDir = join(root, 'data');
  markTourDecided(dataDir);
  const past = '2026-10-01T10:00:00.000Z';
  writeFileSync(join(dataDir, 'update-state.json'), JSON.stringify({ inboxVersion: '0.0.0-dev' }));
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      ...JSON.parse(readFileSync(join(dataDir, 'config.json'), 'utf8')),
      ...E2E_LAUNCH_OFF,
      theme: { mode: 'system', light: 'plannotator', dark: 'plannotator' },
      inboxNotifications: { dismissed: true },
      inboxAgentNotes: { offered: true, asked: ['claude-code', 'codex', 'opencode', 'pi', 'gemini', 'qwen', 'cursor'] },
      inboxSound: { dialogShownFor: '0.0.0-dev' },
      inboxListIntro: { shownAt: past, version: 2 },
      inboxVoiceIntro: { shownAt: past },
      inboxReveals: { ...E2E_GROUP_TIP_SEEN, lastShownAt: past, sidebar_tip: { shownAt: past } },
    }),
  );
  for (const dir of ['claude', 'codex', 'xdg']) mkdirSync(join(root, dir), { recursive: true });
  const stubs = join(root, 'stubs');
  mkdirSync(stubs, { recursive: true });
  for (const name of ['gh', 'glab', 'open', 'xdg-open']) {
    writeFileSync(join(stubs, name), `#!/bin/sh\nexit ${name.startsWith('g') ? 1 : 0}\n`);
    chmodSync(join(stubs, name), 0o755);
  }
  const env: Record<string, string> = {
    PATH: `${stubs}:${process.env.PATH ?? ''}`,
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_ANON_PING: '1',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_TEST_SANDBOX: '1',
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
    XDG_CONFIG_HOME: join(root, 'xdg'),
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  rememberInboxOf(dataDir);
  const project = scratchProject(join(root, 'src'), 'harbor');
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const sent = await claude.send({ project_path: project, subject: 'Dock sync retry', body: BODY, pulls: [PULL, RECEIPTS] });
  world = { url: started.stdout.trim(), thread: sent.thread_id as string, project: (sent.project as { id: string }).id, claude };
});

test.afterAll(async () => {
  try {
    await world?.claude.close();
  } finally {
    await removeInboxScratch();
  }
});

/** The thread open, every read of a forge or a page answered here, and what the page copies kept in `window.copied`. */
async function open(browser: Browser, options: BrowserContextOptions = {}) {
  const context = await browser.newContext({ viewport: { width: 1900, height: 1000 }, colorScheme: 'light', reducedMotion: 'reduce', ...options });
  await context.addInitScript(() => {
    const kept = window as unknown as { copied: string[] };
    kept.copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => void kept.copied.push(text) } });
    // Ctrl+C / Cmd+C: what the page put in the copy event.
    window.addEventListener('copy', (e) => void kept.copied.push(e.clipboardData?.getData('text/plain') ?? ''));
  });
  await context.route('https://github.com/**', (route) => route.fulfill({ contentType: 'text/html', body: 'the forge' }));
  const page = await context.newPage();
  const wire = (n: number) => ({
    id: `${world.thread}:${n}`, project_id: world.project, thread_id: world.thread, pull: `github.com/${REPO}#${n}`, url: `https://github.com/${REPO}/pull/${n}`,
    added_by: { kind: 'agent', session: 'ses_sim', host: 'claude-code', name: 'Claude Code' }, added_at: ago(5), state: 'open', title: TITLES[n],
    base: 'main', head: `b${n}`, read_at: ago(0.1), platform: 'github', host: 'github.com', repo: REPO, number: n, label: `#${n}`, ref: `${REPO}#${n}`, checks: null, review: null,
  });
  await page.route((u) => u.pathname === `/api/inbox/threads/${world.thread}/pulls`, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { pulls: [412, 415].map(wire), groups: [{ kind: 'related', pulls: [412, 415].map((n) => `github.com/${REPO}#${n}`) }], removed: [] } })
      : route.fallback(),
  );
  await page.route((u) => u.pathname === '/api/inbox/link-preview', (route) => route.fulfill({ status: 404, json: {} }));
  await page.route((u) => u.pathname === '/api/inbox/ref', (route) => {
    const url = new URL(route.request().url()).searchParams.get('url') ?? '';
    const n = Number(/(\d+)$/.exec(url)?.[1]);
    const kind = url.includes('/issues/') ? 'issue' : 'pull';
    return route.fulfill({
      json: {
        ok: true, fetchedAt: Date.now(),
        data: {
          platform: 'github', kind, repo: REPO, number: n, url, title: TITLES[n], state: 'open', author: { login: 'charlie-dunn', avatarUrl: null }, createdAt: ago(96), updatedAt: ago(3),
          closedAt: null, labels: [], assignees: [], comments: 2, bodyCut: false, lastComment: null, linked: [],
          body: kind === 'issue' ? 'After an hour the dock list is empty until the page is loaded again.' : 'The dock sync gave up after the first 401 and left the list empty until the next reload. This change retries the sync once the token is refreshed.',
          ...(kind === 'pull' ? { pull: { base: 'main', head: `b${n}`, additions: 148, deletions: 37, files: 6, review: null, checks: null } } : {}),
        },
      },
    });
  });
  await page.goto(`${world.url}#thread=${world.thread}`);
  await expect(lone(page, PULL)).toHaveAttribute('data-link-card', 'failed', { timeout: 30_000 });
  return { context, page };
}

const lone = (page: Page, url: string) => page.locator('[data-link-card]', { has: page.locator(`a[href="${url}"]`) });
const hoverCard = (page: Page) => page.locator('[data-ref-card]');
const copied = (page: Page) => page.evaluate(() => (window as unknown as { copied: string[] }).copied);
/** Copy link pressed: the address is on the clipboard and "Copied" shows, over whatever card the button is on. */
async function press(page: Page, button: ReturnType<Page['locator']>, url: string) {
  await button.click();
  expect((await copied(page)).at(-1)).toBe(url);
  const said = page.locator('[data-pn-tooltip]', { hasText: 'Copied' });
  await expect(said).toBeVisible();
  await expect.poll(() => said.evaluate((el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return hit === null || el.contains(hit) || getComputedStyle(el).pointerEvents === 'none' ? 'on top' : hit.outerHTML.slice(0, 120); })).toBe('on top');
  await expect(said).toHaveCount(0);
}

test('on a phone, Copied fades without widening the page or moving the sheet it is on', async ({ browser }) => {
  // With motion: the tooltip is on screen while it fades.
  const { context, page } = await open(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });
  await page.locator(`[data-message-id] a[href="${RECEIPTS}"]`).tap();
  await expect(hoverCard(page).locator('[data-ref-card-state]')).toBeVisible();
  for (const button of [hoverCard(page).locator('[data-copy-link]'), lone(page, PULL).locator('[data-copy-link]')]) {
    await page.evaluate(() => {
      const seen = window as unknown as { widest: number; looking: number };
      cancelAnimationFrame(seen.looking);
      seen.widest = 0;
      const look = () => {
        seen.widest = Math.max(seen.widest, document.documentElement.scrollWidth, ...[...document.querySelectorAll('[data-pn-tooltip]')].map((el) => Math.ceil(el.getBoundingClientRect().right)));
        seen.looking = requestAnimationFrame(look);
      };
      look();
    });
    await button.tap();
    await expect(page.locator('[data-pn-tooltip]', { hasText: 'Copied' })).toBeVisible();
    await expect(page.locator('[data-pn-tooltip]')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as unknown as { widest: number }).widest)).toBeLessThanOrEqual(390);
    if (await hoverCard(page).count()) {
      await page.keyboard.press('Escape');
      await expect(hoverCard(page)).toHaveCount(0);
    }
  }
  await context.close();
});

test('pictures', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium');
  for (const [name, options] of [['desk', {}], ['dark', { colorScheme: 'dark' }], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]] as const) {
    const { context, page } = await open(browser, options);
    const shot = async (what: string) => {
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(shots, `${name}-${what}.png`) });
    };
    if (name !== 'phone') {
      const sidebar = page.locator('[data-sidebar="trigger"]:visible').first();
      if (await sidebar.count()) await sidebar.click();
      await page.waitForTimeout(500);
      // On Copy link, not on the link itself, so the hover card stays away.
      const copy = lone(page, PULL).locator('[data-copy-link]');
      if (await copy.count()) await copy.hover();
    }
    await shot('message');
    if (name === 'phone') await page.locator(`[data-message-id] a[href="${RECEIPTS}"]`).tap();
    else await page.locator(`[data-message-id] a[href="${RECEIPTS}"]`).hover();
    await expect(hoverCard(page).locator('[data-ref-card-state]')).toBeVisible();
    await shot('hover-card');
    await page.keyboard.press('Escape');
    await expect(hoverCard(page)).toHaveCount(0);
    await page.locator('[data-pr-button]').first().click();
    const row = page.locator('[data-pr-row]').first();
    await expect(row).toBeVisible();
    if (name !== 'phone') await row.hover();
    await shot('list');
    await context.close();
  }
});

for (const [what, url] of [['a pull request', PULL], ['an issue', ISSUE]] as const) {
  test(`${what}'s address is selected by a drag, which opens nothing; a click still opens it`, async ({ browser }) => {
    const { context, page } = await open(browser);
    const opened: string[] = [];
    context.on('page', (p) => opened.push(p.url()));
    const card = lone(page, url);
    const from = (await card.locator('.ib-lcard-title').boundingBox())!;
    const to = (await card.locator('.ib-lcard-host').boundingBox())!;
    await page.mouse.move(from.x + 1, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 60, from.y + from.height / 2, { steps: 5 });
    await page.mouse.move(to.x + to.width - 4, to.y + to.height / 2, { steps: 10 });
    expect(await page.evaluate(() => getSelection()!.toString())).toBe(url.replace('https://', ''));
    await page.mouse.up();
    await page.waitForTimeout(700);
    expect(opened).toEqual([]);
    // Let go, the words are the person's to copy or comment on, as any words of a message.
    await page.screenshot({ path: join(shots, `selected-${url === PULL ? 'pull' : 'issue'}-${test.info().project.name}.png`) });
    await expect(page.locator('[data-pn-annotation-toolbar-row]')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(async () => (await copied(page)).at(-1)).toBe(url.replace('https://', ''));
    await page.keyboard.press('Escape');
    const [tab] = await Promise.all([context.waitForEvent('page'), card.locator('a').click({ position: { x: 60, y: 40 } })]);
    await expect(tab).toHaveURL(url);
    await context.close();
  });
}

test('Copy link: the card in a message, the hover card and the list each give the whole address', async ({ browser }) => {
  const { context, page } = await open(browser);
  for (const url of [PULL, ISSUE]) await press(page, lone(page, url).locator('[data-copy-link]'), url);
  await page.mouse.move(2, 2);
  await page.locator(`[data-message-id] a[href="${RECEIPTS}"]`).hover();
  await press(page, hoverCard(page).locator('[data-copy-link]'), RECEIPTS);
  await page.keyboard.press('Escape');
  await expect(hoverCard(page)).toHaveCount(0);
  await page.locator('[data-pr-button]').first().click();
  const row = page.locator('[data-pr-row]').nth(1);
  await row.hover();
  await press(page, row.locator('[data-copy-link]'), RECEIPTS);
  await expect(page.locator('[data-pr-popover]')).toBeVisible();
  await context.close();
});

test('on a touch screen Copy link is there without a hover', async ({ browser }) => {
  const { context, page } = await open(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const button = lone(page, PULL).locator('[data-copy-link]');
  await expect(button).toHaveCSS('opacity', '1');
  await button.tap();
  expect((await copied(page)).at(-1)).toBe(PULL);
  await context.close();
});
