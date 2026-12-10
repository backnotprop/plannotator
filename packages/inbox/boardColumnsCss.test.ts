/**
 * Edit columns' and the lanes' layout rules (board/boardColumns.css), read from the stylesheet: the DOM tests draw no
 * layout. The failures these guard: a phone's editor shrinking every name to a stub (the name must take its own line,
 * the controls a 44 px reach under it); the dialog jumping as rows or the protected-column line come and go (its top
 * must stay put); Counts as not lining up between rows with the arrow and rows without; a lane's name cut before its
 * count and select mode's box give way.
 */
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(import.meta.dir, 'board', 'boardColumns.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');

/** The declarations of the rule whose selector list is exactly `selector`. */
function rule(selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(CSS);
  if (!found) throw new Error(`no rule ${selector}`);
  return Object.fromEntries(
    found[1]!
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => [part.slice(0, part.indexOf(':')).trim(), part.slice(part.indexOf(':') + 1).trim()]),
  );
}

test('a phone: the name the whole width on its own line, every control under it a 44 px reach', () => {
  // One line of controls: four 44 px buttons and Counts as fit a phone's dialog only with no gap between them.
  expect(rule('.ib-bcols-phone .ib-bcols-row')).toMatchObject({ 'flex-wrap': 'wrap', gap: '2px 0' });
  const name = rule('.pn-inbox .ib-bcols-phone .ib-bcols-name');
  expect([name.flex, name.order]).toEqual(['1 1 100%', '-1']);
  expect(rule('.pn-inbox .ib-bcols-phone .ib-bcols-row .ib-iconbtn')).toMatchObject({ width: '44px', height: '44px' });
  expect(rule('.ib-bcols-phone .ib-bcols-as').height).toBe('44px');
});

test('the editor’s top stays put: a fixed top margin, auto below, so it grows downward', () => {
  const dialog = rule('.pn-inbox dialog.ib-dlg.ib-bcols, dialog.ib-dlg.ib-bcols');
  const [top, , bottom] = dialog.margin!.split(/\s+(?![^(]*\))/);
  expect(top).not.toBe('auto');
  expect(bottom).toBe('auto');
});

test('Counts as keeps one width down the rows: the state’s name has its room, a row without the arrow keeps the arrow’s', () => {
  expect(rule('.ib-bcols-ass')['min-width']).toBeDefined();
  expect(rule('.ib-bcols-as > svg, .ib-bcols-arrow')).toMatchObject({ flex: 'none', width: '13px' });
});

test('a lane’s heading: the name gives way last; the mark, the count and select mode’s box keep their size', () => {
  expect(rule('.ib-lane-h > .ib-smark, .ib-lane-h > .ib-lane-n, .ib-lane-top > .ib-blane-box').flex).toBe('none');
  expect(rule('.ib-lane-h > .ib-lane-l')['min-width']).toBe('0');
});
