/**
 * To's list (packages/inbox/compose/ToPicker.tsx): a row's time is shown whole or not at all, never clipped mid-glyph
 * ("· 7:"). Where it does not fit it wraps out of its one-line box (inbox.css `.ib-cp-ok > .ib-cp-os`), so a
 * scrollWidth check never sees it hidden: this reads where its words are painted. Node-safe; the specs import it.
 */
import type { Locator } from '@playwright/test';

export type TimeShown = 'whole' | 'hidden' | 'clipped' | 'none';

/** Each row's time, by its `data-compose-session`: whole in its box, hidden (wrapped out of it), clipped, or none (no time). */
export function timesShown(rows: Locator): Promise<Record<string, TimeShown>> {
  return rows.evaluateAll((els) => {
    const read = (row: Element): TimeShown => {
      const box = row.querySelector<HTMLElement>('.ib-cp-os');
      if (!box || !box.textContent) return 'none';
      const range = document.createRange();
      range.selectNodeContents(box);
      const words = range.getBoundingClientRect();
      const shown = box.getBoundingClientRect();
      if (words.width === 0 || words.top >= shown.bottom - 0.5) return 'hidden';
      return words.left >= shown.left - 0.5 && words.right <= shown.right + 0.5 ? 'whole' : 'clipped';
    };
    return Object.fromEntries(els.map((row) => [row.getAttribute('data-compose-session') ?? '', read(row)]));
  });
}
