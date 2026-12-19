/**
 * On a desktop, a question's picture choices keep clear of the option card
 * (follows "inbox-option-card-phone"; the owner met it on desktop too): at Fit
 * the picture sits wholly above the card, the pan stops exactly at the card,
 * a zoomed picture may still slide under it, stepping between choices never
 * moves the card (it holds the end note's row on every choice), and Hide takes
 * the card with the rest so the picture refits to the whole pane, and so does
 * the comment box's ⌄, the same gather into the corner control (approval
 * "inbox-fullscreen-gather"; one press on it brings the card back). The card is
 * one row (approval "inbox-option-card-lean"): ‹ Previous and Next › that step
 * like [ and ], marked disabled at the ends, the letter, the name (a long one
 * cut with its full name on hover), "Recommended" when there is one. It is one
 * box on every step (the widest name of the set sets its width), so the arrows
 * stay under a still mouse; it lets every pointer through to the picture; a
 * panned picture holds its place when the room around it changes. Zooming
 * in and out and panning to all four edges keep working. A plain picture (no
 * card) keeps today's Fit.
 *
 * Boxes are measured, never fitted to text, so fonts of any runner do. Build
 * the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts inbox-option-card-desktop.spec.ts`.
 */

import { chromium, expect, test, type Browser, type Page } from './inbox-test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { openOptionInFileViewer } from './option-viewer';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { NO_BROWSER } from '../helpers/no-browser';
import { png } from './phone-touch';

const repo = resolve(__dirname, '../..');
const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? join(repo, '.local/plannotator'));
const shots = process.env.PLANNOTATOR_OPTION_CARD_DESKTOP_SHOTS ? resolve(process.env.PLANNOTATOR_OPTION_CARD_DESKTOP_SHOTS) : null;

const QUESTION = [
  ':::question',
  'Where should Back to draft sit?',
  '',
  '- [ ] A tall page — ![Option A](shots/a.png) a tall picture',
  '- [ ] B wide — ![Option B](shots/b.png) a wide picture',
  '- [ ] C A panorama with a very long name that goes on and on about where the quiet link should sit on a waiting thread — ![Option C](shots/c.png) a very wide picture',
  '- [ ] D photo — ![Option D](shots/d.png) a photo',
  '',
  'Recommended: B wide',
  ':::',
].join('\n');

async function world() {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-inbox-optcard-desktop-');
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9',
    PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0',
    PLANNOTATOR_UPDATE_CHECK: '0',
    PLANNOTATOR_INBOX_NOTES: '0',
    CLAUDE_CONFIG_DIR: join(root, 'claude-config'),
  };
  const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
  expect(started.status, started.stderr).toBe(0);
  const url = started.stdout.trim();
  const project = scratchProject(join(root, 'src'), 'web-app');
  mkdirSync(join(project, 'shots'), { recursive: true });
  const pictures: Record<string, [number, number, [number, number, number]]> = {
    a: [600, 1800, [150, 60, 230]],
    b: [1440, 900, [40, 170, 80]],
    c: [2000, 400, [230, 150, 40]],
    d: [1000, 700, [60, 110, 240]],
    plain: [1440, 900, [40, 180, 190]],
  };
  for (const [name, [width, height, hue]] of Object.entries(pictures)) writeFileSync(join(project, 'shots', `${name}.png`), png(width, height, hue));
  const agent = await SimAgent.connect({ binary, env, name: 'Claude Code', host: 'claude-code' });
  const sent = await agent.send({
    project_path: project,
    subject: 'Back to draft',
    thread: 'draft',
    body: ['Four ways to place Back to draft. A mockup is attached too.', '', QUESTION].join('\n'),
    attachments: ['shots/plain.png'],
  });
  const names = await agent.send({
    project_path: project,
    subject: 'Names',
    thread: 'names',
    body: [
      'Four names of very different widths.',
      '',
      ':::question',
      'Which name?',
      '',
      '- [ ] Ok — ![Option A](shots/a.png) short',
      '- [ ] A rather longer name for this one — ![Option B](shots/b.png) long',
      '- [ ] Hi — ![Option C](shots/c.png) short',
      '- [ ] Middling name here — ![Option D](shots/d.png) middling',
      '',
      ':::',
    ].join('\n'),
  });
  return { root, url, agent, thread: sent.thread_id as string, names: names.thread_id as string };
}

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

function layout(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el || el.closest('[inert]') || getComputedStyle(el).visibility === 'hidden') return null;
      const { top, bottom, left, right, width, height } = el.getBoundingClientRect();
      return width === 0 || height === 0 ? null : { top, bottom, left, right };
    };
    return {
      image: box('.ib-imgstage .ib-zoomimg')!,
      stage: box('.ib-imgstage')!,
      card: box('.ib-optcap'),
      scale: parseInt(document.querySelector('[data-image-zoom]')?.textContent?.replace(/\D/g, '') ?? '0', 10),
    };
  });
}
type Layout = Awaited<ReturnType<typeof layout>>;

const atRest = (page: Page) =>
  page.evaluate(async () => {
    const image = document.querySelector('.ib-imgstage .ib-zoomimg')!;
    let still = 0;
    let was = '';
    while (still < 3) {
      await new Promise(requestAnimationFrame);
      const { top, left, width } = image.getBoundingClientRect();
      const now = `${top} ${left} ${width}`;
      const moving = document.getAnimations().some((a) => a instanceof CSSTransition && a.playState === 'running');
      still = !moving && now === was ? still + 1 : 0;
      was = now;
    }
  });

const pane = (page: Page) => page.locator('[data-attachment-pane]');
const caption = (page: Page) => page.locator('[data-option-caption]');

async function open(page: Page, url: string, thread: string, letter: string) {
  await page.goto('about:blank');
  await page.goto(`${url}#thread=${thread}`);
  await expect(page.locator('[data-question-zoom]').first()).toBeVisible();
  await openOptionInFileViewer(page, thread, `Option ${letter}`);
  await expect(pane(page)).toHaveAttribute('data-full-view', '');
  await expect(caption(page)).toHaveAttribute('data-option-caption', letter);
  await expect(pane(page).locator('[data-image-zoom]')).toBeVisible();
  await atRest(page);
}

/** A set opens as a lightbox: its comment box (and its ⌄) waits for Comment. */
async function reach(page: Page) {
  await pane(page).hover();
  await pane(page).getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(pane(page)).toHaveAttribute('data-lightbox', 'reached');
  await atRest(page);
}

async function step(page: Page, key: ']' | '[', letter: string) {
  await page.keyboard.press(key);
  await expect(caption(page)).toHaveAttribute('data-option-caption', letter);
  await atRest(page);
}

const same = (a: Box, b: Box) => {
  for (const side of ['top', 'bottom', 'left', 'right'] as const) expect(Math.abs(a[side] - b[side]), side).toBeLessThan(1.5);
};

const clearOfCard = (l: Layout) => expect(l.image.bottom).toBeLessThanOrEqual(l.card!.top + 0.5);

/** Drags the picture the same way until it stops moving. */
async function panTo(page: Page, side: 'top' | 'bottom' | 'left' | 'right') {
  const dx = side === 'left' ? 120 : side === 'right' ? -120 : 0;
  const dy = side === 'top' ? 120 : side === 'bottom' ? -120 : 0;
  let last = await layout(page);
  const x = (last.stage.left + last.stage.right) / 2;
  const y = (last.stage.top + (last.card?.top ?? last.stage.bottom)) / 2;
  for (let i = 0; i < 60; i++) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
    await atRest(page);
    const now = await layout(page);
    if (Math.abs(now.image.top - last.image.top) < 0.5 && Math.abs(now.image.left - last.image.left) < 0.5) return now;
    last = now;
  }
  return last;
}

async function shot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

for (const { width, height } of [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 1000, height: 700 },
])
  test(`desktop ${width} × ${height}: a picture choice is clear of the card at Fit, zoom and pan work, the card never moves`, async () => {
    test.setTimeout(240_000);
    const { root, url, agent, thread } = await world();
    const browser: Browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));

      // Fit, wide picture: wholly above the card, and the card has the same box on every choice.
      await open(page, url, thread, 'B');
      const fit = await layout(page);
      clearOfCard(fit);
      const card = fit.card!;
      expect(card.bottom - card.top, 'one row').toBeLessThan(60);
      await expect(page.locator('.ib-optcap-main .ib-optcap-letter')).toHaveText('B');
      await expect(page.locator('[data-option-recommended]')).toHaveText('Recommended');
      for (const gone of ['.ib-optcap-q', '.ib-optcap-dots', '[data-option-end]', '.ib-optcap-hold']) await expect(page.locator(gone)).toHaveCount(0);
      await shot(page, `${width}x${height}-B-fit`);

      // Zoom in (Actual size is bigger than the clear space), pan to all four edges; out again to the same Fit.
      await page.locator('[data-image-fit]').click();
      await expect(page.locator('[data-image-zoom-stage]')).toHaveAttribute('data-image-zoom-stage', 'actual');
      await atRest(page);
      const bottom = await panTo(page, 'bottom');
      expect(Math.abs(bottom.image.bottom - card.top), 'the bottom stops at the card').toBeLessThan(1);
      const top = await panTo(page, 'top');
      expect(top.image.top, 'the top reaches the pane').toBeLessThan(top.stage.top + 30);
      const right = await panTo(page, 'right');
      expect(Math.abs(right.image.right - right.stage.right), 'the right edge reaches the pane').toBeLessThan(1);
      const left = await panTo(page, 'left');
      expect(Math.abs(left.image.left - left.stage.left), 'the left edge reaches the pane').toBeLessThan(1);
      await page.locator('[data-image-fit]').click();
      await expect(page.locator('[data-image-zoom-stage]')).toHaveAttribute('data-image-zoom-stage', 'fit');
      await atRest(page);
      same((await layout(page)).image, fit.image);

      // The wheel zooms about the pointer, in and out; zoomed in, the picture slides under the card.
      await page.mouse.move((fit.stage.left + fit.stage.right) / 2, (fit.image.top + fit.image.bottom) / 2);
      await page.keyboard.down('Control');
      for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -200);
      await page.keyboard.up('Control');
      await atRest(page);
      const zoomed = await layout(page);
      expect(zoomed.scale).toBeGreaterThan(fit.scale * 2);
      expect(zoomed.image.bottom, 'under the card').toBeGreaterThan(card.top);
      await shot(page, `${width}x${height}-B-zoomed`);
      await page.keyboard.down('Control');
      for (let i = 0; i < 12; i++) await page.mouse.wheel(0, 200);
      await page.keyboard.up('Control');
      await atRest(page);
      const out = await layout(page);
      expect(out.scale).toBeLessThan(zoomed.scale);

      // Stepping: every picture clear of the card, and the card where it was.
      for (const letter of ['C', 'D']) {
        await step(page, ']', letter);
        const l = await layout(page);
        same(l.card!, card);
        if (letter === 'D') clearOfCard(l);
        // A panorama is as wide as it likes: its height is above the card.
        expect(l.image.bottom).toBeLessThanOrEqual(card.top + 0.5);
      }
      await step(page, '[', 'C');
      await step(page, '[', 'B');
      await step(page, '[', 'A');
      const tall = await layout(page);
      same(tall.card!, card);
      // A tall picture reads from the top, so its lower part starts under the card; a pan brings every part clear.
      expect(tall.image.top).toBeGreaterThanOrEqual(tall.stage.top - 0.5);
      const tallBottom = await panTo(page, 'bottom');
      expect(Math.abs(tallBottom.image.bottom - card.top), 'a tall picture stops at the card').toBeLessThan(1);
      const tallTop = await panTo(page, 'top');
      expect(tallTop.image.top).toBeGreaterThanOrEqual(tallTop.stage.top - 0.5);
      await shot(page, `${width}x${height}-A-bottom-stop`);

      // Hide takes the card with the rest, and the picture refits to the whole pane.
      await step(page, ']', 'B');
      await page.locator('[data-full-view-bar] button[aria-label="Hide tools"]').click();
      await expect(page.locator('[data-tools="tucked"]')).toHaveCount(1);
      await atRest(page);
      const hidden = await layout(page);
      expect(hidden.card).toBeNull();
      expect(hidden.image.bottom).toBeGreaterThan(card.top);
      expect(errors).toEqual([]);
      await context.close();
    } finally {
      await browser.close().catch(() => {});
      await agent.close().catch(() => {});
      await removeInboxScratch(root);
    }
  });

test('a plain picture on a desktop keeps its Fit on the whole pane', async () => {
  const { root, url, agent, thread } = await world();
  const browser: Browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${url}#thread=${thread}`);
    await page.getByRole('button', { name: /plain\.png/ }).first().click();
    await pane(page).locator('[data-full-screen-toggle]').click();
    await expect(pane(page)).toHaveAttribute('data-full-view', '');
    await expect(pane(page).locator('[data-image-zoom]')).toBeVisible();
    await atRest(page);
    const l = await layout(page);
    expect(l.card).toBeNull();
    expect(Math.abs(l.image.top - l.stage.top - (l.stage.bottom - l.image.bottom))).toBeLessThan(1);
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});

for (const { width, height } of [
  { width: 1440, height: 900 },
  { width: 1000, height: 700 },
])
  test(`desktop ${width} × ${height}: the arrows step like [ and ] and rest disabled at the ends, a long name is cut with its full name on hover, the comment box's ⌄ takes the card with the tools`, async () => {
    test.setTimeout(240_000);
    const { root, url, agent, thread } = await world();
    const browser: Browser = await chromium.launch();
    try {
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      const next = page.locator('[data-option-step="next"]');
      const prev = page.locator('[data-option-step="prev"]');
      const heights = new Set<number>();
      const note = async (tall = false) => {
        const l = await layout(page);
        heights.add(Math.round(l.card!.bottom - l.card!.top));
        // A tall picture reads from the top: its lower part starts under the card until panned.
        if (!tall) clearOfCard(l);
        return l;
      };

      // The first option: Previous is disabled and does nothing; Next steps.
      await open(page, url, thread, 'A');
      await note(true);
      await expect(prev).toHaveAttribute('aria-disabled', 'true');
      await expect(next).not.toHaveAttribute('aria-disabled', 'true');
      // aria-disabled, not disabled: focus can stay on it, and a click is let through to do nothing (force: Playwright treats it as disabled).
      await prev.click({ force: true });
      await atRest(page);
      await expect(caption(page)).toHaveAttribute('data-option-caption', 'A');
      await next.click();
      await expect(caption(page)).toHaveAttribute('data-option-caption', 'B');
      await atRest(page);
      await note();
      // Focus stays on the arrow that was used.
      await expect(next).toBeFocused();

      // The long name (C) is cut, whole on hover, and the card is still one row and clear.
      await next.click();
      await expect(caption(page)).toHaveAttribute('data-option-caption', 'C');
      await atRest(page);
      await note();
      const label = page.locator('.ib-optcap-main .ib-optcap-label');
      expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth), 'cut').toBe(true);
      const nameBox = (await label.boundingBox())!;
      await page.mouse.move(nameBox.x + 20, nameBox.y + nameBox.height / 2);
      await page.mouse.move(nameBox.x + 24, nameBox.y + nameBox.height / 2);
      await expect(page.locator('.ib-optcap-tip')).toHaveText(/A panorama with a very long name/);
      await shot(page, `${width}x${height}-C-long-name`);

      // The last option: Next is disabled and does nothing; Previous steps back.
      await next.click();
      await expect(caption(page)).toHaveAttribute('data-option-caption', 'D');
      await atRest(page);
      const last = await note();
      await expect(next).toHaveAttribute('aria-disabled', 'true');
      await next.click({ force: true });
      await atRest(page);
      await expect(caption(page)).toHaveAttribute('data-option-caption', 'D');
      await shot(page, `${width}x${height}-D-last`);
      await prev.click();
      await expect(caption(page)).toHaveAttribute('data-option-caption', 'C');
      await atRest(page);
      expect([...heights], 'one height on every option').toHaveLength(1);

      // The comment box's ⌄ gathers the tools into the corner control (approval "inbox-fullscreen-gather"): the card
      // goes with them and the picture refits to the room it gets; one press on the corner control brings both back.
      await step(page, ']', 'D');
      await reach(page);
      const before = await layout(page);
      await page.locator('[data-fcomp-minimize]').click();
      await expect(page.locator('[data-tools="tucked"]')).toHaveCount(1);
      await expect(page.locator('[data-fcomp-pill]')).toHaveCount(0);
      await expect(caption(page)).toBeHidden();
      await atRest(page);
      const gathered = await layout(page);
      expect(gathered.card).toBeNull();
      expect(gathered.image.bottom).toBeGreaterThan(before.card!.top);
      await shot(page, `${width}x${height}-D-gathered`);
      await page.locator('[data-full-view-handle]').click();
      await expect(page.locator('[data-tools="pinned"]')).toHaveCount(1);
      await expect(caption(page)).toBeVisible();
      await atRest(page);
      const restored = await layout(page);
      same(restored.image, before.image);
      same(restored.card!, before.card!);
    } finally {
      await browser.close().catch(() => {});
      await agent.close().catch(() => {});
      await removeInboxScratch(root);
    }
  });

/** What a person's pointer does to the picture: where it sits and how big, read from the page. */
const scaleOf = async (page: Page) => (await layout(page)).scale;

test('the card is one box on every step, so three clicks on Next with the mouse held still go A, B, C, D', async () => {
  test.setTimeout(240_000);
  const { root, url, agent, names } = await world();
  const browser: Browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const next = page.locator('[data-option-step="next"]');
    const prev = page.locator('[data-option-step="prev"]');
    await open(page, url, names, 'A');
    const boxes: Box[] = [];
    const arrows: { prev: number; next: number }[] = [];
    const measure = async () => {
      const l = await layout(page);
      boxes.push(l.card!);
      const p = (await prev.boundingBox())!;
      const n = (await next.boundingBox())!;
      arrows.push({ prev: Math.round(p.x), next: Math.round(n.x) });
    };
    await measure();
    // The mouse goes to Next once and stays: every click lands on the arrow, whatever the name in front of it.
    const at = (await next.boundingBox())!;
    const x = at.x + at.width / 2;
    const y = at.y + at.height / 2;
    await page.mouse.move(x, y);
    for (const letter of ['B', 'C', 'D']) {
      await page.mouse.click(x, y);
      await expect(caption(page)).toHaveAttribute('data-option-caption', letter);
      await atRest(page);
      await measure();
    }
    for (const box of boxes) same(box, boxes[0]);
    expect(new Set(arrows.map((a) => a.next)).size, 'Next stays put').toBe(1);
    expect(new Set(arrows.map((a) => a.prev)).size, 'Previous stays put').toBe(1);
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});

test('a panned picture holds its place when the room around it changes: Hide, the comment box\'s ⌄, the Reply tab', async () => {
  test.setTimeout(240_000);
  const { root, url, agent, thread } = await world();
  const browser: Browser = await chromium.launch();
  try {
    for (const [width, height] of [
      [1440, 900],
      [1000, 700],
    ] as const) {
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      await open(page, url, thread, 'A');
      // The tall picture reads from the top; scroll it down part of the way (not to its stop, where the new room would move it) and note where it is.
      const stageBox = (await layout(page)).stage;
      await page.mouse.move((stageBox.left + stageBox.right) / 2, 300);
      await page.mouse.wheel(0, 400);
      await atRest(page);
      const top = (await layout(page)).image.top;
      expect(top, 'panned').toBeLessThan(0);
      const holds = async (what: string) => {
        await atRest(page);
        expect(Math.abs((await layout(page)).image.top - top), what).toBeLessThan(1.5);
      };
      await page.locator('[data-full-view-bar] button[aria-label="Hide tools"]').click();
      await expect(page.locator('[data-tools="tucked"]')).toHaveCount(1);
      await holds('Hide');
      await context.close();
      // ⌄ and the Reply tab on a fresh page (Hide left the tools gathered).
      const again = await browser.newContext({ viewport: { width, height } });
      const second = await again.newPage();
      await open(second, url, thread, 'A');
      await reach(second);
      const stage2 = (await layout(second)).stage;
      await second.mouse.move((stage2.left + stage2.right) / 2, 300);
      await second.mouse.wheel(0, 400);
      await atRest(second);
      const where = (await layout(second)).image.top;
      expect(where, 'panned').toBeLessThan(0);
      const holdsNow = async (what: string) => {
        await atRest(second);
        expect(Math.abs((await layout(second)).image.top - where), what).toBeLessThan(1.5);
      };
      await second.locator('[data-fcomp-minimize]').click();
      await expect(second.locator('[data-tools="tucked"]')).toHaveCount(1);
      await holdsNow('⌄');
      await second.locator('[data-full-view-handle]').click();
      await expect(second.locator('[data-tools="pinned"]')).toHaveCount(1);
      await holdsNow('restore');
      await second.getByRole('radio', { name: /Reply/ }).first().click();
      await holdsNow('the Reply tab');
      await again.close();
    }
  } finally {
    await browser.close().catch(() => {});
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});

test('the card lets the pointer through: a pinch or wheel over the name or an arrow zooms or scrolls the picture, a drag from the name pans it', async () => {
  test.setTimeout(240_000);
  const { root, url, agent, thread } = await world();
  const browser: Browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await open(page, url, thread, 'B');
    const centre = async (selector: string) => {
      const box = (await page.locator(selector).first().boundingBox())!;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    // Ctrl + wheel (a trackpad pinch) over each part of the card: the picture zooms, and the page's own zoom is held off.
    for (const selector of ['.ib-optcap-main .ib-optcap-label', '[data-option-step="next"]', '[data-option-step="prev"]', '.ib-optcap-main .ib-optcap-letter']) {
      await page.locator('[data-image-fit]').click();
      await page.locator('[data-image-fit]').click();
      await atRest(page);
      const before = await scaleOf(page);
      const { x, y } = await centre(selector);
      await page.mouse.move(x, y);
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, -300);
      await page.keyboard.up('Control');
      await atRest(page);
      expect(await scaleOf(page), `a pinch over ${selector}`).toBeGreaterThan(before);
    }
    // The arrow still steps on a click.
    await page.locator('[data-option-step="next"]').click();
    await expect(caption(page)).toHaveAttribute('data-option-caption', 'C');
    // A plain wheel over the name scrolls a tall picture, and a drag that starts on the name pans it.
    await step(page, '[', 'B');
    await step(page, '[', 'A');
    const tall = await layout(page);
    const name = await centre('.ib-optcap-main .ib-optcap-label');
    await page.mouse.move(name.x, name.y);
    await page.mouse.wheel(0, 300);
    await atRest(page);
    const wheeled = await layout(page);
    expect(wheeled.image.top, 'a wheel over the name scrolls the tall picture').toBeLessThan(tall.image.top - 50);
    await page.mouse.move(name.x, name.y);
    await page.mouse.down();
    await page.mouse.move(name.x, name.y + 120, { steps: 6 });
    await page.mouse.up();
    await atRest(page);
    expect((await layout(page)).image.top, 'a drag from the name pans it').toBeGreaterThan(wheeled.image.top + 50);
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});

test('the full name of a cut name shows on hover and goes with the step; the last option is said to a screen reader; reduced motion has no fade', async () => {
  test.setTimeout(240_000);
  const { root, url, agent, thread } = await world();
  const browser: Browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1000, height: 700 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await open(page, url, thread, 'C');
    const tip = page.locator('.ib-optcap-tip');
    const label = page.locator('.ib-optcap-main .ib-optcap-label');
    const box = (await label.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    await page.mouse.move(box.x + 24, box.y + box.height / 2);
    await expect(tip).toHaveText(/A panorama with a very long name/);
    // A step takes the tip with it, and the next name (not cut) never shows one.
    await page.keyboard.press(']');
    await expect(caption(page)).toHaveAttribute('data-option-caption', 'D');
    await expect(tip).toHaveCount(0);
    await page.mouse.move(box.x + 30, box.y + box.height / 2);
    await page.mouse.move(box.x + 34, box.y + box.height / 2);
    await expect(tip).toHaveCount(0);

    // The last option is said where nothing on screen says it (the thread has one other file: the mockup).
    await expect(page.locator('[data-step-live]')).toHaveText('Option D of 4: D photo. Last option. 1 other file under the 4/4 button');

    // Reduced motion: Hide and minimize take the card with no fade at all.
    const fade = () => page.locator('.ib-optcap').evaluate((el) => getComputedStyle(el).transitionDuration);
    expect(await fade()).toBe('0s');
    await page.locator('[data-full-view-bar] button[aria-label="Hide tools"]').click();
    await expect(page.locator('[data-tools="tucked"]')).toHaveCount(1);
    expect(await fade()).toBe('0s');
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});

test('the comment box\'s ⌄ takes the card with the tools and restoring waits for the picture; a comment typed on it never stops Next, which keeps focus', async () => {
  test.setTimeout(240_000);
  const { root, url, agent, thread } = await world();
  const browser: Browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await open(page, url, thread, 'B');
    await reach(page);
    const opacity = () => page.locator('.ib-optcap').evaluate((el) => (getComputedStyle(el).visibility === 'hidden' ? 0 : Number(getComputedStyle(el).opacity)));
    await page.locator('[data-fcomp-minimize]').click();
    await expect(page.locator('[data-tools="tucked"]')).toHaveCount(1);
    // Gathered as Hide gathers (approval "inbox-fullscreen-gather"): the card goes with the tools, in place (the foot does not move).
    await expect.poll(opacity, 'the card goes with the tools').toBe(0);
    await page.locator('[data-full-view-handle]').click();
    await page.waitForTimeout(60);
    expect(await opacity(), 'not back while the picture is still easing').toBeLessThan(0.1);
    await expect.poll(opacity).toBe(1);

    // A comment typed on the picture, then Next: it steps on that press (nothing asks) and focus stays on the arrow.
    await page.getByPlaceholder(/Comment on this image/).fill('A note on this picture');
    await page.locator('[data-option-step="next"]').click();
    await expect(caption(page)).toHaveAttribute('data-option-caption', 'C');
    await expect(page.locator('[data-step-guard]')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-option-step'))).toBe('next');
    // Back on B: the words wait in its box.
    await page.locator('[data-option-step="prev"]').click();
    await expect(caption(page)).toHaveAttribute('data-option-caption', 'B');
    await expect(page.getByPlaceholder(/Comment on this image/)).toHaveValue('A note on this picture');
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});

test('on a tablet (touch, wider than a phone) the arrows are 44 px and the picture is still clear of the card', async () => {
  test.setTimeout(240_000);
  const { root, url, agent, thread } = await world();
  const browser: Browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await page.goto(`${url}#thread=${thread}`);
    await openOptionInFileViewer(page, thread, 'Option B');
    await expect(caption(page)).toHaveAttribute('data-option-caption', 'B');
    await atRest(page);
    for (const dir of ['prev', 'next']) {
      const box = (await page.locator(`[data-option-step="${dir}"]`).boundingBox())!;
      expect(box.width, dir).toBeGreaterThanOrEqual(44);
      expect(box.height, dir).toBeGreaterThanOrEqual(44);
    }
    clearOfCard(await layout(page));
    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await agent.close().catch(() => {});
    await removeInboxScratch(root);
  }
});
