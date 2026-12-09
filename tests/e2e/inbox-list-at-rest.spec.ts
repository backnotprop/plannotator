/**
 * A list nobody is using takes news at once (feedback row 93; packages/inbox/app/listAtRest.ts), proved in a real
 * browser against the compiled binary, with an agent writing through `plannotator inbox mcp` (scripts/inbox-sim.ts):
 *
 * - At rest (no thread open, the rows at the top, no pointer on the list, nothing picked or open, no focus in the
 *   rows): an agent's new thread is drawn in the list straight away, with no "N new · Show" and no light.
 * - The pointer on the list: the same news waits behind "1 new · Show", and the pointer leaving the list brings
 *   nothing in. Back from the background (the tab shown again) with the list at rest, what waited comes in.
 *
 * Build the binary first (see inbox.spec.ts), then `bun run test:e2e:inbox`.
 */

import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));

let world: { url: string; agent: SimAgent; path: string };
let sent = 0;

async function agentStarts(subject: string): Promise<string> {
  sent += 1;
  const reply = await world.agent.send({ project_path: world.path, subject, body: `${subject}. Nothing to answer.`, agent_session: `ses_rest_${sent}` } as Parameters<SimAgent['send']>[0]);
  return String(reply.thread_id);
}

test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1440, height: 900 } });

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-list-at-rest-e2e-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const path = scratchProject(join(root, 'src'), 'harbor');
  world = { url: started.stdout.trim().replace(/\/$/, ''), agent, path };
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

/** The page has its rows and listens: the next agent write reaches it as a record. */
async function loaded(page: Page): Promise<void> {
  await page.goto(world.url);
  await expect(page.locator('.ib-listcol .ib-lbody [data-thread-id]').first()).toBeVisible();
  await page.waitForTimeout(500);
}

test('at rest: a new thread goes straight into the list, with no "N new · Show" and no light', async ({ page }) => {
  await loaded(page);
  const id = await agentStarts('Crane rota for the week');
  await expect(row(page, id).first()).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.locator('.ib-lbody [data-lit]')).toHaveCount(0);
});

test('the pointer on the list: the news waits behind "1 new · Show"; leaving brings nothing in; back to the tab at rest, it comes in', async ({ page }) => {
  await loaded(page);
  await page.locator('.ib-listcol .ib-lbody [data-thread-id]:visible').first().hover();
  const id = await agentStarts('Pilot boarding times');
  await expect(notice(page)).toContainText(/^New from Claude Code: “Pilot boarding times”/);
  await expect(row(page, id)).toHaveCount(0);
  // The pointer leaves the list: still held, a beat later too.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(800);
  await expect(row(page, id)).toHaveCount(0);
  await expect(notice(page)).toHaveCount(1);
  // The tab comes back from the background with the list at rest: what waited comes in.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(row(page, id).first()).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});
