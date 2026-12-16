// MOCK PICTURES ONLY (scratch/compact-action): the "Compact context" mock, made-up data, sandboxed Inbox.
import { expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { markTourDecided } from '../helpers/tour-decided';
import { E2E_GROUP_TIP_SEEN, inboxScratch, rememberInboxOf } from './inbox-scratch';

const repo = resolve(__dirname, '../..');
const binary = join(repo, '.local/plannotator');
const out = '/w/shots';

type Mock = { state: string; pct: number; agent: string } | null;

async function open(browser: Browser, url: string, mock: Mock, opts: { phone?: boolean; sidebar?: boolean } = {}): Promise<Page> {
  const context = await browser.newContext({
    viewport: opts.phone ? { width: 390, height: 844 } : { width: 1900, height: 1000 },
    colorScheme: 'dark',
    deviceScaleFactor: 2,
    ...(opts.phone ? { isMobile: true, hasTouch: true } : {}),
  });
  await context.addInitScript(([m, side]) => {
    (globalThis as any).__compactMock = m;
    document.cookie = `plannotator-inbox-sidebar-open=${side ? 'true' : 'false'}; path=/`;
    try {
      localStorage.setItem('plannotator-inbox-sidebar-open', side ? 'true' : 'false');
    } catch {}
  }, [mock, !!opts.sidebar] as const);
  const page = await context.newPage();
  await page.goto(url);
  return page;
}

async function crop(page: Page, name: string, boxes: ({ x: number; y: number; width: number; height: number } | null)[], pad = 18) {
  const bs = boxes.filter(Boolean) as { x: number; y: number; width: number; height: number }[];
  const x0 = Math.max(0, Math.min(...bs.map((b) => b.x)) - pad);
  const y0 = Math.max(0, Math.min(...bs.map((b) => b.y)) - pad);
  const vp = page.viewportSize()!;
  const x1 = Math.min(vp.width, Math.max(...bs.map((b) => b.x + b.width)) + pad);
  const y1 = Math.min(vp.height, Math.max(...bs.map((b) => b.y + b.height)) + pad);
  await page.screenshot({ path: `${out}/${name}`, clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } });
}

test('compact mock pictures', async ({ browser }) => {
  test.setTimeout(300_000);
  mkdirSync(out, { recursive: true });
  const root = realpathSync(inboxScratch('plannotator-compact-shots-'));
  const home = join(root, 'home');
  const dataDir = join(root, 'data');
  mkdirSync(home, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  markTourDecided(dataDir);
  writeFileSync(join(dataDir, 'config.json'), JSON.stringify({ inboxReveals: { ...E2E_GROUP_TIP_SEEN } }));
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin',
    HOME: home,
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_MACHINE_NAME: 'Studio',
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_INBOX_TAILSCALE: '0',
    PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_SPACES_URL: 'http://127.0.0.1:9',
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, cwd: home, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  rememberInboxOf(dataDir);
  const base = `http://127.0.0.1:${(JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { port: number }).port}`;
  await fetch(`${base}/api/inbox/settings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notifications: { dismissed: true } }) });

  const codex = await SimAgent.connect({ binary, env, name: 'Codex', host: 'codex' });
  await codex.send({ project_path: scratchProject(join(root, 'src'), 'fern-api'), subject: 'Rate limit headers', body: 'Every route now sends `RateLimit-Remaining`. Bob Tully asked for the reset time too; that is in.' });
  const claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const harbor = scratchProject(join(root, 'src'), 'harbor');
  await claude.send({ project_path: harbor, subject: 'Berth schedule import', body: 'Started on the berth schedule import. The old CSV has three date formats; I am reading all three.' });
  const first = await claude.send({ project_path: harbor, subject: 'Webhook retries back off', body: 'Moved the webhook retries onto the queue, with backoff from 2 s up to 5 min.\n\nBob Tully\'s load test passes at 400 requests a second. Next: the dead-letter view.' }, { wakes: true });
  const thread = first.thread_id as string;
  await claude.send({ project_path: harbor, reply_to: first.message_id as string, body: 'The dead-letter view is in: each failed delivery with its last error and a **Replay** button. Charlie Dunn wanted replays capped at 50 a minute, so they are.\n\nWorking on the alert when the dead-letter count passes 100.' }, { wakes: true });

  const token = (JSON.parse(readFileSync(join(dataDir, 'inbox', 'inbox.json'), 'utf8')) as { token: string }).token;
  const wire = JSON.stringify(await claude.readThread(thread));
  const session = /"session":"([^"]+)"/.exec(wire)?.[1] ?? '';
  console.log('session', session);
  let busy = false;
  const poll = () =>
    fetch(`${base}/api/inbox/bridge/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ session, host: 'claude-code', waitMs: 0, busy, project_path: harbor, context: 87, model: 'claude-opus-5-5', effort: 'high' }),
    }).catch(() => {});
  await poll();
  const ticker = setInterval(() => void poll(), 3000);
  const at = `${url}#thread=${thread}`;
  const idle = { state: 'idle', pct: 87, agent: 'Claude Code' };
  const menuShots = async (name: string, mock: Mock) => {
    const page = await open(browser, at, mock);
    await page.locator('[data-thread-more]').first().waitFor();
    await page.waitForTimeout(1500);
    await page.locator('[data-thread-more]').first().click();
    const menu = page.locator('[data-thread-menu]').first();
    await menu.waitFor();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${name}.png` });
    await crop(page, `${name}-crop.png`, [await menu.boundingBox(), await page.locator('[data-thread-more]').first().boundingBox()]);
    await page.context().close();
  };
  await menuShots('01-today-thread-menu', null);
  await menuShots('02-compact-in-thread-menu', idle);

  const lineShots = async (name: string, state: string) => {
    const page = await open(browser, at, { ...idle, state });
    const line = page.locator('[data-compact-line]').first();
    await line.waitFor();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${out}/${name}.png` });
    const lb = (await line.boundingBox())!;
    await crop(page, `${name}-crop.png`, [{ x: lb.x - 30, y: lb.y - 120, width: 900, height: lb.height + 120 }], 0);
    await page.context().close();
  };
  busy = true;
  await poll();
  await lineShots('03-waits-for-working-agent', 'waiting');
  busy = false;
  await poll();
  await lineShots('04-compacting', 'compacting');
  await lineShots('05-compacted', 'done');
  await lineShots('06-could-not', 'failed');

  // Phone: the thread's ⋯ sheet.
  {
    const page = await open(browser, at, idle, { phone: true });
    await page.locator('[data-thread-more]').first().waitFor();
    await page.waitForTimeout(1500);
    await page.locator('[data-thread-more]').first().click();
    await page.locator('[data-thread-menu]').first().waitFor();
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${out}/07-phone-thread-menu.png` });
    await page.context().close();
  }
  // Rival: the sidebar agent's ⋯ (the row whose hover card says "Context 87% used").
  {
    const page = await open(browser, at, idle, { sidebar: true });
    const more = page.locator('[data-agent-more]').first();
    await page.locator('[data-sidebar-agent]').first().waitFor();
    await page.waitForTimeout(1500);
    const rows = await page.locator('[data-sidebar-agent]').allInnerTexts();
    console.log('sidebar agents:', JSON.stringify(rows));
    const row = page.locator('[data-sidebar-agent]', { hasText: 'Claude Code' }).first();
    await row.locator('.ib-name').first().hover();
    await page.waitForTimeout(1200);
    const tip = page.locator('[data-agent-tip]').first();
    if (await tip.isVisible().catch(() => false)) {
      await page.screenshot({ path: `${out}/09-rival-hover-card.png` });
      await crop(page, '09-rival-hover-card-crop.png', [await tip.boundingBox(), await row.boundingBox()]);
    }
    await row.hover();
    await row.locator('[data-agent-more]').click();
    const menu = page.locator('[data-agent-menu]').first();
    await menu.waitFor();
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/08-rival-sidebar-agent-menu.png` });
    await crop(page, '08-rival-sidebar-agent-menu-crop.png', [await menu.boundingBox(), await row.boundingBox()]);
    void more;
    await page.context().close();
  }
  clearInterval(ticker);
  await claude.close().catch(() => {});
  await codex.close().catch(() => {});
});
