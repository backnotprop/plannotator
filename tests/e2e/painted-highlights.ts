import { expect, type Page } from './inbox-test';

/** The words `name` paints (CSS.highlights) are there, and each has its rule: inbox.css scopes them to the places that paint. */
export async function expectPaintedHighlight(page: Page, name: string): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((name) => {
        const ranges = [...((CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights.get(name) ?? [])];
        if (ranges.length === 0) return `${name} is not painted`;
        const clear = (colour: string) => colour === 'transparent' || /, 0\)$|\/ 0\)$/.test(colour);
        const bare = ranges.map((range) => range.startContainer.parentElement!).filter((element) => {
          const style = getComputedStyle(element, `::highlight(${name})`);
          return clear(style.backgroundColor) && !clear(style.color);
        });
        return bare.map((element) => `no ::highlight(${name}) rule for ${element.outerHTML.slice(0, 120)}`).join('\n');
      }, name),
    )
    .toBe('');
}
