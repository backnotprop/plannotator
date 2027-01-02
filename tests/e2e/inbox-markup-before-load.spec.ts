/**
 * Drawing on a picture that is still arriving (a slow line, a linked computer's picture), proved against the compiled
 * binary under a temp data dir, in Chromium on a desktop (1440 × 900):
 * - Mark up while the picture's bytes are still coming in (its size is known and it shows, its load has not fired):
 *   strokes drawn anywhere on it land where they were drawn. The drawing area used to stay the canvas's default
 *   300 × 150 until the load, so a stroke begun outside the picture's top-left 300 × 150 was lost.
 * - The kept copy is the whole picture, opaque, with the strokes on it at the picture's own scale (it is shown scaled
 *   down here, 1600 × 1000 in a 70vh-tall box).
 *
 * The picture's bytes are slowed with the DevTools protocol's network throttling (the browser cache off, so the drawing
 * screen fetches it again rather than reuse the viewer's copy).
 *
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-markup-before-load.spec.ts`.
 * PNGs land in PLANNOTATOR_MARKUP_BEFORE_LOAD_SHOTS (default .local/proof/markup-before-load).
 */

import { chromium, expect, test, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { png } from './phone-touch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = resolve(process.env.PLANNOTATOR_MARKUP_BEFORE_LOAD_SHOTS ?? join(repo, '.local/proof/markup-before-load'));

const WIDTH = 1600;
const HEIGHT = 1000;
/** Bytes a second while the drawing screen fetches the picture: its ~57 KB take several seconds. */
const SLOW_LINE = 8 * 1024;

async function world() {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-markup-before-load-');
  const dataDir = join(root, 'data');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'ingest');
  const dir = join(project, 'files');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'chart.png'), png(WIDTH, HEIGHT, [60, 130, 240]));
  const agent = await SimAgent.connect({ binary, env, name: 'Claude', host: 'claude-code' });
  const sent = await agent.send({ project_path: project, subject: 'Latency chart', attachments: ['files/chart.png'], body: 'Latency chart: have a look.' });
  return { root, url, agent, thread: sent.thread_id as string, file: (sent.attachments as { id: string }[])[0]!.id };
}

async function shot(page: Page, name: string) {
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** The strokes, as fractions of the picture: each begins outside its top-left 300 × 150 on screen but the first. */
const STROKES: [number, number][][] = [
  [[0.05, 0.08], [0.3, 0.12]],
  [[0.55, 0.15], [0.95, 0.2]],
  [[0.2, 0.85], [0.85, 0.75]],
  [[0.7, 0.4], [0.72, 0.9]],
];

test('a picture still arriving: strokes drawn anywhere on it land where they were drawn, on the whole opaque picture', async () => {
  const w = await world();
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${w.url}#thread=${w.thread}&file=${w.file}`);
    await expect(page.locator('[data-image-zoom-stage] img')).toBeVisible();

    // From here the picture comes slowly, and never from the cache.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: SLOW_LINE, uploadThroughput: -1 });

    await page.locator('[data-markup-open]').first().click();
    const img = page.locator('[data-pn-image-annotator-stage] img');
    // Its size is known and it shows, and it has not finished: the moment this is about.
    await page.waitForFunction(() => {
      const el = document.querySelector<HTMLImageElement>('[data-pn-image-annotator-stage] img');
      return !!el && el.naturalWidth > 0 && el.clientWidth > 0 && !el.complete;
    });
    const box = (await img.boundingBox())!;
    // Shown scaled down (70vh tall), so the kept copy's strokes are at the picture's own scale, not the screen's.
    expect(box.width).toBeLessThan(WIDTH);
    for (const s of STROKES) {
      await page.mouse.move(box.x + s[0]![0] * box.width, box.y + s[0]![1] * box.height);
      await page.mouse.down();
      await page.mouse.move(box.x + s[1]![0] * box.width, box.y + s[1]![1] * box.height, { steps: 12 });
      await page.mouse.up();
    }
    expect(await img.evaluate((el: HTMLImageElement) => el.complete), 'drawn before the picture finished').toBe(false);
    await shot(page, 'drawn-while-arriving');
    await page.locator('[data-pn-image-annotator-stage] button[aria-label="Save"]').click();
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

    const kept = page.locator('[data-markup-kept] img').first();
    await expect(kept).toBeVisible({ timeout: 60_000 });
    await shot(page, 'kept');
    const read = await kept.evaluate(async (el: HTMLImageElement, strokes) => {
      const pic = new Image();
      pic.src = el.src;
      await pic.decode();
      const c = document.createElement('canvas');
      c.width = pic.naturalWidth;
      c.height = pic.naturalHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(pic, 0, 0);
      const red = (fx: number, fy: number) => {
        // A 9 × 9 window on the point: the pen is a few picture pixels wide; a stroke that missed is far outside it.
        const x0 = Math.max(0, Math.round(fx * c.width) - 4);
        const y0 = Math.max(0, Math.round(fy * c.height) - 4);
        const data = ctx.getImageData(x0, y0, 9, 9).data;
        for (let i = 0; i < data.length; i += 4) if (data[i]! > 200 && data[i + 1]! < 110 && data[i + 2]! < 110) return true;
        return false;
      };
      // Each stroke's middle, where the pointer passed.
      const middles = strokes.map(([a, b]) => red((a![0] + b![0]) / 2, (a![1] + b![1]) / 2));
      const corner = ctx.getImageData(c.width - 2, c.height - 2, 1, 1).data;
      return { width: c.width, height: c.height, middles, cornerAlpha: corner[3], cornerBlue: corner[2]! > corner[0]! };
    }, STROKES);
    expect({ width: read.width, height: read.height }).toEqual({ width: WIDTH, height: HEIGHT });
    expect(read.middles, 'every stroke lands where it was drawn').toEqual(STROKES.map(() => true));
    // The picture itself is in the kept copy (the blue gradient, opaque), not only the strokes.
    expect(read.cornerAlpha).toBe(255);
    expect(read.cornerBlue).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await browser.close().catch(() => {});
    await w.agent.close().catch(() => {});
    await removeInboxScratch(w.root);
  }
});
