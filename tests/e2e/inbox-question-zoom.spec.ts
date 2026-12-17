/**
 * The zoom on a question's picture in an ordinary thread (packages/inbox/choicePictures.tsx), against the compiled
 * binary, on a computer and a phone, in Chromium and WebKit: the lightbox over the whole window, through this question's
 * options only (never the message's other pictures or another question's), each named by its option; arrow keys,
 * buttons and a swipe step, and stop at the ends; Escape gives focus back to the zoom pressed and nothing scrolled; the
 * address never changes and nothing is picked. The coordinator's chat, a passed-up card, an agent's tab and a linked
 * computer's window: inbox-coordinator-questions.spec.ts. Decide: inbox-decision-mode.spec.ts.
 *
 * Build the binary first (see inbox.spec.ts).
 */
import { chromium, devices, expect, test, webkit, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { finger, png } from './phone-touch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(resolve(__dirname, '../..'), '.local/plannotator'));

const BODY = [
  'Today:\n\n![Today](shots/today.png)',
  '',
  ':::question',
  'Which menu should ship?',
  '',
  '- [ ] Gmail-style menu — ![One](shots/a.png)',
  '- [ ] Quiet hover menu — ![Two](shots/b.png)',
  '- [ ] Copy icon — ![Three](shots/c.png)',
  ':::',
  '',
  ':::question',
  'Which colour?',
  '',
  '- [ ] Teal — ![Teal](shots/teal.png)',
  '- [ ] Plum — ![Plum](shots/plum.png)',
  ':::',
].join('\n');

let url = '';
let thread = '';
let agent: SimAgent;

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-question-zoom-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'web-app');
  mkdirSync(join(project, 'shots'), { recursive: true });
  for (const [i, name] of ['today', 'a', 'b', 'c', 'teal', 'plum'].entries()) writeFileSync(join(project, 'shots', `${name}.png`), png(900, 600, [40 + i * 35, 200 - i * 25, 120]));
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  thread = (await agent.send({ project_path: project, subject: 'Menu designs', body: BODY })).thread_id as string;
});

test.afterAll(async () => {
  await agent?.close().catch(() => {});
  await removeInboxScratch();
});

const viewer = (page: Page) => page.locator('[data-image-lightbox]');
const label = (page: Page) => viewer(page).locator('[data-lightbox-pill]');

for (const one of [
  { name: 'a computer, Chromium', browser: 'chromium' as const, phone: false, context: { viewport: { width: 1900, height: 1000 } } },
  { name: 'a computer, WebKit', browser: 'webkit' as const, phone: false, context: { viewport: { width: 1900, height: 1000 } } },
  { name: 'a Pixel 7, Chromium', browser: 'chromium' as const, phone: true, context: devices['Pixel 7'] },
  { name: 'an iPhone 15, WebKit', browser: 'webkit' as const, phone: true, context: devices['iPhone 15'] },
])
  test(`${one.name}: the zoom on an option opens the lightbox over this question's options, and closes to the same spot`, async () => {
    const browser = await (one.browser === 'webkit' ? webkit.launch({ args: [] }) : chromium.launch());
    try {
      const { defaultBrowserType: _, ...context } = one.context as (typeof devices)[string];
      const page = await (await browser.newContext(context)).newPage();
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(`${url}#thread=${thread}`);
      const zoom = page.getByRole('button', { name: 'Zoom: Two', exact: true });
      await zoom.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      const address = page.url();
      const spot = await zoom.boundingBox();
      const press = () => (one.phone ? zoom.tap() : zoom.click());

      await press();
      await expect(label(page)).toHaveAccessibleName(/^2 of 3, B · Quiet hover menu/);
      expect(await viewer(page).boundingBox()).toEqual({ x: 0, y: 0, ...page.viewportSize()! });
      await expect(page.locator('[data-attachment-pane]')).toHaveCount(0);

      await page.keyboard.press('ArrowRight');
      await expect(label(page)).toHaveAccessibleName(/^3 of 3, C · Copy icon/);
      // The end: the next question's pictures never follow.
      await page.keyboard.press('ArrowRight');
      await expect(label(page)).toHaveAccessibleName(/^3 of 3, C · Copy icon/);
      await viewer(page).locator('[data-lightbox-prev]').click();
      await viewer(page).locator('[data-lightbox-prev]').click();
      await expect(label(page)).toHaveAccessibleName(/^1 of 3, A · Gmail-style menu/);
      // The start: not the picture in the text above it.
      await page.keyboard.press('ArrowLeft');
      await expect(label(page)).toHaveAccessibleName(/^1 of 3, A · Gmail-style menu/);

      await page.keyboard.press('Escape');
      await expect(viewer(page)).toHaveCount(0);
      await expect(zoom).toBeFocused();
      expect(await zoom.boundingBox()).toEqual(spot);
      expect(page.url()).toBe(address);
      await expect(page.locator('input[data-question-control]:checked')).toHaveCount(0);

      if (one.phone) {
        await press();
        const touch = await finger(page, one.browser);
        const area = (await viewer(page).locator('[data-lightbox-swipe]').boundingBox())!;
        await touch.down(area.x + area.width * 0.75, area.y + area.height * 0.4, -area.width * 0.5, 0);
        await touch.up();
        await expect(label(page)).toHaveAccessibleName(/^3 of 3, C · Copy icon/);
        await page.waitForTimeout(400);
        await touch.down(area.x + area.width / 2, area.y + area.height * 0.3, 0, area.height * 0.45);
        await touch.up();
        await expect(viewer(page)).toHaveCount(0);
        expect(page.url()).toBe(address);
      }
      expect(errors).toEqual([]);
    } finally {
      await browser.close().catch(() => {});
    }
  });
