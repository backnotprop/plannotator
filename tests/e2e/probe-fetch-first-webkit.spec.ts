/** Probe (not for main): cold-open cost of a thread and a code file, and the update case (#5706), in Chromium and WebKit. */
import { expect, test, type Browser } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const LABEL = process.env.PROBE_LABEL ?? 'build';
let url = '';
let threadId = '';
let claude: SimAgent;

test.beforeAll(async () => {
  const root = inboxScratch('plannotator-probe-ff-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim().replace(/\/+$/, '');
  const project = scratchProject(join(root, 'src'), 'harbor');
  mkdirSync(join(project, 'docs'), { recursive: true });
  writeFileSync(join(project, 'docs', 'app.ts'), '/** Adds two numbers. */\nexport const add = (a: number, b: number) => a + b;\n');
  claude = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const sent = await claude.send({ project_path: project, subject: 'Harbor files', thread: 'harbor', body: 'The files.', attachments: [join(project, 'docs', 'app.ts')] });
  threadId = (sent as { thread_id: string }).thread_id;
});

test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await removeInboxScratch();
});

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

{
  const name = process.env.PROBE_BROWSER ?? 'browser';
  test(`${name}: cold open of a thread and a code file`, async ({ browser }) => {
    test.setTimeout(300_000);
    const rows: Record<string, number>[] = [];
    try {
      for (let i = 0; i < 7; i++) {
        const context = await browser.newContext({ viewport: { width: 1900, height: 1000 } });
        const page = await context.newPage();
        let requests = 0;
        const urls: string[] = [];
        page.on('request', (r) => {
          if (r.url().includes('/assets/')) { requests++; urls.push(new URL(r.url()).pathname); }
        });
        const t0 = Date.now();
        await page.goto(`${url}/#thread=${threadId}`);
        const tile = page.locator('[data-attachment-name="app.ts"]').first();
        await tile.waitFor({ timeout: 30_000 }).catch(async (e) => { console.log('MEASURE no tile at', page.url(), (await page.locator('body').innerText().catch(() => '')).slice(0, 400).replace(/\n/g, ' | ')); throw e; });
        const thread = Date.now() - t0;
        const threadReq = requests;
        const t1 = Date.now();
        await tile.click();
        await expect(page.locator('[data-attachment-pane]').getByText('Adds two numbers').first()).toBeVisible({ timeout: 30_000 });
        const file = Date.now() - t1;
        await page.waitForTimeout(500);
        const timing = await page.evaluate(() => {
          const all = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
          const js = all.filter((e) => /\/assets\/[^/]+\.js/.test(e.name));
          const net = js.filter((e) => e.transferSize > 0);
          const names = net.map((e) => e.name);
          return { js: js.length, jsNet: net.length, jsNetBytes: net.reduce((s, e) => s + e.transferSize, 0), jsDupNet: names.length - new Set(names).size, html: Math.round(((performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.transferSize ?? 0)) };
        });
        rows.push({ thread, file, assetRequests: requests, threadAssetRequests: threadReq, uniqueAssetPaths: new Set(urls).size, ...timing });
        await context.close();
      }
    } finally {
    }
    const keys = Object.keys(rows[0]!);
    console.log(`MEASURE ${LABEL} ${name} median(7): ` + keys.map((k) => `${k}=${median(rows.map((r) => r[k]!))}`).join(' '));
    console.log(`MEASURE ${LABEL} ${name} all thread ms: ${rows.map((r) => r.thread).join(',')} file ms: ${rows.map((r) => r.file).join(',')}`);
  });

  test(`${name}: an old window over a new build whose chunk is gone moves onto the new build`, async ({ browser }) => {
    test.setTimeout(120_000);
    try {
      const context = await browser.newContext({ viewport: { width: 1900, height: 1000 } });
      const page = await context.newPage();
      let gone = false;
      await page.route(/\/assets\/[^/]+\.js(?:[?#].*)?$/, (route) => {
        const req = route.request();
        if (/\/AttachmentPane-/.test(req.url()) || (gone && req.method() === 'HEAD')) return route.fulfill({ status: 404, body: 'Not found' });
        return route.continue();
      });
      await page.goto(`${url}/#thread=${threadId}`);
      const tile = page.locator('[data-attachment-name="app.ts"]').first();
      await tile.waitFor({ timeout: 30_000 }).catch(async (e) => { console.log('MEASURE no tile at', page.url(), (await page.locator('body').innerText().catch(() => '')).slice(0, 400).replace(/\n/g, ' | ')); throw e; });
      gone = true;
      const reload = page.waitForRequest((r) => r.isNavigationRequest() && r.frame() === page.mainFrame(), { timeout: 30_000 });
      await tile.click();
      await reload;
      console.log(`MEASURE ${LABEL} ${name} update case: reloaded onto the new build`);
      await context.close();
    } finally {
    }
  });
}
