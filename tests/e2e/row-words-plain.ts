import { expect, type Page } from './inbox-test';

/**
 * Every wide row's words column (`.ib-cw`) draws nothing of its own: no fill, edge, corner, shadow or padding, and it
 * stays inside its column (160 px at most). Another surface's class of the same name once turned it into a 460 px card
 * on every row (#5570's steps panel).
 */
export async function expectWordsColumnsPlain(page: Page, where: string): Promise<void> {
  const cells = await page.locator('.ib-lbody .ib-row > .ib-cw').evaluateAll((els) =>
    els.map((el) => {
      const c = getComputedStyle(el);
      return [c.backgroundColor, c.borderTopWidth, c.borderRadius, c.boxShadow, c.paddingLeft, el.getBoundingClientRect().width <= 160.5];
    }),
  );
  expect(cells.length, `wide rows ${where}`).toBeGreaterThan(0);
  for (const cell of cells) expect(cell, `the words column draws nothing of its own ${where}`).toEqual(['rgba(0, 0, 0, 0)', '0px', '0px', 'none', '0px', true]);
}
