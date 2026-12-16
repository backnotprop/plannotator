/**
 * An open plan in the real Inbox shows its Contents. On a desktop it is ui's
 * contents rail (Workspaces' rail, moved into @plannotator/ui): short ticks
 * in the page's right 30 px, the thread rail's band (the Inbox's `fit`),
 * each ending 18 px into it (12 px from the text and from the page's edge;
 * full screen the band sits 12 px further in), the keyboard's grown ones and
 * the open panel's lines growing toward the text from there, never in the
 * comments column and clear of the Select / Markup toolstrip and the
 * full-screen comments drawer. A tick opens the Contents panel to the left; a
 * heading picked there scrolls the document to it and is the one marked.
 * Side by side on a laptop (1440, 1512) the page's column keeps its left edge
 * and narrows on its right where it must so the rail fits beside it (the
 * owner's pick; at 1512 today's 640 px already leaves the room); a file
 * without a rail keeps today's column. Hide leaves Show (focused) and
 * Show brings the rail back (its current tick focused), across a reload too.
 * Where the gutter is too short even
 * so, the rail yields and the Contents button opens the rail's headings as a
 * sheet; Hide gathers that button and the toolstrip into the corner control
 * with the toolbar, and one press brings them back. On a phone the button and sheet: opened
 * mid-document it marks the section being read, its rows are 44 px touch
 * targets, and Escape closes it back to the button. A table popout covers the
 * rail: it is neither on top nor clickable while the popout is open. Plan
 * review draws no rail.
 *
 * Screenshots (one plain window per state) go to PLANNOTATOR_CONTENTS_SHOTS
 * when it is set. Build the binary first (see inbox.spec.ts).
 */
import { expect, test, type Browser, type Locator, type Page } from './inbox-test';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SimAgent, scratchProject } from '../../scripts/inbox-sim';
import { NO_BROWSER } from '../helpers/no-browser';
import { inboxScratch, removeInboxScratch } from './inbox-scratch';
import { forgetFileViewChoice } from './file-view';

const binary = resolve(process.env.PLANNOTATOR_E2E_BINARY ?? '.local/plannotator');
const shots = process.env.PLANNOTATOR_CONTENTS_SHOTS ?? '';
const HEADINGS = ['Refund worker plan', 'Context', 'Design', 'Idempotency keys', 'Rollout', 'Risks'];
const plan = [
  '# Refund worker plan',
  'Move refunds to a background worker.',
  '## Context',
  '| Step | Owner |\n| --- | --- |\n| Shadow week | billing |\n| Switch | billing |',
  ...Array.from({ length: 12 }, (_, i) => `Context paragraph ${i + 1}: refunds run inline in the admin request today.`),
  '## Design',
  ...Array.from({ length: 12 }, (_, i) => `Design paragraph ${i + 1}: a worker claims each job and calls Stripe.`),
  '### Idempotency keys',
  'One key per charge and request.',
  '## Rollout',
  ...Array.from({ length: 12 }, (_, i) => `Rollout paragraph ${i + 1}: a shadow week before the switch.`),
  '## Risks',
  // Enough below Rollout that a click can bring it to the top of the page.
  ...Array.from({ length: 30 }, (_, i) => `Risk paragraph ${i + 1}: Stripe rate limits and a slow dead-letter queue.`),
].join('\n\n');

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  // The pointer over a quiet spot (the window's left edge opens the sidebar), so no hover state is in the
  // picture; the panel's fade done.
  const size = page.viewportSize()!;
  await page.mouse.move(size.width - 60, size.height - 120);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** A scratch Inbox with the plan sent in a thread, open in `view` in a `viewport` window; `run` gets its page and pane. */
async function withPlan(
  browser: Browser,
  viewport: { width: number; height: number },
  view: 'side' | 'full',
  run: (page: Page, pane: Locator) => Promise<void>,
  colorScheme: 'light' | 'dark' = 'light',
  text = plan,
): Promise<void> {
  const root = inboxScratch('plannotator-contents-');
  const home = join(root, 'home');
  mkdirSync(home);
  const env = {
    PATH: process.env.PATH ?? '', HOME: home, PLANNOTATOR_DATA_DIR: join(root, 'data'),
    PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_INBOX_TAILSCALE: '0', PLANNOTATOR_INBOX_PHONES: '0',
    PLANNOTATOR_UPDATE_CHECK: '0', PLANNOTATOR_INBOX_NOTES: '0',
  };
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce', colorScheme });
  let agent: SimAgent | undefined;
  try {
    const started = spawnSync(binary, ['inbox', '--background'], { env, encoding: 'utf8', timeout: 60_000 });
    expect(started.status, started.stderr).toBe(0);
    const url = started.stdout.trim();
    const project = scratchProject(join(root, 'src'), 'billing');
    writeFileSync(join(project, 'refund-plan.md'), text);
    agent = await SimAgent.connect({ binary, env, name: 'Claude', host: 'claude-code' });
    const sent = await agent.send({ project_path: project, subject: 'Refund worker plan', body: 'The plan is attached.', attachments: ['refund-plan.md'] });
    const model = await (await fetch(new URL(`/api/inbox/threads/${sent.thread_id}/attachments`, url))).json() as { attachments: { id: string }[] };
    const page = await context.newPage();
    await page.goto(`${url}#thread=${sent.thread_id}&file=${model.attachments[0]!.id}&view=${view}`);
    const pane = page.locator('[data-attachment-pane]');
    await expect(pane.locator('[data-doc-text-root]')).toContainText('Refund worker plan');
    await run(page, pane);
    await forgetFileViewChoice(page);
  } finally {
    try {
      await agent?.close();
      await context.close();
    } finally {
      await removeInboxScratch(root);
    }
  }
}

/** The rail's ticks, its reading column and its scroll, once the (deferred) rail has drawn. */
async function railParts(pane: Locator) {
  const rail = pane.locator('nav[aria-label="Document contents"]');
  await expect(rail).toBeVisible();
  const ticks = rail.locator('[data-contents-index]');
  const lane = (await ticks.first().boundingBox())!;
  const column = (await pane.locator('.ib-docscroll [data-doc-text-root]').boundingBox())!;
  const scroller = pane.locator('.ib-docscroll');
  const page = (await scroller.boundingBox())!;
  // The page's right edge as the rail measures it: left of a scrollbar that takes room.
  const edge = await scroller.evaluate((el) => el.getBoundingClientRect().right - (el.offsetWidth - el.clientWidth - el.clientLeft));
  return { rail, ticks, lane, column, scroller, page, edge };
}

/** A distance on the page, within the pixel the rail floors its dock to (a page edge or column at x.5 included). */
function expectPx(actual: number, want: number) {
  expect(Math.abs(actual - want)).toBeLessThan(1);
}

for (const layout of ['side', 'full'] as const) {
  const viewport = layout === 'side' ? { width: 1680, height: 1000 } : { width: 1440, height: 900 };
  test(`${layout}: the rail sits in the page's right gutter; a tick opens Contents; a pick scrolls there and is marked`, async ({ browser }) => {
    await withPlan(browser, viewport, layout, async (page, pane) => {
      const { rail, ticks, lane, column, scroller, page: pageBox, edge } = await railParts(pane);
      expect(await ticks.count()).toBe(HEADINGS.length);
      // In the thread rail's 30 px band, inside the page's own box (the comments column is outside it): side by side
      // at the page's edge however far the text is (the owner, 2026-11-30, "Same band as the thread rail"); full
      // screen 12 px further in ("it's too close to the edge"). The dock is the band's first 22 px.
      const room = layout === 'full' ? 12 : 0;
      expectPx(edge - lane.x, 30 + room);
      expectPx(edge - (lane.x + lane.width), 8 + room);
      expect(lane.x).toBeGreaterThan(column.x + column.width);
      await expect(pane.locator('.ib-apanel nav[aria-label="Document contents"], .ib-apanel [data-contents]')).toHaveCount(0);
      await expect(pane.locator('[data-contents-open], [data-contents-show]')).toHaveCount(0);
      // Vertically centred on the page.
      const railBox = (await rail.boundingBox())!;
      expect(Math.abs(railBox.y + railBox.height / 2 - (pageBox.y + pageBox.height / 2))).toBeLessThan(2);
      // Clear of the toolstrip.
      const strip = (await pane.locator('.ib-toolstrip').boundingBox())!;
      expect(strip.x + strip.width).toBeLessThan(lane.x);
      await expect(ticks.first()).toHaveAttribute('aria-current', 'location');
      // Closed, the ticks are the Inbox thread rail's short ones: 6 px for the top heading, a pixel less per level
      // below it (H1, H2, H2, H3, H2, H2). Opened, the panel's lines keep their longer lengths.
      const lineWidths = () => rail.locator('.pn-contents-rail-line').evaluateAll((lines) => lines.map((line) => Math.round(line.getBoundingClientRect().width)));
      const lineLefts = () => rail.locator('.pn-contents-rail-line').evaluateAll((lines) => lines.map((line) => Math.round(line.getBoundingClientRect().left)));
      const lineRights = () => rail.locator('.pn-contents-rail-line').evaluateAll((lines) => lines.map((line) => Math.round(line.getBoundingClientRect().right)));
      expect(await lineWidths()).toEqual([6, 5, 5, 4, 5, 5]);
      // Every tick ends where a thread's does, 18 px into the band: 12 px from the page's edge (24 full screen).
      const dock = (await rail.locator('.pn-contents-rail-dock').boundingBox())!;
      expect(new Set((await lineRights()).map((right) => Math.round(right - dock.x)))).toEqual(new Set([18]));
      for (const right of await lineRights()) expectPx(edge - right, 12 + room);
      // The closed rail takes the pointer from 6 px into the dock: resting just past a line's end opens nothing.
      const hitAt = (dx: number) => page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.pn-contents-rail-marker'), { x: dock.x + dx, y: lane.y + lane.height / 2 });
      expect(await hitAt(3)).toBe(false);
      expect(await hitAt(8)).toBe(true);
      expect(await hitAt(dock.width - 1)).toBe(true);
      // Keyboard focus on a closed tick grows it to 16 px and its neighbours to 12, 9 and 7 (never under their
      // rest), toward the text from that same end, the longest 2 px into the band. The panel stays closed.
      await page.keyboard.press('Shift');
      await ticks.nth(2).focus();
      await expect.poll(lineWidths).toEqual([9, 12, 16, 12, 9, 7]);
      expect(new Set((await lineRights()).map((right) => Math.round(right - dock.x)))).toEqual(new Set([18]));
      expect(Math.min(...(await lineLefts())) - dock.x).toBeGreaterThanOrEqual(2 - 0.5);
      await expect(rail).not.toHaveAttribute('data-revealed', '');
      await ticks.nth(2).evaluate((el) => (el as HTMLElement).blur());
      await expect.poll(lineWidths).toEqual([6, 5, 5, 4, 5, 5]);
      if (layout === 'side') {
        await shot(page, 'final-side-1680-light');
      } else {
        await shot(page, 'final-full-1440-light');
      }

      await ticks.nth(4).click();
      await expect(rail).toHaveAttribute('data-revealed', '');
      await expect(rail.locator('.pn-contents-rail-label')).toHaveText(HEADINGS);
      // The open panel's lines end where the closed ticks do and grow toward the text from there (the owner: "They
      // should be growing inward to the left"), the usual lengths scaled so the longest is a grown tick's 16 px (the
      // top heading's at rest 10 px, the picked H2 at its full 14 px), clear of the panel.
      await expect.poll(async () => { const open = await lineWidths(); return [open[0], open[4]]; }).toEqual([10, 14]);
      expect(new Set((await lineRights()).map((right) => Math.round(right - dock.x)))).toEqual(new Set([18]));
      expect(Math.min(...(await lineLefts())) - dock.x).toBeGreaterThanOrEqual(2 - 0.5);
      const surface = (await rail.locator('.pn-contents-rail-surface').boundingBox())!;
      expect(surface.x + surface.width).toBeLessThan(Math.min(...(await lineLefts())));
      // Every heading's breadcrumb names it.
      await expect(rail.getByRole('button', { name: 'Go to Refund worker plan / Design / Idempotency keys' })).toBeVisible();
      if (layout === 'side') await shot(page, 'final-side-1680-open-light');

      await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
      await rail.getByRole('button', { name: 'Go to Refund worker plan / Rollout' }).click();
      await expect.poll(async () => {
        const heading = (await pane.locator('#rollout').boundingBox())!;
        return heading.y >= pageBox.y && heading.y < pageBox.y + pageBox.height / 2;
      }).toBe(true);
      // The heading read now is the one marked, as in plan review's list. The pick marks it at once; the
      // scroll's own event reads the position again a frame later, so look once that frame has run.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      await expect(rail.locator('[aria-current="location"] .pn-contents-rail-label')).toHaveText('Rollout');

      // Escape closes the panel (focus anywhere), and full screen stays.
      await page.keyboard.press('Escape');
      await expect(rail).not.toHaveAttribute('data-revealed', '');
      if (layout === 'full') {
        await expect(pane).toHaveClass(/\bib-fullview\b/);
        // The comments panel floats over the page's right side: the rail yields while it is open, never under it.
        await page.locator('[data-full-view-comments]').click();
        const drawer = (await pane.locator('[data-comments-drawer="open"]').boundingBox())!;
        await expect.poll(async () => {
          if ((await rail.count()) === 0 || !(await rail.isVisible())) return 'yielded';
          const tick = await rail.locator('[data-contents-index]').first().boundingBox();
          return tick && tick.x + tick.width <= drawer.x ? 'clear' : 'under';
        }).not.toBe('under');
      }
    });
  });
}

/** The page's reading column: its box, and the page's content box (inside its padding and scrollbar). */
async function columnOf(pane: Locator) {
  const column = (await pane.locator('.ib-docscroll [data-doc-text-root]').boundingBox())!;
  const content = await pane.locator('.ib-docscroll').evaluate((el) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const left = box.left + el.clientLeft + parseFloat(style.paddingLeft);
    return { left, width: el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
  });
  return { column, content };
}

/** Today's column, without a rail: 640 px at most, centred in the page's content box. */
function todaysColumn(content: { left: number; width: number }) {
  const width = Math.min(640, content.width);
  return { left: content.left + (content.width - width) / 2, width };
}

for (const [width, height, scheme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [1512, 982, 'light']] as const) {
  test(`side by side at ${width}, ${scheme}: the column narrows on its right, its left edge kept, and the rail shows beside it`, async ({ browser }) => {
    await withPlan(browser, { width, height }, 'side', async (page, pane) => {
      const { ticks, lane } = await railParts(pane);
      expect(await ticks.count()).toBe(HEADINGS.length);
      await expect(pane.locator('[data-contents-open], [data-contents-show]')).toHaveCount(0);
      const { column, content } = await columnOf(pane);
      const today = todaysColumn(content);
      // The left edge where it is today, 640 px at most and never wider than today's. The column stops at least 30 px
      // short of the page's right edge (the 24 px padding + 6 px), the thread rail's band: where the pane is too
      // narrow to centre 640 px with that room (1440: a 640 px content box) it narrows to stop exactly 6 px short
      // of the content box (634 px of text instead of 595); a wider pane (1512: a 712 px content box) keeps today's
      // centred 640 px, which already stops (712 - 640) / 2 = 36 px short.
      const textRight = column.x + column.width;
      const shortOfContent = Math.max(6, (content.width - 640) / 2);
      const narrowed = shortOfContent === 6;
      expect(Math.abs(column.x - today.left)).toBeLessThan(1);
      expect(column.width).toBeLessThanOrEqual(640 + 0.5);
      if (narrowed) expect(column.width).toBeLessThan(today.width);
      else expect(Math.abs(column.width - today.width)).toBeLessThan(1);
      expect(Math.abs(content.left + content.width - textRight - shortOfContent)).toBeLessThan(0.5);
      // The band is at the page's edge at every width: the dock its first 22 px, the closed ticks ending 12 px from
      // the page's edge, as a thread's ticks sit; never left of the text. Where the column narrowed, the band starts
      // at the text: the dock there (within the pixel the rail floors it to) and the ticks 12 px from the text.
      const tick = await ticks.first().locator('.pn-contents-rail-line').evaluate((line) => { const r = line.getBoundingClientRect(); return { left: r.left, right: r.right }; });
      const { edge } = await railParts(pane);
      expectPx(edge - lane.x, 30);
      expectPx(edge - tick.right, 12);
      expect(lane.x + lane.width).toBeLessThanOrEqual(edge - 8 + 0.5);
      expect(lane.x).toBeGreaterThanOrEqual(textRight - 0.5);
      expect(tick.left - textRight).toBeGreaterThanOrEqual(12 - 0.5);
      if (narrowed) {
        expect(Math.abs(lane.x - textRight)).toBeLessThan(1);
        expectPx(tick.left - textRight, 12);
      }
      // Every tick is on top where it sits (nothing covers it; it is clickable).
      const covered = await page.evaluate(() => [...document.querySelectorAll('.pn-contents-rail [data-contents-index]')].some((tick) => {
        const box = tick.getBoundingClientRect();
        const el = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return !el?.closest('.pn-contents-rail');
      }));
      expect(covered).toBe(false);
      console.log(`side ${width}: text column ${Math.round(column.width)} px (today ${Math.round(today.width)} px), left ${Math.round(column.x)}; ticks ${Math.round(tick.left - (column.x + column.width))} px right of it`);
      await shot(page, `final-side-${width}-${scheme}`);
    }, scheme);
  });
}

test('side by side at 1440: Hide then Show, focus following each; reloaded with the rail hidden, Show is offered and works', async ({ browser }) => {
  await withPlan(browser, { width: 1440, height: 900 }, 'side', async (page, pane) => {
    const { rail, ticks } = await railParts(pane);
    const show = pane.locator('[data-contents-show]');
    await ticks.first().click();
    await expect(rail).toHaveAttribute('data-revealed', '');
    await rail.locator('[data-contents-hide]').focus();
    await page.keyboard.press('Enter');
    await expect(rail).toHaveCount(0);
    // The column widens back without the gutter; Show stays, with focus, and no sheet button replaces it.
    await page.waitForTimeout(500);
    await expect(show).toBeVisible();
    await expect(show).toBeFocused();
    await expect(pane.locator('[data-contents-open]')).toHaveCount(0);

    await page.keyboard.press('Enter');
    await expect(rail).toBeVisible();
    await expect(rail.locator('[data-contents-index][aria-current="location"]')).toBeFocused();
    await expect(show).toHaveCount(0);

    // Hidden again, then a reload: the choice is remembered, Show is offered (not the sheet) and works.
    await rail.locator('[data-contents-index]').first().click();
    await rail.locator('[data-contents-hide]').click();
    await expect(show).toBeVisible();
    await page.reload();
    await expect(pane.locator('[data-doc-text-root]')).toContainText('Refund worker plan');
    await page.waitForTimeout(500);
    await expect(show).toBeVisible();
    await expect(pane.locator('[data-contents-open], nav[aria-label="Document contents"]')).toHaveCount(0);
    await show.click();
    await expect(rail).toBeVisible();
    await expect(rail.locator('[data-contents-index][aria-current="location"]')).toBeFocused();
  });
});

test('side by side at 1440: the closed rail draws no dot; the open panel\'s rows end with their sections\' comments; a hover shows one, a click jumps to it', async ({ browser }) => {
  await withPlan(browser, { width: 1440, height: 900 }, 'side', async (page, pane) => {
    // Comments saved on the file (a global one, a comment in Design, a deletion and a comment in Rollout), then the page again.
    const attachment = decodeURIComponent(/[#&]file=([^&]+)/.exec(page.url())![1]!);
    const note = (id: string, type: string, originalText: string, text: string) => ({
      id, type, originalText, text, blockId: '', startOffset: 0, endOffset: 0, createdA: Date.now() - 120_000,
    });
    const notes = [
      note('g1', 'GLOBAL_COMMENT', '', 'Good direction overall.'),
      note('c1', 'COMMENT', 'Design paragraph 2: a worker claims each job', 'Say how many workers. Four is a guess.'),
      note('d1', 'DELETION', 'Rollout paragraph 4: a shadow week', ''),
      note('c2', 'COMMENT', 'Rollout paragraph 6: a shadow week', 'Who is on call that week?'),
    ];
    await page.evaluate(async ({ attachment, notes }) => {
      for (const annotation of notes) {
        const res = await fetch('/api/inbox/annotations', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ attachment_id: attachment, version: 'current', annotation }),
        });
        if (!res.ok) throw new Error(`save ${annotation.id}: ${res.status}`);
      }
    }, { attachment, notes });
    await page.reload();
    await expect(pane.locator('[data-doc-text-root] [data-highlight-id="c2"], [data-doc-text-root] [data-bind-id="c2"]').first()).toBeVisible();
    const { rail, ticks } = await railParts(pane);
    const dots = (row: number) => rail.locator(`.pn-contents-rail-mark[data-row="${row}"]`);

    // Closed (owner, 2026-11-29): no dot, no "more"; a tick whose section has comments says how many in its name.
    await expect(ticks.nth(4)).toHaveAccessibleName(/, 2 annotations$/);
    await expect(ticks.nth(0)).toHaveAccessibleName(/, 1 annotation$/);
    await expect(ticks.nth(2)).toHaveAccessibleName(/, 1 annotation$/);
    await expect(ticks.nth(1)).toHaveAccessibleName(/^Open document contents at [^,]+$/);
    await expect(rail.locator('.pn-contents-rail-mark, .pn-contents-rail-more')).toHaveCount(0);

    // Open: each section's dots at the end of its row, left of the dock: the global one on the title's row.
    await ticks.nth(0).click();
    await expect(rail).toHaveAttribute('data-revealed', '');
    await expect.poll(() => rail.locator('.pn-contents-rail-mark').evaluateAll((marks) =>
      marks.map((mark) => `${(mark as HTMLElement).dataset.row}:${(mark as HTMLElement).dataset.markId}:${(mark as HTMLElement).dataset.kind}`))).toEqual([
      '0:g1:global', '2:c1:comment', '4:d1:deletion', '4:c2:comment',
    ]);
    for (const [row, count] of [[0, 1], [2, 1], [4, 2]] as const) {
      const tick = (await ticks.nth(row).boundingBox())!;
      for (let i = 0; i < count; i++) {
        const dot = (await dots(row).nth(i).boundingBox())!;
        expect(Math.abs(dot.y + dot.height / 2 - (tick.y + tick.height / 2))).toBeLessThan(1);
        expect(dot.x).toBeGreaterThan(tick.x + tick.width / 2);
        expect(dot.x + dot.width).toBeLessThanOrEqual(tick.x + tick.width - 36 + 0.5);
      }
    }
    await expect(dots(2).first()).toHaveAccessibleName('Comment, "Design paragraph 2: a worker claims each job": Say how many workers…');

    // A hover shows the comment's card.
    await dots(2).first().hover();
    const card = rail.locator('.pn-contents-rail-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Comment');
    await expect(card).toContainText('"Design paragraph 2: a worker claims each job"');
    await expect(card).toContainText('Say how many workers. Four is a guess.');
    await shot(page, 'final-side-1440-marks-hover-light');

    // A click selects it: the highlight scrolls to the middle of the page, focused, and the dot is the selected one.
    await dots(4).nth(1).click();
    const highlight = pane.locator('[data-doc-text-root] [data-highlight-id="c2"], [data-doc-text-root] [data-bind-id="c2"]').first();
    await expect(highlight).toHaveClass(/\bfocused\b/);
    const scroller = (await pane.locator('.ib-docscroll').boundingBox())!;
    await expect.poll(async () => {
      const box = (await highlight.boundingBox())!;
      return Math.abs(box.y + box.height / 2 - (scroller.y + scroller.height / 2)) < 40;
    }).toBe(true);
    await expect(rail.locator('.pn-contents-rail-mark[data-mark-id="c2"]')).toHaveAttribute('data-selected', '');
    await expect(pane.locator('[data-annotations-sheet]')).toHaveAttribute('aria-expanded', 'true');
    await expect(pane.locator('.ib-apanel [data-annotation-id="c2"]')).toBeVisible();
    await shot(page, 'final-side-1440-marks-jump-light');
  });
});

test('side by side at 1440: a file without a rail keeps today\'s column', async ({ browser }) => {
  // One heading: no Contents (the Inbox shows them from 2).
  const short = '# Refund worker plan\n\nMove refunds to a background worker.\n\nInline today; a worker next.\n';
  await withPlan(browser, { width: 1440, height: 900 }, 'side', async (page, pane) => {
    await page.waitForTimeout(1_000);
    await expect(pane.locator('nav[aria-label="Document contents"], [data-contents-open], [data-contents-show]')).toHaveCount(0);
    const { column, content } = await columnOf(pane);
    const today = todaysColumn(content);
    expect(Math.abs(column.x - today.left)).toBeLessThan(1);
    expect(Math.abs(column.width - today.width)).toBeLessThan(1);
  }, 'light', short);
});

// Side by side always has room once the column narrows (the page is 496 px or more from 960 px up, the folded
// layout included); a window under 960 px is full screen, whose column (760 px at most) is not narrowed. At 820 its
// gutter is 30 px, the rail's band (it shows); at 800 the column fills the page and the gutter is its 24 px padding.
test('full screen at 800 (a gutter under the 30 px band): the rail yields and the Contents button opens the sheet', async ({ browser }) => {
  await withPlan(browser, { width: 800, height: 900 }, 'full', async (page, pane) => {
    const open = pane.locator('[data-contents-open]');
    await expect(open).toBeVisible();
    await expect(pane.locator('nav[aria-label="Document contents"]')).toHaveCount(0);
    await shot(page, 'final-narrow-fallback-light');
    await open.click();
    const sheet = page.locator('[data-contents="sheet"][role="dialog"]');
    await expect(sheet).toBeVisible();
    expect(await sheet.locator('nav[aria-label="Table of contents"] button').allTextContents()).toEqual(HEADINGS);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    // Hide gathers the Contents button and the Select / Markup toolstrip with the toolbar into the corner control
    // (approval "inbox-fullscreen-gather"); one press brings them back.
    const strip = pane.locator('.ib-toolstrip');
    await expect(strip).toBeVisible();
    await page.locator('[data-full-view-hide]').click();
    await expect(page.locator('[data-full-view-dock]')).toHaveAttribute('data-bar', 'tucked');
    await expect(open).toBeHidden();
    await expect(strip).toBeHidden();
    await page.locator('[data-full-view-handle]').click();
    await expect(page.locator('[data-full-view-dock]')).toHaveAttribute('data-bar', 'pinned');
    await expect(open).toBeVisible();
    await expect(strip).toBeVisible();
  });
});

test('phone: the sheet opened mid-document marks the section being read; 44 px rows; Escape closes it to the button', async ({ browser }) => {
  await withPlan(browser, { width: 390, height: 844 }, 'full', async (page, pane) => {
    const scroller = pane.locator('.ib-docscroll');
    await expect(pane.locator('nav[aria-label="Document contents"]')).toHaveCount(0);
    // Halfway into Design: its heading has gone above the top, the next one is far below.
    await scroller.evaluate((el) => {
      const design = el.querySelector<HTMLElement>('#design')!;
      el.scrollTop += design.getBoundingClientRect().top - el.getBoundingClientRect().top + 300;
    });
    const open = pane.locator('[data-contents-open]');
    await open.click();
    const sheet = page.locator('[data-contents="sheet"][role="dialog"]');
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('nav button[aria-current="location"]')).toHaveText('Design');
    await shot(page, 'final-phone-sheet-light');

    for (const row of await sheet.locator('nav button').all()) {
      expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await sheet.locator('nav button').first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(15);

    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(open).toBeFocused();
    // Escape closed the sheet only: full screen is still open.
    await expect(pane).toHaveClass(/\bib-fullview\b/);
  });
});

test('side by side: a table popout covers the rail, which is neither on top nor clickable while it is open', async ({ browser }) => {
  await withPlan(browser, { width: 1680, height: 1000 }, 'side', async (page, pane) => {
    const { rail, ticks, scroller } = await railParts(pane);
    const tick = (await ticks.nth(2).boundingBox())!;
    const point = { x: tick.x + tick.width / 2, y: tick.y + tick.height / 2 };
    await pane.locator('.ib-docscroll table tr').first().hover();
    await page.getByTitle('Expand table').first().click();
    const popout = page.locator('[data-popout]');
    await expect(popout).toBeVisible();

    // What is on top where the tick was: the popout (its scrim or dialog), never the rail.
    const onTop = await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      // The scrim is the dialog's sibling. With comments closed the tick sits
      // farther right and can fall on the scrim instead of the table itself.
      const portal = el?.closest('[data-pn-portal]');
      return { inRail: !!el?.closest('.pn-contents-rail'), inPopout: !!portal?.querySelector('[data-popout]') };
    }, point);
    expect(onTop.inRail).toBe(false);
    expect(onTop.inPopout).toBe(true);
    await expect(rail).toBeHidden();
    // Not clickable: the tick cannot be clicked, and nothing behind the popout scrolls or opens.
    const before = await scroller.evaluate((el) => el.scrollTop);
    expect(await ticks.nth(2).click({ trial: true, timeout: 1_000 }).then(() => 'clickable', () => 'not clickable')).toBe('not clickable');
    await expect(rail).not.toHaveAttribute('data-revealed', '');
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(before);

    await page.keyboard.press('Escape');
    await expect(popout).toHaveCount(0);
    await expect(rail).toBeVisible();
  });
});

/** Plan review (`plannotator` reading an ExitPlanMode PermissionRequest on stdin) in a scratch project. */
async function startPlanReview(): Promise<{ url: string; close: () => Promise<void> }> {
  expect(existsSync(binary), `build the binary first: ${binary}`).toBe(true);
  const root = inboxScratch('plannotator-contents-plan-');
  const dataDir = join(root, 'data');
  mkdirSync(dataDir, { recursive: true });
  const readyFile = join(root, 'ready.jsonl');
  const env = {
    PATH: process.env.PATH ?? '', HOME: root, PLANNOTATOR_RELAY_URL: 'http://127.0.0.1:9', PLANNOTATOR_DATA_DIR: dataDir, PLANNOTATOR_READY_FILE: readyFile,
    PLANNOTATOR_BROWSER: NO_BROWSER, NO_BROWSER, PLANNOTATOR_SKIP_BROWSER_OPEN: '1', PLANNOTATOR_REMOTE: '0',
    PLANNOTATOR_INBOX_CONNECT: '0', PLANNOTATOR_UPDATE_CHECK: '0',
  };
  const child: ChildProcess = spawn(binary, [], { env, cwd: root, stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin!.end(
    JSON.stringify({
      session_id: 'e2e', transcript_path: join(root, 'transcript.jsonl'), cwd: root, permission_mode: 'plan',
      hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: { plan },
    }),
  );
  await expect.poll(() => (existsSync(readyFile) ? readFileSync(readyFile, 'utf8') : ''), { timeout: 30_000 }).toContain('"url"');
  const url = (JSON.parse(readFileSync(readyFile, 'utf8').trim().split('\n')[0]!) as { url: string }).url;
  return {
    url,
    close: async () => {
      if (child.exitCode === null) {
        // A plan review ends with a decision; deny what is left so the CLI exits.
        await fetch(new URL('/api/deny', url), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ feedback: 'e2e teardown', planSave: { enabled: false } }),
        }).catch(() => {});
        await new Promise((done) => {
          const timer = setTimeout(done, 5_000);
          child.once('exit', () => {
            clearTimeout(timer);
            done(undefined);
          });
        });
        // inbox-guard: own child (the CLI this test spawned, never an Inbox)
        if (child.exitCode === null) child.kill('SIGTERM');
      }
      await removeInboxScratch(root);
    },
  };
}

test('plan review is unchanged: its Contents list, and no rail', async ({ browser }) => {
  const session = await startPlanReview();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  try {
    await context.addCookies(
      [
        ['plannotator-theme', 'light'],
        ['plannotator-plan-look-choice-resolved', 'true'],
        ['plannotator-announce-tui-herdr-seen', '1'],
        ['plannotator-announce-inbox-seen', '1'],
        ['plannotator-announce-ask-session-seen', '1'],
        ['plannotator-announce-agent-tool-seen', '1'],
        ['plannotator-permission-mode-configured', 'true'],
      ].map(([name, value]) => ({ name: name!, value: value!, url: session.url })),
    );
    const page = await context.newPage();
    await page.goto(session.url);
    await expect(page.locator('#rollout')).toHaveCount(1);
    await expect(page.locator('nav[aria-label="Table of contents"]').first()).toBeVisible();
    // Give a deferred rail every chance to appear: none does.
    await page.waitForTimeout(2_500);
    await expect(page.locator('nav[aria-label="Document contents"], .pn-contents-rail')).toHaveCount(0);
    await shot(page, 'final-plan-review-unchanged-light');
  } finally {
    await context.close();
    await session.close();
  }
});
