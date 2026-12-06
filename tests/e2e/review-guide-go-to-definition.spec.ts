/**
 * Go to Definition inside a Guided Review in code review (issue #4627), in a real Chromium against the compiled binary.
 *
 * A scratch repository: dock.ts (changed) calls assignBerth, defined at line 78 of the new 180-line berths.ts, and
 * tideAt, defined at line 120 of tides.ts, whose only change is at line 10 (so line 120 is folded away in its diff).
 * Its guide is put on the review's shelf with `plannotator guide import` and opened from the header's Guide, as a
 * person does with AI features off. Cmd/Ctrl+click on each symbol in dock.ts's diff, with Whole file off and then on.
 *
 * What regresses if this fails: the guide scrolls to the definition's file but leaves its top on screen, with the
 * definition line off screen (#4627: the jump sent the guide the file without the line); or a definition outside the
 * changed lines does nothing at all while the guide is open (the jump went to the hidden dock behind the guide).
 * Build the binary first (see inbox.spec.ts), then
 * `bunx playwright test -c tests/e2e/playwright.config.ts review-guide-go-to-definition.spec.ts`.
 */

import { expect, test, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { importGuide, openReview, openSavedGuide, reviewOf } from './review-scratch-session';

const DOCK = 'src/harbor/dock.ts';
const BERTHS = 'src/harbor/berths.ts';
const TIDES = 'src/harbor/tides.ts';

const marks = (from: number, to: number, what: string) =>
  Array.from({ length: to - from + 1 }, (_, i) => `export const ${what}${from + i} = ${from + i}; // ${what} ${from + i} of the north quay`);
const text = (lines: string[]) => `${lines.join('\n')}\n`;

/** 180 lines; assignBerth at line 78, used at line 4. */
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
  ...marks(81, 180, 'bollard'),
]);
/** 160 lines; one change at line 10, tideAt at line 120. */
const tides = (changed: boolean) =>
  text([
    '// Tide tables for harbor.',
    ...marks(2, 9, 'tideMark'),
    changed ? 'export const tideMark10 = 1010; // tide mark 10 moved for the spring tides' : 'export const tideMark10 = 10; // tideMark 10 of the north quay',
    ...marks(11, 119, 'tideMark'),
    'export function tideAt(day: number): number {',
    '  return (day * 7) % 12;',
    '}',
    ...marks(123, 160, 'ebbMark'),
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
  title: 'Harbor docks plan berths',
  intent: 'The dock plan now assigns each ship a berth on the north quay.',
  sections: [
    { title: 'The dock plan', overview: 'The plan asks for a berth.', diffs: [{ file: DOCK, summary: 'Assigns a berth.' }] },
    { title: 'Berths', overview: 'A new file of berth assignments.', diffs: [{ file: BERTHS, summary: 'assignBerth and the quay marks.' }] },
    { title: 'Tides', overview: 'One tide mark moves.', diffs: [{ file: TIDES, summary: 'Tide mark 10 moves.' }] },
  ],
};

const shell = (page: Page, path: string) => page.locator(`[data-guide-file-shell="${path}"]`).first();
const row = (page: Page, path: string, line: number) => shell(page, path).locator(`[data-line="${line}"]`).first();
const selectedRow = (page: Page, path: string, line: number) => shell(page, path).locator(`[data-line="${line}"][data-selected-line]`).first();

/** Cmd/Ctrl+click `symbol` in dock.ts's diff, as a person does. */
async function goToDefinition(page: Page, symbol: string): Promise<void> {
  const source = shell(page, DOCK);
  await source.scrollIntoViewIfNeeded();
  const token = source.locator('[data-char]', { hasText: new RegExp(`^${symbol}$`) }).last();
  await expect(token, `${symbol} is drawn in ${DOCK}`).toBeVisible({ timeout: 30_000 });
  await token.hover();
  await token.click({ modifiers: ['ControlOrMeta'] });
}

async function setWholeFile(page: Page, on: boolean): Promise<void> {
  await page.locator('[data-guide-diff-controls] button').last().click();
  const toggle = page.getByRole('switch', { name: 'Whole file' });
  if ((await toggle.getAttribute('aria-checked')) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(on));
  await page.keyboard.press('Escape');
}

test.use({ actionTimeout: 20_000 });

test("Guided Review: Cmd/Ctrl+click lands on the definition's line, in the diff and outside the changed lines, with Whole file off and on", async ({ browser }) => {
  test.skip(spawnSync('rg', ['--version']).status !== 0, 'Go to Definition searches with ripgrep');
  test.setTimeout(180_000);
  const session = await reviewOf(
    'review-guide-go-to-definition',
    { [DOCK]: dock(false), [TIDES]: tides(false) },
    { [DOCK]: dock(true), [TIDES]: tides(true), [BERTHS]: berths },
    {
      before: (repo) => {
        // The new file into `git diff`, so the guide's patch is the review's.
        const added = spawnSync('git', ['add', '-N', BERTHS], { cwd: repo.cwd, encoding: 'utf8' });
        if (added.status !== 0) throw new Error(`git add -N: ${added.stderr}`);
        importGuide(repo, GUIDE);
      },
    },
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

    // Whole file off (the default). A definition in the diff, far down a new file: its line on screen and selected.
    await goToDefinition(page, 'assignBerth');
    await expect(selectedRow(page, BERTHS, 78), 'berths.ts:78 is selected').toBeAttached({ timeout: 20_000 });
    await expect(row(page, BERTHS, 78), 'berths.ts:78 is on screen, not the top of berths.ts').toBeInViewport();

    // A definition outside the changed lines: the guide opens the folded lines and shows it.
    await goToDefinition(page, 'tideAt');
    await expect(row(page, TIDES, 120), 'tides.ts:120 (folded in the diff) is opened and on screen').toBeInViewport({ timeout: 20_000 });

    // Whole file on: the same jumps land on the line and select it.
    await setWholeFile(page, true);
    await goToDefinition(page, 'assignBerth');
    await expect(selectedRow(page, BERTHS, 78), 'Whole file: berths.ts:78 is selected').toBeAttached({ timeout: 20_000 });
    await expect(row(page, BERTHS, 78), 'Whole file: berths.ts:78 is on screen').toBeInViewport();
    await goToDefinition(page, 'tideAt');
    await expect(selectedRow(page, TIDES, 120), 'Whole file: tides.ts:120 is selected').toBeAttached({ timeout: 20_000 });
    await expect(row(page, TIDES, 120), 'Whole file: tides.ts:120 is on screen').toBeInViewport();
    await context.close();
  } finally {
    await session.close();
  }
});
