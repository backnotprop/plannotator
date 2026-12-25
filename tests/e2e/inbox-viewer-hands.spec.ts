/**
 * The large viewer under a finger. What regresses: the finger that scrubs a film's line on a phone steps to the next
 * file of the set.
 *
 * In Chromium and WebKit.
 */
import { copyFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { expect, test, type Page } from './inbox-test';
import { base, binary, computer, stopComputers, type Computer } from './linked-computers';
import { finger, png } from './phone-touch';

let laptop: Computer;
let claude: SimAgent;
let project = '';

test.setTimeout(180_000);
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  laptop = await computer('Laptop', { project: 'harbor', subject: 'Hello', body: 'Ready.' });
  project = scratchProject(join(laptop.root, 'code'), 'harbor');
  copyFileSync(resolve(__dirname, '../../packages/inbox/tour/content/film-clip.mp4'), join(project, 'walkthrough.mp4'));
  writeFileSync(join(project, 'orders.png'), png(1200, 800, [90, 120, 200]));
  claude = await SimAgent.connect({ binary, env: laptop.env, name: 'Claude Code', host: 'claude-code' });
});
test.afterAll(async () => {
  await claude?.close().catch(() => {});
  await stopComputers();
});

const viewer = (page: Page) => page.locator('[data-image-lightbox]');

test('a phone: a finger along the film\'s line scrubs and stays on the film', async ({ browser, browserName }) => {
  const sent = (await claude.send({ project_path: project, subject: 'The orders page', thread: 'line', body: 'The film and the page.', attachments: ['walkthrough.mp4', 'orders.png'] })) as { thread_id: string };
  const context = await browser.newContext({ colorScheme: 'dark', reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  await page.goto(`${base(laptop)}/#thread=${sent.thread_id}`);
  await page.locator('.ib-att-t[data-attachment-name="walkthrough.mp4"]').first().click();
  const film = viewer(page).locator('video');
  await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThan(1);
  const hand = await finger(page, browserName as 'chromium' | 'webkit');
  const line = (await viewer(page).locator('[data-film-rail]').boundingBox())!;
  const y = line.y + line.height / 2;
  for (const [from, to] of [[0.85, 0.2], [0.1, 0.8]] as const) {
    await hand.down(line.x + line.width * from, y, line.width * (to - from), 0);
    await hand.up();
    await page.waitForTimeout(500);
    await expect(viewer(page).locator('[data-lightbox-count]')).toHaveText('1 of 2');
  }
  // WebKit's finger here sends touches alone, and the line follows the pointer.
  if (browserName === 'chromium') await expect.poll(() => film.evaluate((v: HTMLVideoElement) => v.currentTime / v.duration)).toBeGreaterThan(0.6);
  await context.close();
});
