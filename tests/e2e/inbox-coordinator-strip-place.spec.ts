/**
 * The coordinator's Threads never move down under the person because the Artifacts strip came later: a chat whose strip
 * showed before draws its place with the rows, on a computer and a phone, after a reload and when reopened after news.
 */
import { expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { png } from './phone-touch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(resolve(__dirname, '../..'), '.local/plannotator'));
const LATE = 700;
let root = '';
let dataDir = '';
let folder = '';
let chat = '';
let base = '';
const workers: string[] = [];

async function say(session: string, args: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'send_message', arguments: { project_path: folder, agent_host: 'claude-code', agent_session: session, ...args } } }),
  });
  const id = /msg_[0-9A-Z]{26}/.exec(await res.text())?.[0];
  expect(id).toBeTruthy();
  return id!;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  root = inboxScratch('plannotator-co-strip-');
  dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' } }));
  const run = spawnSync(binary, ['inbox', '--background'], {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: {
      PATH: '/usr/bin:/bin', HOME: root, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: root, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_EXPERIMENTAL: 'coordinator',
      PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    },
  });
  expect(run.status, run.stderr).toBe(0);
  rememberInboxOf(dataDir);
  base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  const post = async (path: string, body: object) => {
    const res = await fetch(`${base}/api/inbox/${path}`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    expect(res.status, await res.text()).toBe(200);
  };
  await post('settings', { notifications: { dismissed: true } });
  folder = scratchProject(join(root, 'src'), 'harbor');
  writeFileSync(join(folder, 'landing.png'), png(1200, 760, [59, 91, 219]));
  chat = await say('ses-desk', { subject: 'Release desk', body: 'Watching the release.' });
  const { serverSession } = (await (await fetch(`${base}/api/inbox/health`)).json()) as { serverSession: string };
  await post('coordinators', { serverSession, thread_id: chat, name: 'Release desk' });
  for (let i = 0; i < 4; i++) {
    workers.push(await say(`ses-worker-${i}`, { subject: `Part ${i + 1} of the release`, body: 'It is in.', ...(i ? {} : { attachments: [join(folder, 'landing.png')] }) }));
    await post('coordinator', { by: { host: 'claude-code', session: 'ses-desk' }, verb: 'adopt', thread: workers[i] });
  }
});
test.afterAll(async () => { await removeInboxScratch(root); });

/** From now on: where the first worker's row is, in every frame it is drawn. */
const WATCH = `(() => {
  const seen = (window.__tops = []);
  const look = () => {
    const row = [...document.querySelectorAll('[data-coordinator-list] .ib-co-group li')].find((el) => el.getBoundingClientRect().height > 0);
    if (row) seen.push(Math.round(row.getBoundingClientRect().top));
    requestAnimationFrame(look);
  };
  look();
})()`;
const tile = '[data-coordinator-list] [data-co-strip-tile]';

async function openList(page: Page, phone: boolean) {
  await page.evaluate(`void (location.hash = '#thread=${chat}')`);
  await expect(page.locator(`section.ib-pane[data-thread-id="${chat}"]`)).toBeVisible();
  if (phone) await page.locator('[data-co-phone-toggle]').click();
}
async function rowsStayed(page: Page) {
  await expect(page.locator(tile)).toBeVisible();
  await page.waitForTimeout(400);
  const tops = await page.evaluate<number[]>('window.__tops');
  expect(tops.length).toBeGreaterThan(5);
  expect([...new Set(tops)]).toHaveLength(1);
}

for (const [size, viewport] of [['a computer', { width: 1900, height: 1000 }], ['a phone', { width: 390, height: 844 }]] as const) {
  test(`${size}: the rows are drawn where they stay, whenever the artifacts come`, async ({ browser }) => {
    const phone = viewport.width < 500;
    const context = await browser.newContext({ viewport, ...(phone ? { hasTouch: true } : {}) });
    const page = await context.newPage();
    await page.goto(base);
    await openList(page, phone);
    await expect(page.locator(tile)).toBeVisible();
    await page.route((url) => url.pathname === '/api/inbox/artifacts', async (route) => { await new Promise((done) => setTimeout(done, LATE)); await route.continue().catch(() => {}); });

    await test.step('after a reload', async () => {
      await page.goto('about:blank');
      await page.goto(base);
      await page.evaluate(WATCH);
      await openList(page, phone);
      await rowsStayed(page);
    });
    await test.step('reopened after news', async () => {
      await page.evaluate(`void (location.hash = '')`);
      await expect(page.locator(`section.ib-pane[data-thread-id="${chat}"]`)).toBeHidden();
      await say('ses-desk', { reply_to: chat, body: 'Still watching.' });
      await page.waitForTimeout(800);
      await page.evaluate('window.__tops.length = 0');
      await openList(page, phone);
      await rowsStayed(page);
    });
    await context.close();
  });
}
