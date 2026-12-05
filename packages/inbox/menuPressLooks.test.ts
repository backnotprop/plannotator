/**
 * Menus open at once on a desktop, and every phone sheet rises at one speed (inbox.css, plans.css, prs.css).
 *
 * What this catches: the Inbox's dropdown menu getting an open animation back on a desktop, so its rows come a few
 * frames after the press; one phone sheet rising slower than the others (each had its own 200 ms), or any of them
 * moving under reduced motion. The press looks on a touch screen are pressLooks.test.ts's.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (file: string) => readFileSync(join(import.meta.dir, file), 'utf8');
const inbox = read('inbox.css');
const plans = read('plans/plans.css');
const prs = read('prs/prs.css');

/** The declarations of the last rule whose selector list is exactly `selector`, on one line. */
function body(css: string, selector: string): string {
  const lines = css.split('\n').filter((line) => line.trim().startsWith(`${selector} {`));
  expect(lines.length).toBeGreaterThan(0);
  const line = lines.at(-1)!;
  return line.slice(line.indexOf('{') + 1, line.lastIndexOf('}')).trim();
}
const animation = (rule: string) => /animation:\s*([^;]+);/.exec(rule)?.[1]?.trim();

describe('menus open at once; phone sheets rise at one speed', () => {
  test('a desktop menu has no open animation', () => {
    expect(body(inbox, '.ib-pm')).not.toMatch(/animation/);
  });

  test('every phone sheet rises in 120 ms, and none moves under reduced motion', () => {
    expect(inbox).toMatch(/--ib-sheet-rise: ib-pm-up 120ms /);
    const sheets: [string, string, string][] = [
      [inbox, '.ib-pm-pos[data-phone] .ib-pm', 'var(--ib-sheet-rise)'],
      [inbox, '.ib-prpop.ib-prpop-sheet', 'var(--ib-sheet-rise)'],
      [inbox, '.ib-tidy-pos[data-phone] .ib-tidy', '120ms'],
      [inbox, '.ib-fsheet', '120ms'],
      [inbox, '.ib-oq-pos[data-phone] .ib-oq', '120ms'],
      [plans, '.ib-shr[data-phone]', '120ms'],
      [prs, '.ib-prpop[data-phone]', '120ms'],
    ];
    for (const [css, selector, speed] of sheets) expect(animation(body(css, selector))).toContain(speed);
    for (const [css, selector] of [
      [inbox, '.ib-pm-pos[data-phone] .ib-pm'],
      [inbox, '.ib-tidy-pos[data-phone] .ib-tidy'],
      [inbox, '.ib-fsheet'],
      [inbox, '.ib-oq-pos[data-phone] .ib-oq'],
      [plans, '.ib-shr[data-phone]'],
      [prs, '.ib-prpop[data-phone]'],
    ] as const) {
      expect(css).toContain(`@media (prefers-reduced-motion: reduce) { ${selector} { animation: none; } }`);
    }
  });
});
