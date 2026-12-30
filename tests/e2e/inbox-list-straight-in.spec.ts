/**
 * Settings' "Put new messages straight into the list" and the line's one-time tip (packages/inbox/app/heldTip.tsx,
 * packages/inbox/data/actions/straightIn.ts), proved in a real browser against the compiled binary, with an agent
 * writing through `plannotator inbox mcp` (scripts/inbox-sim.ts):
 *
 * - Off (the default): an agent's new thread waits behind "New from … · Show", as it always has, and the tip hangs from
 *   the line once. Its Turn on brings the held thread in, the line goes, and the setting is on (config.json and
 *   Settings' switch).
 * - On: the next new thread is drawn in the list straight away, with no line.
 * - Off again from Settings: the line is back, and the tip never shows again, a reload too.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const DAY = 24 * 60 * 60 * 1000;

let world: { url: string; agent: SimAgent; path: string; config: string };
let sent = 0;

async function agentStarts(subject: string): Promise<string> {
  sent += 1;
  const reply = await world.agent.send({ project_path: world.path, subject, body: `${subject}. Nothing to answer.`, agent_session: `ses_straight_${sent}` } as Parameters<SimAgent['send']>[0]);
  return String(reply.thread_id);
}

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1440, height: 900 } });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-list-straight-in-e2e-');
  const config = join(root, 'data', 'config.json');
  // The tip not seen yet (every other world has it seen), and a person past their first day (a release build's tenure).
  const saved = JSON.parse(readFileSync(config, 'utf8')) as { inboxReveals?: Record<string, unknown> };
  const { held_tip: _seen, ...reveals } = saved.inboxReveals ?? {};
  const past = new Date(Date.now() - 3 * DAY).toISOString();
  writeFileSync(config, JSON.stringify({ ...saved, inboxReveals: reveals, inboxSnoozeIntro: { firstUseAt: past, shownAt: past } }));
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const path = scratchProject(join(root, 'src'), 'harbor');
  world = { url: started.stdout.trim().replace(/\/$/, ''), agent, path, config };
  for (const subject of ['Dock schedule drafted', 'Berth map updated', 'Tide table checked']) await agentStarts(subject);
});

test.afterAll(async () => {
  try {
    await world?.agent.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

const row = (page: Page, id: string) => page.locator(`.ib-listcol .ib-lbody [data-thread-id="${id}"]`);
const notice = (page: Page) => page.locator('[data-inbox-notice]');
const tip = (page: Page) => page.locator('[data-held-tip]');
const savedOn = () => (JSON.parse(readFileSync(world.config, 'utf8')) as { inboxStraightIn?: boolean }).inboxStraightIn;

/** The page has its rows and listens: the next agent write reaches it as a record. */
async function loaded(page: Page, hash = ''): Promise<void> {
  await page.goto(`${world.url}/${hash}`);
  await expect(page.locator('.ib-listcol .ib-lbody [data-thread-id]').first()).toBeVisible();
  await page.waitForTimeout(500);
}

test('off: the news waits behind the line and the tip hangs from it; Turn on brings it in and turns the setting on', async ({ page }) => {
  await loaded(page);
  const id = await agentStarts('Crane rota for the week');
  await expect(notice(page)).toContainText(/^New from Claude Code: “Crane rota for the week”/);
  await expect(row(page, id)).toHaveCount(0);
  await expect(tip(page)).toContainText('Want new messages to just appear in the list?');
  // It takes no focus from what the person is doing.
  await expect(tip(page).locator(':focus')).toHaveCount(0);
  await tip(page).getByRole('button', { name: 'Turn on' }).click();
  await expect(row(page, id).first()).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(tip(page)).toHaveCount(0);
  await expect.poll(savedOn).toBe(true);
});

test('on: a new thread goes straight into the list, with no line', async ({ page }) => {
  await loaded(page);
  const id = await agentStarts('Pilot boarding times');
  await expect(row(page, id).first()).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test('off again from Settings: the line is back, and the tip never shows again, a reload too', async ({ page }) => {
  await page.goto(`${world.url}/#settings/general`);
  const toggle = page.locator('[data-settings-straight-in] [role="switch"]');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect.poll(savedOn).toBe(false);
  for (const subject of ['Harbour fees updated', 'Fuel dock hours']) {
    await loaded(page);
    const id = await agentStarts(subject);
    await expect(notice(page)).toContainText(subject);
    await expect(row(page, id)).toHaveCount(0);
    await page.waitForTimeout(1_000);
    await expect(tip(page)).toHaveCount(0);
  }
});
