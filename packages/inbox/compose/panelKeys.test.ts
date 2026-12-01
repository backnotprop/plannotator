/**
 * The keys' walk of New message's panels (panelKeys.ts): ↓ ↑ wrap within a column and step over rows that can't be
 * picked, → ← move between columns and land on the column's current choice, and ← → in the filter move the caret
 * while there are words to move it in. The failures this catches: a cursor stuck on an unpickable row, a column
 * with nothing to pick taking the cursor, → landing on a row other than the one To names, and arrows that steal the
 * caret from typed words.
 */
import { describe, expect, test } from 'bun:test';
import { arrowLeavesFilter, panelMove, panelSettle, type PanelColumn } from './panelKeys';

const rail: PanelColumn = { id: 'rail', keys: ['studio', 'laptop'], current: 'laptop' };
const main: PanelColumn = { id: 'main', keys: ['a', 'b', 'gone', 'c'], current: 'b', skip: (key) => key === 'gone' };
const side: PanelColumn = { id: 'side', keys: ['x', 'y'], current: 'y' };
const empty: PanelColumn = { id: 'empty', keys: [] };

describe('panelMove', () => {
  test('↓ and ↑ wrap within the column and step over a row that cannot be picked', () => {
    expect(panelMove([main], { col: 'main', key: 'b' }, 'ArrowDown')).toEqual({ col: 'main', key: 'c' });
    expect(panelMove([main], { col: 'main', key: 'c' }, 'ArrowDown')).toEqual({ col: 'main', key: 'a' });
    expect(panelMove([main], { col: 'main', key: 'a' }, 'ArrowUp')).toEqual({ col: 'main', key: 'c' });
    expect(panelMove([main], { col: 'main', key: 'c' }, 'ArrowUp')).toEqual({ col: 'main', key: 'b' });
  });

  test('with nothing highlighted, ↓ lands on the first row and ↑ on the last', () => {
    expect(panelMove([main], { col: 'main', key: null }, 'ArrowDown')).toEqual({ col: 'main', key: 'a' });
    expect(panelMove([main], { col: 'main', key: null }, 'ArrowUp')).toEqual({ col: 'main', key: 'c' });
  });

  test('→ and ← move to the column beside it, on its current choice', () => {
    expect(panelMove([rail, main, side], { col: 'main', key: 'a' }, 'ArrowRight')).toEqual({ col: 'side', key: 'y' });
    expect(panelMove([rail, main, side], { col: 'main', key: 'a' }, 'ArrowLeft')).toEqual({ col: 'rail', key: 'laptop' });
    expect(panelMove([rail, main, side], { col: 'side', key: 'x' }, 'ArrowLeft')).toEqual({ col: 'main', key: 'b' });
  });

  test('a column with nothing to pick is stepped over, and there is no column past the edge', () => {
    expect(panelMove([main, empty, side], { col: 'main', key: 'a' }, 'ArrowRight')).toEqual({ col: 'side', key: 'y' });
    expect(panelMove([main, side], { col: 'side', key: 'x' }, 'ArrowRight')).toEqual({ col: 'side', key: 'x' });
    expect(panelMove([main, side], { col: 'main', key: 'a' }, 'ArrowLeft')).toEqual({ col: 'main', key: 'a' });
  });

  test('→ into a column whose current choice is not there lands level with the row left', () => {
    const plain: PanelColumn = { id: 'plain', keys: ['p', 'q', 'r'] };
    expect(panelMove([main, plain], { col: 'main', key: 'c' }, 'ArrowRight')).toEqual({ col: 'plain', key: 'r' });
    expect(panelMove([main, plain], { col: 'main', key: 'b' }, 'ArrowRight')).toEqual({ col: 'plain', key: 'q' });
  });
});

describe('panelSettle', () => {
  test('keeps a cursor whose row is still there, else goes to the current choice, else the first row', () => {
    expect(panelSettle([main], { col: 'main', key: 'c' })).toEqual({ col: 'main', key: 'c' });
    expect(panelSettle([main], { col: 'main', key: 'went' })).toEqual({ col: 'main', key: 'b' });
    expect(panelSettle([{ ...main, current: null }], { col: 'main', key: 'gone' })).toEqual({ col: 'main', key: 'a' });
    expect(panelSettle([main, side], { col: 'nowhere', key: null })).toEqual({ col: 'main', key: 'b' });
  });
});

describe('arrowLeavesFilter', () => {
  test('an empty filter lets ← and → move between columns', () => {
    expect(arrowLeavesFilter('ArrowRight', { value: '', selectionStart: 0, selectionEnd: 0 })).toBe(true);
    expect(arrowLeavesFilter('ArrowLeft', { value: '', selectionStart: 0, selectionEnd: 0 })).toBe(true);
  });

  test('with words, only from the caret end that way, and never over a selection', () => {
    expect(arrowLeavesFilter('ArrowRight', { value: 'harb', selectionStart: 4, selectionEnd: 4 })).toBe(true);
    expect(arrowLeavesFilter('ArrowRight', { value: 'harb', selectionStart: 2, selectionEnd: 2 })).toBe(false);
    expect(arrowLeavesFilter('ArrowLeft', { value: 'harb', selectionStart: 4, selectionEnd: 4 })).toBe(false);
    expect(arrowLeavesFilter('ArrowLeft', { value: 'harb', selectionStart: 0, selectionEnd: 0 })).toBe(true);
    expect(arrowLeavesFilter('ArrowRight', { value: 'harb', selectionStart: 0, selectionEnd: 4 })).toBe(false);
  });
});
