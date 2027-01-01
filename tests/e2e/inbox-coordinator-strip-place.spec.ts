/**
 * The coordinator's Threads never move down under the person because the Artifacts strip came later: a chat whose strip
 * showed before draws its place with the rows, on a computer and a phone, after a reload, when reopened after news, when
 * the read fails, and in a linked Inbox while the coordinator's computer is away.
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
let folder = '';
let chat = '';
let base = '';
const workers: string[] = [];
let studio = { root: '', base: '', cli: (..._args: string[]) => '' };

function startInbox(name: string) {
  const at = inboxScratch(`plannotator-co-strip-${name.toLowerCase()}-`);
  const dataDir = join(at, 'data');
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ theme: { mode: 'dark', light: 'plannotator', dark: 'plannotator' } }));
  const cli = (...args: string[]) => {
    const run = spawnSync(binary, ['inbox', ...args], {
      cwd: at, encoding: 'utf8', timeout: 60_000,
      env: {
        PATH: '/usr/bin:/bin', HOME: at, PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_TEST_SANDBOX: at, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_EXPERIMENTAL: 'coordinator', PLANNOTATOR_MACHINE_NAME: name,
        PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_NOTES: '0', PLANNOTATOR_UPDATE_CHECK: '0', NO_ANON_PING: '1', PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
      },
    });
    expect(run.status, run.stderr).toBe(0);
    return run.stdout.trim();
  };
  cli('--background');
  rememberInboxOf(dataDir);
  return { root: at, cli, base: `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}` };
}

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
  ({ root, base } = startInbox('Laptop'));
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
test.afterAll(async () => { for (const at of [studio.root, root]) if (at) await removeInboxScratch(at); });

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
async function rowsStayed(page: Page, shown = tile) {
  await expect(page.locator(shown)).toBeVisible();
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
    await test.step('the read fails', async () => {
      await page.route((url) => url.pathname === '/api/inbox/artifacts', async (route) => { await new Promise((done) => setTimeout(done, LATE)); await route.fulfill({ status: 500, json: { error: 'no' } }).catch(() => {}); });
      await page.goto('about:blank');
      await page.goto(base);
      await page.evaluate(WATCH);
      const failed = page.waitForResponse((res) => res.url().includes('/api/inbox/artifacts') && res.status() === 500);
      await openList(page, phone);
      await failed;
      await rowsStayed(page, '[data-coordinator-list] [data-co-strip]');
    });
    await context.close();
  });
}

test("a linked Inbox, the coordinator's computer away: its empty answer moves no row and is not taken for no artifacts", async ({ browser }) => {
  test.setTimeout(120_000);
  studio = startInbox('Studio');
  const laptopOffer = await (await fetch(`${base}/api/inbox/machines/offer`, { method: 'POST', body: '{}' })).json() as { link: string };
  studio.cli('link', laptopOffer.link, '--address', base, '--back', studio.base);
  await fetch(`${studio.base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });
  type Machines = { machines: { id: string; self?: boolean; state: string }[] };
  const laptop = async () => ((await (await fetch(`${studio.base}/api/inbox/machines`, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).json()) as Machines).machines.find((m) => !m.self);
  await expect.poll(async () => (await laptop())?.state, { timeout: 30_000 }).toBe('online');
  const { id } = (await laptop())!;

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  await page.goto(studio.base);
  await openList(page, true);
  await expect(page.locator(tile)).toBeVisible();
  // The chat is open and its Threads are not yet when Laptop goes: the strip asks only once they show.
  await page.goto('about:blank');
  await page.goto(studio.base);
  await page.evaluate(`void (location.hash = '#thread=${chat}')`);
  await expect(page.locator(`section.ib-pane[data-thread-id="${chat}"]`)).toBeVisible();
  await removeInboxScratch(root);
  root = '';
  await expect.poll(async () => (await laptop())?.state, { timeout: 60_000 }).not.toBe('online');

  // Studio's own answer to an ask it never made while Laptop was here: one more thread id than it kept a page for.
  const answers: { artifacts: unknown[]; machines?: Record<string, { away: boolean }> }[] = [];
  await page.route((url) => url.pathname === '/api/inbox/artifacts', async (route) => {
    const url = new URL(route.request().url());
    url.searchParams.set('threads', `${url.searchParams.get('threads')},msg_01KBZ0000000000000000000AA`);
    const response = await route.fetch({ url: url.href });
    answers.push(await response.json());
    await new Promise((done) => setTimeout(done, LATE));
    await route.fulfill({ response }).catch(() => {});
  });
  await page.evaluate(WATCH);
  await page.locator('[data-co-phone-toggle]').click();
  await expect.poll(() => answers.length).toBeGreaterThan(1);
  await page.waitForTimeout(LATE);
  expect(answers[0]).toMatchObject({ artifacts: [], machines: { [id]: { away: true } } });
  await rowsStayed(page, '[data-coordinator-list] [data-co-strip]');
  expect(await page.evaluate<string>(`localStorage.getItem('plannotator-inbox-coordinator-strips')`)).toContain('coo_');
  await context.close();
});
