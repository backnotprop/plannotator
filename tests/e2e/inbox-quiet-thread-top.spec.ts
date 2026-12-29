/**
 * The top of a thread says only what changes the next move. A plain thread has no line above its first message, so
 * nothing there can appear or clear while it is open (a new message, marking it read). A message head leaves "to you"
 * and the thread's own folder unsaid but keeps "to <someone else>". The count, span and start are one press away in
 * ⋯ Details, by keyboard, and its row says whether it is open.
 */
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

let url = '';
let claude: SimAgent;
let bob: SimAgent;
let project = '';
let plain = '';
let plainRoot = '';
let pair = '';

type Send = Parameters<SimAgent['send']>[0];
const pane = (page: Page) => page.locator('section.ib-pane').first();
/** Seen takes room: a clipped screen-reader word is 1 px, and Playwright calls that visible. */
const seen = (el: Element) => { const box = el.getBoundingClientRect(); return box.width > 1 && box.height > 1; };
const firstTop = (page: Page) => pane(page).locator('article.ib-message').first().evaluate((el) => {
  const body = el.closest('.ib-pbody')!;
  return Math.round(el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop);
});

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const root = inboxScratch('plannotator-quiet-top-');
  const dataDir = join(root, 'data');
  for (const dir of [join(root, 'home'), dataDir]) mkdirSync(dir, { recursive: true });
  const home = realpathSync(join(root, 'home'));
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env = {
    PATH: '/usr/bin:/bin', HOME: home, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, cwd: home, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/\/$/, '');
  rememberInboxOf(dataDir);
  const port = (JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port;
  await fetch(`http://127.0.0.1:${port}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  bob = await SimAgent.connect({ binary, env, name: 'Bob Tully', host: 'claude-code' });
  project = scratchProject(join(root, 'src'), 'harbor');
  const first: any = await claude.send({ project_path: project, subject: 'Tide table import', body: 'The February file fails on the leap day.', agent_session: 'ses-quiet-1' } as Send);
  plain = String(first.thread_id);
  plainRoot = String(first.message_id);
  for (const body of ['Found it: day-of-year skips 29 February.', 'March imports clean.']) await claude.send({ project_path: project, reply_to: plainRoot, body, agent_session: 'ses-quiet-1' } as Send);
  const two: any = await claude.send({ project_path: project, subject: 'Berth replay', body: 'Replaying last week.', agent_session: 'ses-quiet-2' } as Send);
  pair = String(two.thread_id);
  await bob.send({ project_path: project, reply_to: String(two.message_id), body: 'I checked Tuesday against the log.', agent_session: 'ses-quiet-bob' } as Send);
});

test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await bob?.close().catch(() => {});
  await removeInboxScratch();
});

async function open(browser: Browser, id: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();
  await page.goto(`${url}#thread=${id}`);
  await expect(pane(page).locator('article.ib-message').last()).toBeVisible({ timeout: 30_000 });
  return page;
}

test('a plain thread has no line above its first message, and nothing there moves while it is open', async ({ browser }) => {
  const page = await open(browser, plain);
  const tall = await pane(page).locator('.ib-pbody').first().evaluate((body) => {
    const first = body.querySelector('article.ib-message')!;
    const found: string[] = [];
    for (const el of Array.from(body.children)) {
      if (el.contains(first)) break;
      const style = getComputedStyle(el);
      if (['absolute', 'fixed', 'sticky'].includes(style.position) || style.display === 'none') continue;
      if (el.getBoundingClientRect().height > 0 || parseFloat(style.marginTop) + parseFloat(style.marginBottom) > 0) found.push(el.outerHTML.slice(0, 120));
    }
    return found;
  });
  expect(tall).toEqual([]);
  expect(await pane(page).locator('[data-thread-meta-rest]').evaluate(seen)).toBe(false);
  await expect(pane(page).locator('[data-thread-meta-rest]')).toHaveText(/3 messages/);
  const before = await firstTop(page);
  await claude.send({ project_path: project, reply_to: plainRoot, body: 'April has one row with a missing height.', agent_session: 'ses-quiet-1' } as Send);
  await expect(pane(page).locator('article.ib-message')).toHaveCount(4, { timeout: 20_000 });
  expect(await firstTop(page)).toBe(before);
  await pane(page).locator('[data-thread-more]').first().click();
  await page.locator('[data-thread-read-item]').click();
  await expect(page.locator('[data-thread-read-item]')).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await firstTop(page)).toBe(before);
  await page.context().close();
});

test('"to you" leaves the eye, "to Bob Tully" stays', async ({ browser }) => {
  const page = await open(browser, pair);
  await pane(page).locator('[data-reply-button]').first().click();
  const box = pane(page).locator('.ib-rbox textarea').first();
  await box.fill('Send me the Tuesday numbers.');
  await pane(page).locator('[data-reply-send]').first().click();
  const own = pane(page).locator('article.ib-message[data-author="person"]').last();
  await expect(own).toBeVisible({ timeout: 20_000 });
  if (await own.locator('[data-fold-head]').count()) await own.locator('.ib-fline').first().waitFor();
  expect(await own.locator('.ib-fl-to').evaluate(seen)).toBe(true);
  await expect(own.locator('.ib-fl-to')).toContainText('to Bob Tully');
  const agentTo = pane(page).locator('article.ib-message[data-author="agent"][data-open] .ib-fl-to').first();
  await expect(agentTo).toHaveText(/to you/);
  expect(await agentTo.evaluate(seen)).toBe(false);
  await page.context().close();
});

test('⋯ Details opens by keyboard and lists the facts the top no longer shows', async ({ browser }) => {
  const page = await open(browser, plain);
  await pane(page).locator('[data-thread-more]').first().focus();
  await page.keyboard.press('Enter');
  const item = page.locator('[data-thread-details-item]');
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('aria-expanded', 'false');
  await item.focus();
  await page.keyboard.press('Enter');
  await expect(item).toHaveAttribute('aria-expanded', 'true');
  const facts = page.locator('[data-thread-details] [data-thread-fact]');
  await expect(facts.first()).toHaveText('Claude Code started this thread in harbor');
  await expect(facts.last()).toHaveText(/^4 messages, /);
  await expect(page.locator('[data-thread-details]')).toContainText('harbor');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-thread-session="ses-quiet-1"] [data-copy-item="session-id"]')).toBeFocused();
  await page.context().close();
});
