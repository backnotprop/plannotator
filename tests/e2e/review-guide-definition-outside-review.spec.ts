/**
 * Go to Definition from a Guided Review to a file that is not part of the review, in a real Chromium against the
 * compiled binary (the owner's choice: leave the guide and show the file; Back returns to the guide where it was).
 *
 * A scratch repository: pilots.ts, dock.ts and tides.ts changed; dock.ts calls assignBerth, defined at line 78 of
 * berths.ts, which did not change (it is outside the review), and tideAt, defined at line 40 of tides.ts (in the
 * review). The guide (pilots, the dock plan, tides) is put on the review's shelf with `plannotator guide import` and
 * opened from the header's Guide, as a person does with AI features off.
 *
 * What regresses if this fails: Cmd/Ctrl+click on a symbol defined outside the review does nothing on screen while
 * the guide is open (the file opened in the dock hidden behind the guide); Back does not return to the guide, or
 * returns to it at its top, with its folded chapter open again (the guide was drawn anew); the guide's keys still act
 * while the file is shown; a definition inside the review no longer stays in the guide.
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts review-guide-definition-outside-review.spec.ts`.
 */

import { expect, test, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { importGuide, openReview, openSavedGuide, reviewOf } from './review-scratch-session';

const DOCK = 'src/harbor/dock.ts';
const BERTHS = 'src/harbor/berths.ts';
const TIDES = 'src/harbor/tides.ts';
const PILOTS = 'src/harbor/pilots.ts';

const marks = (from: number, to: number, what: string) =>
  Array.from({ length: to - from + 1 }, (_, i) => `export const ${what}${from + i} = ${from + i}; // ${what} ${from + i} of the north quay`);
const text = (lines: string[]) => `${lines.join('\n')}\n`;

/** 120 lines, the same before and after: assignBerth at line 78. */
const berths = text([
  '// Berth assignments for the north quay of harbor.',
  '',
  'export function nextBerth(slip: number): number {',
  "  return assignBerth(slip, 'north').slip;",
  '}',
  ...marks(6, 77, 'quayMark'),
  'export function assignBerth(slip: number, quay: string): { slip: number; quay: string } {',
  '  return { slip: slip + 1, quay };',
  '}',
  ...marks(81, 120, 'bollard'),
]);
/** tideAt at line 40; it changes. */
const tides = (changed: boolean) =>
  text([
    '// Tide tables for harbor.',
    ...marks(2, 39, 'tideMark'),
    'export function tideAt(day: number): number {',
    changed ? '  return (day * 7 + 3) % 12;' : '  return (day * 7) % 12;',
    '}',
  ]);
/** A tall first chapter, so the dock plan sits down the page. */
const pilots = (changed: boolean) =>
  text([
    '// Pilot boats for harbor.',
    ...Array.from({ length: changed ? 30 : 6 }, (_, i) => `export const pilot${i + 1} = { name: 'Pilot ${i + 1}', crew: ${changed ? 2 + (i % 3) : 2} };`),
  ]);
const dock = (changed: boolean) =>
  text(
    changed
      ? [
          "// The dock's daily plan.",
          "import { assignBerth } from './berths';",
          "import { tideAt } from './tides';",
          '',
          'export function planDock(day: number): string {',
          "  const berth = assignBerth(day, 'north');",
          '  const tide = tideAt(day);',
          '  return `day ${day}: berth ${berth.slip} at tide ${tide}`;',
          '}',
        ]
      : ["// The dock's daily plan.", "import { tideAt } from './tides';", '', 'export function planDock(day: number): string {', '  return `day ${day} at tide ${tideAt(day)}`;', '}'],
  );

const GUIDE = {
  title: 'Harbor plans its berths',
  intent: 'The dock plan asks the north quay for a berth each day.',
  sections: [
    { title: 'Pilot boats', overview: 'Each pilot gets a crew.', diffs: [{ file: PILOTS, summary: 'Thirty pilots.' }] },
    { title: 'The dock plan', overview: 'The plan asks for a berth.', diffs: [{ file: DOCK, summary: 'A berth for each day.' }] },
    { title: 'Tides', overview: 'The tide is later.', diffs: [{ file: TIDES, summary: 'tideAt moves.' }] },
  ],
};

const shell = (page: Page, path: string) => page.locator(`[data-guide-file-shell="${path}"]`).first();
const tidesFolded = (page: Page) => page.locator('[data-guide-section="2"] button[title="Expand"]');

/** The guide's page: the element that scrolls it. */
const guideScrollTop = (page: Page) =>
  page.evaluate(() => (document.querySelector('[data-guide-file-shell]')?.closest('.overflow-y-auto') as HTMLElement | null)?.scrollTop ?? -1);

/** Cmd/Ctrl+click `symbol` in dock.ts's diff, as a person does; the page is left where it is. */
async function goToDefinition(page: Page, symbol: string): Promise<void> {
  const token = shell(page, DOCK).locator('[data-char]', { hasText: new RegExp(`^${symbol}$`) }).last();
  await expect(token, `${symbol} is drawn in ${DOCK}`).toBeVisible({ timeout: 30_000 });
  await token.hover();
  await token.click({ modifiers: ['ControlOrMeta'] });
}

/** dock.ts's card 240 px below the top of the guide's page: a place in the middle of the guide. */
async function placeDockMidPage(page: Page): Promise<number> {
  await shell(page, DOCK).scrollIntoViewIfNeeded();
  await page.evaluate((path) => {
    const card = document.querySelector(`[data-guide-file-shell="${path}"]`) as HTMLElement;
    const scroller = card.closest('.overflow-y-auto') as HTMLElement;
    scroller.scrollTop += card.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 240;
  }, DOCK);
  await page.waitForTimeout(500);
  const top = await guideScrollTop(page);
  expect(top, 'the guide is scrolled, not at its top').toBeGreaterThan(100);
  return top;
}

test.use({ actionTimeout: 20_000 });

test('Guided Review: a definition outside the review leaves the guide for the file, and Back returns to the guide where it was', async ({ browser }) => {
  test.skip(spawnSync('rg', ['--version']).status !== 0, 'Go to Definition searches with ripgrep');
  test.setTimeout(180_000);
  const session = await reviewOf(
    'review-guide-definition-outside-review',
    { [DOCK]: dock(false), [TIDES]: tides(false), [PILOTS]: pilots(false), [BERTHS]: berths },
    { [DOCK]: dock(true), [TIDES]: tides(true), [PILOTS]: pilots(true) },
    { before: (repo) => importGuide(repo, GUIDE) },
  );
  try {
    const { context, page } = await openReview(
      browser,
      session.url,
      async (page) => {
        await page.context().addCookies([{ name: 'plannotator-token-hover-announcement-seen', value: '1', url: session.url }]);
      },
      { viewport: { width: 1440, height: 900 } },
    );
    await openSavedGuide(page, GUIDE.title);

    // A definition inside the review: the guide stays, and shows it (unchanged by this behaviour).
    await goToDefinition(page, 'tideAt');
    await expect(shell(page, TIDES).locator('[data-line="40"]').first(), 'tides.ts:40 is on screen in the guide').toBeInViewport({ timeout: 20_000 });
    await expect(page.locator('[data-guide-away]')).toHaveCount(0);

    // The guide's place: Tides folded by its own button, dock.ts mid-page.
    await page.locator('[data-guide-section="2"] button[aria-label="Collapse section"]').click();
    await expect(tidesFolded(page)).toHaveCount(1);
    const place = await placeDockMidPage(page);

    // A definition outside the review: the guide is left, the file is shown at the line, with Back to the guide.
    await goToDefinition(page, 'assignBerth');
    const back = page.locator('[data-jump-float-back]');
    await expect(back, 'Back is offered on the file').toBeVisible({ timeout: 20_000 });
    await expect(back).toHaveAttribute('aria-label', /Guide/);
    await expect(shell(page, DOCK), 'the guide is out of sight').toBeHidden();
    await expect(page.locator('[data-not-in-review]').first(), 'the file outside the review is shown').toBeVisible();
    await expect(page.getByText('export function assignBerth').first(), 'berths.ts:78 is on screen').toBeInViewport();

    for (let round = 1; round <= 2; round += 1) {
      // Back: the guide exactly where it was left, folds and all, with the focus in it.
      await back.click();
      await expect(shell(page, DOCK), `round ${round}: the guide is back`).toBeVisible({ timeout: 20_000 });
      await expect(page.locator('[data-guide-away]')).toHaveCount(0);
      await page.waitForTimeout(400);
      expect(await guideScrollTop(page), `round ${round}: the guide is at the place it was left`).toBe(place);
      await expect(tidesFolded(page), `round ${round}: Tides is still folded`).toHaveCount(1);
      expect(
        await page.evaluate(() => !!document.activeElement?.closest('.overflow-y-auto')?.querySelector('[data-guide-file-shell]')),
        `round ${round}: the focus is in the guide`,
      ).toBe(true);

      // Forward (its key): the file outside the review again.
      await page.keyboard.press(process.platform === 'win32' ? 'Alt+ArrowRight' : 'Control+Shift+Minus');
      await expect(shell(page, DOCK), `round ${round}: Forward leaves the guide again`).toBeHidden({ timeout: 20_000 });
      await expect(back).toBeVisible();
    }

    // On the file, J is the file tree's again (it may open the next changed file; that is not a jump, so Back still
    // goes to the guide), and it does not move the hidden guide. Last, as it changes what Forward would find.
    await page.keyboard.press('j');
    await page.waitForTimeout(400);
    expect(await guideScrollTop(page), 'J left the hidden guide where it was').toBe(place);
    await back.click();
    await expect(shell(page, DOCK)).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(400);
    expect(await guideScrollTop(page), 'the last Back finds the guide where it was left').toBe(place);
    await context.close();
  } finally {
    await session.close();
  }
});
