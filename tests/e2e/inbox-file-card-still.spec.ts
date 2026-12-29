/**
 * While a file is worked on, the line under its name is built from dots letter by letter. The letters that are there
 * stand still: at every step of the loop their pixels are the same. (Each step was once its own copy of the text on a
 * line of a fractional height, and the letters jumped by a pixel several times a second.)
 */
import { devices, expect, test, webkit, type Browser, type BrowserContext } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';

const builtBinary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(__dirname, '../../.local/plannotator'));
const STEP_MS = 140;
let url = '';
let file = '';
let thread = '';
let agent: SimAgent | undefined;

test.beforeAll(async () => {
  const root = inboxScratch('plannotator-inbox-file-card-still-');
  mkdirSync(join(root, 'home'));
  const env = { PATH: process.env.PATH ?? '', HOME: join(root, 'home'), PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0', PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_NOTES: '0' };
  const started = spawnSync(builtBinary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'harbour');
  file = join(project, 'plan.md');
  writeFileSync(file, '# Night plan\n\nThe quay closes at ten.\n');
  agent = await SimAgent.connect({ binary: builtBinary, env, name: 'Claude', host: 'claude-code' });
  thread = (await agent.send({ project_path: project, subject: 'Night plan', body: 'The plan.', attachments: ['plan.md'] })).thread_id;
});

test.afterAll(async () => {
  try {
    await agent?.close().catch(() => {});
  } finally {
    await removeInboxScratch();
  }
});

async function lettersStandStill(context: BrowserContext, text: string): Promise<void> {
  const page = await context.newPage();
  await page.goto(`${url}#thread=${thread}`);
  const card = page.locator('.ib-att-t[data-attachment-name="plan.md"]').last();
  await expect(card).toBeVisible();
  await page.waitForTimeout(1500);
  writeFileSync(file, text);
  const words = card.locator('.ib-card-words');
  await expect(words).toBeVisible();
  await page.waitForTimeout(1000);
  const line = (await words.boundingBox())!;
  const letters = await card.evaluate((el) => {
    const node = el.querySelector('.ib-card-words > span > span:last-child')!.firstChild!;
    const range = document.createRange();
    return Array.from(node.textContent!, (_, i) => {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const { left, right } = range.getBoundingClientRect();
      return { left, right };
    });
  });
  for (const at of [0, Math.floor(letters.length / 2)]) {
    const seen = new Set<string>();
    for (let step = 0; step < 22; step += 1) {
      if (Math.floor((step / 14) * letters.length) < at + 2) continue;
      await card.evaluate((el, time) => {
        for (const each of el.querySelector('.ib-card-words')!.getAnimations({ subtree: true })) {
          each.pause();
          each.currentTime = time;
        }
        return new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      }, step * STEP_MS + STEP_MS / 2);
      const clip = { x: letters[at]!.left, y: Math.floor(line.y) - 2, width: Math.max(2, letters[at]!.right - letters[at]!.left), height: 22 };
      seen.add((await page.screenshot({ clip })).toString('base64'));
    }
    expect(seen.size, `letter ${at + 1} of the line has one place`).toBe(1);
  }
  await page.close();
}

test('a letter that is there stands still on a desktop, at 1x and 2x', async ({ browser }: { browser: Browser }) => {
  for (const deviceScaleFactor of [1, 2]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor });
    await lettersStandStill(context, `# Night plan\n\nThe quay closes at ${deviceScaleFactor + 8}.\n`);
    await context.close();
  }
});

test('and on a phone (WebKit)', async () => {
  const browser = await webkit.launch({ args: [] });
  try {
    const context = await browser.newContext({ ...devices['iPhone 15'] });
    await lettersStandStill(context, '# Night plan\n\nThe quay closes at midnight.\n');
  } finally {
    await browser.close();
  }
});
