/**
 * The zoom on a question's picture in an ordinary thread, against the compiled binary, on a computer and a phone, in
 * Chromium and WebKit: as in v0.29.37 it opens the thread's file viewer over that question's options only (never the
 * message's other pictures or another question's), named by its option, with the comment box and pen; arrow keys step
 * and stop at the ends; Escape closes it and nothing is picked. The lightbox is the coordinator's chat's, a passed-up
 * card's, an agent's tab's and a linked computer's window: inbox-coordinator-questions.spec.ts. Decide:
 * inbox-decision-mode.spec.ts.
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
import { png } from './phone-touch';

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

const pane = (page: Page) => page.locator('[data-attachment-pane]');
const caption = (page: Page) => page.locator('[data-option-caption]');

for (const one of [
  { name: 'a computer, Chromium', browser: 'chromium' as const, phone: false, context: { viewport: { width: 1900, height: 1000 } } },
  { name: 'a computer, WebKit', browser: 'webkit' as const, phone: false, context: { viewport: { width: 1900, height: 1000 } } },
  { name: 'a Pixel 7, Chromium', browser: 'chromium' as const, phone: true, context: devices['Pixel 7'] },
  { name: 'an iPhone 15, WebKit', browser: 'webkit' as const, phone: true, context: devices['iPhone 15'] },
])
  test(`${one.name}: the zoom on an option opens over this question's options (a computer: the lightbox, the viewer one step away; a phone: the viewer), with the comment box and pen`, async () => {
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

      await (one.phone ? zoom.tap() : zoom.click());
      if (!one.phone) {
        const box = page.locator('[data-image-lightbox]');
        await expect(box).toHaveAttribute('aria-label', /, image 2 of 3$/);
        await page.keyboard.press('ArrowRight');
        await expect(box).toHaveAttribute('aria-label', /, image 3 of 3$/);
        // The end: the next question's pictures never follow.
        await page.keyboard.press('ArrowRight');
        await page.waitForTimeout(300);
        await expect(box).toHaveAttribute('aria-label', /, image 3 of 3$/);
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');
        await expect(box).toHaveAttribute('aria-label', /, image 1 of 3$/);
        // The start: not the picture in the text above it.
        await page.keyboard.press('ArrowLeft');
        await page.waitForTimeout(300);
        await expect(box).toHaveAttribute('aria-label', /, image 1 of 3$/);
        await page.keyboard.press('ArrowRight');
        await expect(box).toHaveAttribute('aria-label', /, image 2 of 3$/);
        await page.locator('[data-lightbox-more] > button').click();
        await page.locator('[data-lightbox-open-viewer]').click();
        await expect(box).toHaveCount(0);
      }
      await expect(pane(page)).toHaveAttribute('data-full-view', '');
      await expect(caption(page)).toHaveAttribute('data-option-caption', 'B');
      await expect(caption(page)).toContainText('Quiet hover menu');
      await expect(page.locator('[data-image-lightbox]')).toHaveCount(0);
      // The comment box and its pen, on the picture.
      await expect(pane(page).locator('[data-fcomp]').first()).toBeVisible();
      await expect(pane(page).locator('[data-fcomp-mode]').first()).toBeVisible();
      expect(page.url()).toContain('set=');

      if (!one.phone) {
        await pane(page).locator('[data-image-zoom-stage]').first().focus();
        await page.keyboard.press('ArrowRight');
        await expect(caption(page)).toHaveAttribute('data-option-caption', 'C');
        await page.keyboard.press('Escape');
        await expect(pane(page)).toHaveCount(0);
      }
      await expect(page.locator('input[data-question-control]:checked')).toHaveCount(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close().catch(() => {});
    }
  });
