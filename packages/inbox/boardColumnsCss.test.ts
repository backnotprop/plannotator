/**
 * Edit columns' and the lanes' layout (board/boardColumns.css), read from the stylesheet because the DOM tests draw no
 * layout. Each test checks what the person gets, not the values chosen for it. The failures these guard: a phone's
 * editor squeezing every name to a stub (the name must take a line of its own, the controls under it); a control on a
 * phone smaller than a 44 px reach; the editor jumping as rows come and go (its top must stay put); a long list pushing
 * the heading's ✕ or the foot's Done off the screen (the rows must scroll between them); Counts as not lining up
 * between rows with the arrow and rows without; a lane's name not giving way first.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(import.meta.dir, 'board', 'boardColumns.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');

/** Every declaration that applies to `selector`, from each rule whose selector list names it, later rules winning. */
function style(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, selectors, body] of CSS.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!selectors!.split(',').some((s) => s.trim() === selector)) continue;
    for (const part of body!.split(';').map((p) => p.trim()).filter(Boolean)) out[part.slice(0, part.indexOf(':')).trim()] = part.slice(part.indexOf(':') + 1).trim();
  }
  return out;
}
const px = (value: string | undefined) => Number(/^(\d+(?:\.\d+)?)px$/.exec(value ?? '')?.[1] ?? NaN);

test('a phone: the name has a line of its own, the whole width, and never shrinks to a stub', () => {
  expect(style('.ib-bcols-phone .ib-bcols-row')['flex-wrap']).toBe('wrap');
  const name = style('.pn-inbox .ib-bcols-phone .ib-bcols-name');
  // A basis of the whole row puts every other control on the next line.
  expect(name.flex?.split(/\s+/)[2]).toBe('100%');
  expect(Number(name.order)).toBeLessThan(0);
});

test('a phone: every control of a row is at least a 44 px reach', () => {
  const button = style('.pn-inbox .ib-bcols-phone .ib-bcols-row .ib-iconbtn');
  expect(Math.min(px(button.width), px(button.height))).toBeGreaterThanOrEqual(44);
  expect(px(style('.ib-bcols-phone .ib-bcols-as').height)).toBeGreaterThanOrEqual(44);
  expect(px(style('.pn-inbox .ib-bcols-phone .ib-bcols-name')['min-height'])).toBeGreaterThanOrEqual(44);
});

test('a phone: Counts as reads "Counts as …" with no second mark (the colour button shows it)', () => {
  expect(style('.ib-bcols-phone .ib-bcols-asl').display).not.toBe('none');
  expect(style('.ib-bcols-phone .ib-bcols-as > .ib-smark').display).toBe('none');
});

test('the editor’s top stays put and a long list scrolls between the heading and the foot', () => {
  const dialog = style('dialog.ib-dlg.ib-bcols');
  const [top, , bottom] = dialog.margin!.split(/\s+(?![^(]*\))/);
  expect([top === 'auto', bottom]).toEqual([false, 'auto']);
  // The dialog itself never scrolls (that would take the heading and the foot with it); the list does.
  expect(dialog.overflow).toBe('hidden');
  for (const level of ['dialog.ib-dlg.ib-bcols[open]', '.ib-bcols > .ib-dlg-in', '.ib-bcols-in']) {
    expect([level, style(level)['flex-direction'], style(level)['min-height']]).toEqual([level, 'column', '0']);
  }
  // A fieldset's content box does not shrink as a flex item would: the read-only fieldset must draw no box of its own.
  expect(style('.ib-bcols-lock').display).toBe('contents');
  expect([style('.ib-bcols-list')['overflow-y'], style('.ib-bcols-list')['min-height']]).toEqual(['auto', '0']);
  // A row squeezed by the list's height would draw its controls over the next row's name.
  expect(style('.ib-bcols-list > .ib-bcols-row').flex).toBe('none');
});

test('a phone: no stacked buttons at the foot; New column scrolls with the rows; a wider screen lays out as before', () => {
  // Phone dialogs stack their buttons (inbox.css); this foot must stay one row, Restore at the left and Done at the right.
  const foot = style('.ib-dlg.ib-bcols-phone .ib-bcols-foot');
  expect([foot['flex-direction'], foot['flex-wrap']]).toEqual(['row', 'nowrap']);
  expect(px(style('.pn-inbox .ib-bcols-phone .ib-bcols-foot .ib-lnk')['min-height'])).toBeGreaterThanOrEqual(44);
  // On a phone the list and New column scroll together between the heading and the foot, and the list itself does not.
  const scroll = style('.ib-bcols-phone .ib-bcols-scroll');
  expect([scroll.display, scroll['flex-direction'], scroll['overflow-y'], scroll['min-height']]).toEqual(['flex', 'column', 'auto', '0']);
  expect(style('.ib-bcols-phone .ib-bcols-scroll > .ib-bcols-list').overflow).toBe('visible');
  expect(style('.pn-inbox .ib-bcols-phone .ib-bcols-new').flex).toBe('none');
  // Wider than a phone, the wrapper draws no box: the list scrolls and New column stays under it, as before.
  expect(style('.ib-bcols-scroll').display).toBe('contents');
});

test('Counts as keeps one width down the rows: a row without the arrow keeps the arrow’s room', () => {
  // One rule sizes both, so the room is always the arrow's width.
  expect(style('.ib-bcols-arrow')).toEqual(style('.ib-bcols-as > svg'));
  expect(style('.ib-bcols-arrow').flex).toBe('none');
});

test('a lane’s heading: the name gives way first; the mark, the count and select mode’s box keep their size', () => {
  for (const kept of ['.ib-lane-h > .ib-smark', '.ib-lane-h > .ib-lane-n', '.ib-lane-top > .ib-blane-box']) expect(style(kept).flex).toBe('none');
  expect(style('.ib-lane-h > .ib-lane-l')['min-width']).toBe('0');
});
