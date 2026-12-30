/**
 * The surface's Contents button floats at the page's top right; the page's
 * first lines wrap beside it and never run under it (the iPhone app showed a
 * plan's first heading cut off under the button). WebKit, the phone's engine,
 * on the built surface (apps/hook/dist/surface.html, made by build:hook).
 */
import { expect, test } from '@playwright/test';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const surfaceFile = join(resolve(__dirname, '../..'), 'apps/hook/dist/surface.html');
const REST = '\n\n## Why\n\nSessions live in memory today.\n\n## Steps\n\n1. Add a sessions table.\n';

for (const [name, first] of [
  ['a long first heading', '# Move sessions to the new store and retire the in-memory map once the dual write ran clean'],
  ['a first paragraph', 'Sessions live in memory today, so a restart signs everyone out; this first paragraph reaches the right edge.'],
]) {
  for (const width of [320, 390]) {
    test(`${name} at ${width} px wraps clear of the Contents button`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(pathToFileURL(surfaceFile).href);
      await page.waitForFunction(() => 'plannotatorSurface' in window);
      await page.evaluate((text) => (window as any).plannotatorSurface.receive({
        v: 1, type: 'open_attachment', version: 'current', text, html: null, annotations: [], focus: null,
        attachment: { id: 'att-1', message_id: 'm-1', kind: 'markdown', name: 'plan.md', media_type: 'text/markdown', size: text.length },
      }), first + REST);
      const block = page.locator('[data-block-id]').first();
      await expect(block).toBeVisible();
      const button = (await page.locator('[data-contents-open]').boundingBox())!;
      const fit = await block.evaluate((el, b) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = Array.from(range.getClientRects());
        return {
          under: lines.filter((r) => r.left < b.x + b.width && r.right > b.x && r.top < b.y + b.height && r.bottom > b.y).length,
          lines: new Set(lines.map((r) => Math.round(r.top))).size,
          spills: el.scrollWidth > el.clientWidth,
        };
      }, button);
      expect(fit.under).toBe(0);
      expect(fit.spills).toBe(false);
      expect(fit.lines).toBeGreaterThan(1);
    });
  }
}
