/**
 * Menus open at once, and a press on a touch screen shows the control's own hover look (inbox.css, pressFeedback.css).
 *
 * What this catches: the Inbox's menus getting an open animation back on a desktop (the owner, 2026-12-04: menus
 * should feel instant); a phone's sheet rising slower than 120 ms, or moving at all under reduced motion; a press look
 * that is not the exact look the control has on hover (a new colour, a press-in, a selected sidebar row changing), or
 * a phone's funnel, which has no hover look, getting one when pressed.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const inbox = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8');
const press = readFileSync(join(import.meta.dir, 'pressFeedback.css'), 'utf8');

/** The declarations of the rule whose selector list is exactly `selector` (the last one, or the first), trimmed. */
function body(css: string, selector: string, which: 'first' | 'last' = 'last'): string {
  const lines = css.split('\n').filter((line) => line.trim().startsWith(`${selector} {`));
  expect(lines.length).toBeGreaterThan(0);
  const line = which === 'first' ? lines[0]! : lines.at(-1)!;
  return line.slice(line.indexOf('{') + 1, line.lastIndexOf('}')).trim();
}

describe('menus open at once', () => {
  test('a desktop menu has no open animation; a phone sheet rises in 120 ms, and not at all under reduced motion', () => {
    expect(body(inbox, '.ib-pm')).not.toMatch(/animation/);
    expect(inbox).toMatch(/--ib-sheet-rise: ib-pm-up 120ms /);
    expect(body(inbox, '.ib-pm-pos[data-phone] .ib-pm')).toContain('animation: var(--ib-sheet-rise)');
    expect(inbox).toContain('@media (prefers-reduced-motion: reduce) { .ib-pm-pos[data-phone] .ib-pm { animation: none; } }');
  });
});

describe('a press on a touch screen shows the hover look', () => {
  test('each pressed control takes exactly the declarations of its own hover rule', () => {
    expect(body(press, '.ib-pm .ib-pmi:active:not([data-disabled])')).toBe(body(inbox, '.ib-pmi[data-highlighted]'));
    // The funnel's hover outside the phone layout (the first rule; the phone's own comes later).
    expect(body(press, '.pn-inbox :is(.ib-lflt, .ib-tidytrig):active')).toBe(body(inbox, '.pn-inbox .ib-lflt:hover, .pn-inbox .ib-lflt[data-popup-open]', 'first'));
    expect(body(press, '.pn-inbox :is(.ib-lflt, .ib-tidytrig):active')).toBe(body(inbox, '.pn-inbox .ib-tidytrig:hover, .pn-inbox .ib-tidytrig[data-popup-open], .pn-inbox .ib-tidytrig[data-open]'));
    expect(body(press, '.pn-inbox .ib-iconbtn:active')).toBe(body(inbox, '.pn-inbox .ib-iconbtn:hover'));
    expect(body(press, '.pn-inbox .ib-proj:active:not(.ib-on)')).toBe(body(inbox, '.ib-projrow:hover .ib-proj:not(.ib-on)'));
    expect(body(press, '.pn-inbox .ib-nav:active:not(.ib-on):not(:disabled)')).toBe(body(inbox, '.ib-nav:hover:not(.ib-on):not(:disabled)'));
  });

  test('touch only, a phone funnel stays plain as on hover, and nothing presses in or changes a button', () => {
    expect(press.match(/@media[^{]*/g)!.every((query) => query.includes('(hover: none)') && query.includes('(pointer: coarse)'))).toBe(true);
    // The phone layout's funnel hover (the last rule) and its press are the same plain look.
    expect(body(press, '.pn-inbox .ib-lflt:active')).toBe(body(inbox, '.pn-inbox .ib-lflt:hover, .pn-inbox .ib-lflt[data-popup-open]', 'last'));
    expect(press.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/transform|filter|\.ib-btn/);
  });
});
