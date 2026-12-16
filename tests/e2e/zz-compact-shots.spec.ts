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
  await context.addCookies([{ url, name: 'plannotator-inbox-sidebar-open', value: opts.sidebar ? 'true' : 'false' }]);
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
  test.setTimeout(600_000);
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

  const gemini = await SimAgent.connect({ binary, env, name: 'Gemini', host: 'gemini' });
  const gem = await gemini.send({ project_path: scratchProject(join(root, 'src'), 'fern-api'), subject: 'Pagination cursors', body: 'Cursors are opaque now and expire after an hour. Bob Tully\'s client reads them unchanged.' });
  const claudeAt = `${url}#thread=${thread}`;
  const geminiAt = `${url}#thread=${gem.thread_id as string}`;
  const claudeMock = { state: 'idle', pct: 87, agent: 'Claude Code', can: true };
  const geminiMock = { state: 'idle', pct: 0, agent: 'Gemini', can: false };
  const pane = (p: Page) => p.locator('section.ib-pane');
  const openReply = async (p: Page) => {
    await pane(p).locator('.ib-pfoot').getByRole('button', { name: 'Reply', exact: true }).click();
    const box = pane(p).locator('.ib-rbox textarea').first();
    await box.waitFor();
    await box.click();
    return box;
  };
  const still = async (p: Page) => {
    await p.mouse.move(1300, 160);
    await p.waitForTimeout(700);
  };
  const boxCrop = async (p: Page, name: string) => {
    const list = p.getByRole('listbox').first();
    const lb = (await list.isVisible().catch(() => false)) ? await list.boundingBox() : null;
    await crop(p, name, [await pane(p).locator('.ib-rbox').first().boundingBox(), lb, ((await pane(p).locator('.ib-error').count()) > 0 ? await pane(p).locator('.ib-error').first().boundingBox() : null)]);
  };
  const sidebarOpen = async (p: Page) => console.log('sidebar visible?', await p.locator('[data-agents-section]').first().isVisible().catch(() => false));

  // 1. "/" to Claude Code: /compact after /ship.
  {
    const page = await open(browser, claudeAt, claudeMock);
    await pane(page).locator('.ib-pfoot').waitFor();
    await page.waitForTimeout(1200);
    await openReply(page);
    await page.keyboard.type('/');
    await page.getByRole('option').filter({ hasText: 'Compact Claude Code' }).first().waitFor();
    await still(page);
    await sidebarOpen(page);
    console.log('list:', (await page.getByRole('option').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ')).join(' | '));
    await page.screenshot({ path: `${out}/01-slash-list-claude.png` });
    await boxCrop(page, '01-slash-list-claude-crop.png');
    await page.context().close();
  }
  // 2. "/" to Gemini: no row.
  {
    const page = await open(browser, geminiAt, geminiMock);
    await pane(page).locator('.ib-pfoot').waitFor();
    await page.waitForTimeout(1200);
    await openReply(page);
    await page.keyboard.type('/');
    await page.getByRole('option').first().waitFor();
    await still(page);
    await sidebarOpen(page);
    await page.screenshot({ path: `${out}/02-slash-list-gemini.png` });
    await boxCrop(page, '02-slash-list-gemini-crop.png');
    // 3. Typed anyway: nothing sent, the words stay, the line says why.
    await page.keyboard.press('Escape');
    await page.keyboard.type('compact keep the cursor format notes');
    await page.keyboard.press('Escape').catch(() => {});
    const box = pane(page).locator('.ib-rbox textarea').first();
    if (!(await box.isVisible().catch(() => false))) await openReply(page);
    console.log('box words:', await box.inputValue().catch(() => '?'));
    await page.evaluate(() => window.dispatchEvent(new Event('compact-mock-refuse')));
    await still(page);
    await page.screenshot({ path: `${out}/03-refused-gemini.png` });
    await boxCrop(page, '03-refused-gemini-crop.png');
    await page.context().close();
  }
  // 4. The result under the last message.
  {
    const page = await open(browser, claudeAt, { ...claudeMock, state: 'done' });
    const line = page.locator('[data-compact-line]').first();
    await line.waitFor();
    await still(page);
    await sidebarOpen(page);
    await page.screenshot({ path: `${out}/04-compacted.png` });
    const lb = (await line.boundingBox())!;
    await crop(page, '04-compacted-crop.png', [{ x: lb.x - 40, y: lb.y - 130, width: 1150, height: lb.height + 130 }], 16);
    await page.context().close();
  }
  // 5. Phone: "/" to Claude Code.
  {
    const page = await open(browser, claudeAt, claudeMock, { phone: true });
    await pane(page).locator('.ib-pfoot').waitFor();
    await page.waitForTimeout(1200);
    await openReply(page);
    await page.keyboard.type('/');
    await page.getByRole('option').filter({ hasText: 'Compact Claude Code' }).first().waitFor();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${out}/05-phone-slash-list.png` });
    await page.context().close();
  }
  await gemini.close().catch(() => {});
  await claude.close().catch(() => {});
  await codex.close().catch(() => {});
});
