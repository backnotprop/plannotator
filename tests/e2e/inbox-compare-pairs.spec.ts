/**
 * A question's before and after in the lightbox (packages/inbox/ComparePictures.tsx), against the compiled binary, on a
 * computer and a phone, in Chromium and WebKit: either picture opens the pair, named by its place; Side by side, Swipe
 * and Onion skin, the last one kept; both pictures at one scale however it is zoomed, two sizes too; left and right go
 * pair by pair, then to the card's other pictures; the arrow keys and a finger on the swipe line move the line, never
 * the page; Escape closes the menu first; the same in Decide, whose dialog is modal. A passed-up card and a linked
 * computer's window: inbox-coordinator-questions.spec.ts.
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
import { finger, pinch, png } from './phone-touch';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(resolve(__dirname, '../..'), '.local/plannotator'));

const BODY = [
  ':::question',
  'Use the new header and footer?',
  '',
  'Where: Homepage, the **header**.',
  'Before: ![The header today](shots/header-today.png)',
  'After: ![The new header](shots/header-new.png)',
  'Where: Homepage, the footer',
  'Before: ![The footer today](shots/footer-today.png)',
  'After: ![The new footer](shots/footer-new.png)',
  'Where: Homepage, the banner',
  'Before: none',
  'After: ![The new banner](shots/banner.png)',
  '',
  '- [ ] Use both — ![Both](shots/both.png)',
  '- [ ] Keep today',
  ':::',
].join('\n');

/** Two sizes in the footer: 900 × 600 today, 900 × 300 after. */
const SHOTS: Record<string, [number, number]> = { 'header-today': [900, 600], 'header-new': [900, 600], 'footer-today': [900, 600], 'footer-new': [900, 300], banner: [900, 300], both: [900, 600] };

let url = '';
let thread = '';
let agent: SimAgent;

test.beforeAll(async () => {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-compare-pairs-');
  const env = { PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: join(root, 'data'), PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_INBOX_CONNECT: '0' };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'web-app');
  mkdirSync(join(project, 'shots'), { recursive: true });
  for (const [i, [name, [width, height]]] of Object.entries(SHOTS).entries()) writeFileSync(join(project, 'shots', `${name}.png`), png(width, height, [40 + i * 35, 200 - i * 25, 120]));
  agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  thread = (await agent.send({ project_path: project, subject: 'New homepage', body: BODY })).thread_id as string;
});

test.afterAll(async () => {
  await agent?.close().catch(() => {});
  await removeInboxScratch();
});

const viewer = (page: Page) => page.locator('[data-image-lightbox]');
const label = (page: Page) => viewer(page).locator('[data-lightbox-pill]');
const menu = (page: Page) => viewer(page).locator('[data-image-view-menu]');
const stage = (page: Page, mode: string) => viewer(page).locator(`[data-compare-pictures="${mode}"]`);
/** Where the two pictures are drawn now. */
const drawn = async (page: Page) => {
  const [a, b] = [viewer(page).locator('[data-image-layer="old"]'), viewer(page).locator('[data-image-layer="new"]')];
  return [(await a.boundingBox())!, (await b.boundingBox())!] as const;
};
const line = async (page: Page) => Number(await viewer(page).getByRole('slider', { name: 'Swipe between before and after' }).getAttribute('aria-valuenow'));

for (const one of [
  { name: 'a computer, Chromium', browser: 'chromium' as const, phone: false, context: { viewport: { width: 1900, height: 1000 } } },
  { name: 'a computer, WebKit', browser: 'webkit' as const, phone: false, context: { viewport: { width: 1900, height: 1000 } } },
  { name: 'a Pixel 7, Chromium', browser: 'chromium' as const, phone: true, context: devices['Pixel 7'] },
  { name: 'an iPhone 15, WebKit', browser: 'webkit' as const, phone: true, context: devices['iPhone 15'] },
])
  test(`${one.name}: a question's before and after open as a pair, in three views that zoom as one`, async () => {
    const browser = await (one.browser === 'webkit' ? webkit.launch({ args: [] }) : chromium.launch());
    try {
      const { defaultBrowserType: _, ...context } = one.context as (typeof devices)[string];
      const page = await (await browser.newContext(context)).newPage();
      const errors: string[] = [];
      // WebKit reports the window's own reads cut off by a navigation (page.goto) as "… due to access control
      // checks": not an error of the page.
      page.on('pageerror', (error) => {
        if (!/due to access control checks/.test(error.message)) errors.push(error.message);
      });
      await page.goto(`${url}#thread=${thread}`);
      const after = page.getByRole('button', { name: 'Open the picture: After, The new header' });
      await after.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      const press = (what: ReturnType<Page['locator']>) => (one.phone ? what.tap() : what.click());
      const view = async (name: string) => {
        await press(menu(page));
        // The phone's sheet slides up: its item is pressed where it comes to rest, as a finger would.
        await page.locator('[data-image-view-popup]').evaluate(async (sheet) => {
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          await Promise.all(sheet.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => undefined)));
        });
        await press(page.getByRole('menuitemradio', { name }));
        await expect(page.locator('[data-image-view-popup]')).toHaveCount(0);
      };

      // Side by side first: the same size, side by side on the computer, one above the other on the phone.
      await press(after);
      await expect(label(page)).toHaveAccessibleName(/^1 of 4, Homepage, the header\./);
      await expect(stage(page, 'side')).toBeVisible();
      await expect.poll(async () => (await drawn(page))[0].width).toBeGreaterThan(one.phone ? 300 : 600);
      let [a, b] = await drawn(page);
      expect(b.width).toBeCloseTo(a.width, 0);
      if (one.phone) expect(b.y).toBeGreaterThan(a.y + a.height);
      else expect(b.x).toBeGreaterThan(a.x + a.width);

      // Zoomed in on one, the other follows: one scale, the same part of it.
      const offset = { x: b.x - a.x, y: b.y - a.y };
      // A phone has no side buttons: the list under the name.
      const step = async (by: 1 | -1) => {
        if (!one.phone) return viewer(page).locator(by === 1 ? '[data-lightbox-next]' : '[data-lightbox-prev]').click();
        const at = Number(/^(\d) of/.exec((await label(page).getAttribute('aria-label')) ?? '')?.[1]);
        await label(page).tap();
        await viewer(page).getByRole('gridcell').nth(at - 1 + by).tap();
        await expect(label(page)).toHaveAccessibleName(new RegExp(`^${at + by} of 4`));
      };
      const fit = async () => {
        await press(viewer(page).locator('[data-lightbox-more] > button'));
        await press(viewer(page).locator('[data-lightbox-fit]'));
      };
      if (one.phone && one.browser === 'chromium') await pinch(page, [{ x: a.x + 120, y: a.y + 90 }, { x: a.x + 160, y: a.y + 90 }], [{ x: a.x + 60, y: a.y + 90 }, { x: a.x + 220, y: a.y + 90 }]);
      else if (one.phone) await fit();
      else {
        await page.mouse.move(a.x + 200, a.y + 150);
        await page.keyboard.down('Control');
        for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -120);
        await page.keyboard.up('Control');
      }
      await expect.poll(async () => (await drawn(page))[0].width).toBeGreaterThan(a.width * 1.3);
      await page.waitForTimeout(300);
      const was = a.width;
      [a, b] = await drawn(page);
      expect(b.width).toBeCloseTo(a.width, 0);
      expect(b.x - a.x).toBeCloseTo(offset.x, 0);
      expect(b.y - a.y).toBeCloseTo(offset.y, 0);
      await fit();
      await expect.poll(async () => Math.abs((await drawn(page))[0].width - was)).toBeLessThan(2);

      // Swipe: one over the other, and the line moves by pointer and by key, never the page.
      await view('Swipe');
      await expect(stage(page, 'swipe')).toBeVisible();
      await expect.poll(() => line(page)).toBe(50);
      await page.waitForTimeout(300);
      [a, b] = await drawn(page);
      expect([b.x, b.y, b.width]).toEqual([a.x, a.y, a.width]);
      if (one.phone) {
        const touch = await finger(page, one.browser);
        await touch.down(a.x + a.width * 0.5, a.y + a.height / 2, -a.width * 0.3, 0, 12);
        await touch.up();
        // The WebKit finger sends touch events only; an iPhone sends these beside them.
        if (one.browser === 'webkit')
          await page.evaluate(([x, y, dx]) => {
            const at = document.elementFromPoint(x!, y!)!;
            const send = (type: string, px: number) => at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 5, pointerType: 'touch', isPrimary: true, clientX: px, clientY: y }));
            send('pointerdown', x!);
            for (let i = 1; i <= 8; i++) send('pointermove', x! + (dx! * i) / 8);
            send('pointerup', x! + dx!);
          }, [a.x + a.width * 0.5, a.y + a.height / 2, -a.width * 0.3]);
      } else {
        await page.mouse.move(a.x + a.width * 0.5, a.y + a.height / 2);
        await page.mouse.down();
        await page.mouse.move(a.x + a.width * 0.2, a.y + a.height / 2, { steps: 8 });
        await page.mouse.up();
      }
      await expect.poll(() => line(page)).toBeLessThan(26);
      expect(await line(page)).toBeGreaterThan(14);
      await page.waitForTimeout(400);
      await expect(label(page)).toHaveAccessibleName(/^1 of 4/);
      const at = await line(page);
      await viewer(page).getByRole('slider', { name: 'Swipe between before and after' }).focus();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => line(page)).toBe(at + 1);
      await expect(label(page)).toHaveAccessibleName(/^1 of 4/);

      // The next pair keeps the view; its two sizes stand at one scale, from the same corner.
      await step(1);
      await expect(label(page)).toHaveAccessibleName(/^2 of 4, Homepage, the footer\./);
      await expect(stage(page, 'swipe')).toBeVisible();
      await page.waitForTimeout(300);
      [a, b] = await drawn(page);
      expect([b.x, b.y, b.width]).toEqual([a.x, a.y, a.width]);
      expect(b.height).toBeCloseTo(a.height / 2, 0);

      // Onion skin: the slider fades, by key too.
      await view('Onion skin');
      const fade = viewer(page).getByRole('slider', { name: 'After opacity' });
      await fade.focus();
      await page.keyboard.press('Home');
      await expect(viewer(page).locator('[data-image-layer="new"]')).toHaveCSS('opacity', '0');
      await expect(label(page)).toHaveAccessibleName(/^2 of 4/);

      // Nothing there before: one picture, with no view to pick. Then the choice's own.
      await step(1);
      await expect(label(page)).toHaveAccessibleName(/^3 of 4, Homepage, the banner\./);
      await expect(menu(page)).toHaveCount(0);
      await step(1);
      await expect(label(page)).toHaveAccessibleName(/^4 of 4, A · Use both\./);

      // Escape closes the menu, then the lightbox, back on the picture pressed; opened again, the view is the last one.
      for (let i = 0; i < 2; i++) await step(-1);
      await press(menu(page));
      await expect(page.locator('[data-image-view-popup]')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-image-view-popup]')).toHaveCount(0);
      await expect(viewer(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(viewer(page)).toHaveCount(0);
      await expect(after).toBeFocused();
      await expect(page.locator('input[data-question-control]:checked')).toHaveCount(0);
      await page.reload();
      await press(page.getByRole('button', { name: 'Open the picture: Now, The header today' }));
      await expect(label(page)).toHaveAccessibleName(/^1 of 4/);
      await expect(stage(page, 'onion')).toBeVisible();
      await viewer(page).locator('[data-lightbox-close]').click();

      // Decide, a modal dialog: the pair and its menu stand in it.
      await page.goto('about:blank');
      await page.goto(`${url}#thread=${thread}`);
      await press(page.locator('section.ib-pane [data-open-questions]'));
      await press(page.locator('[data-thread-decide]'));
      const decide = page.locator('[data-decision-mode]');
      await expect(decide).toBeVisible();
      await press(decide.getByRole('button', { name: 'Open the picture: After, The new footer' }));
      await expect(label(page)).toHaveAccessibleName(/^2 of 4, Homepage, the footer\./);
      await view('Side by side');
      await expect(stage(page, 'side')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(viewer(page)).toHaveCount(0);
      await expect(decide).toBeVisible();
      expect(errors).toEqual([]);
    } finally {
      await browser.close().catch(() => {});
    }
  });
