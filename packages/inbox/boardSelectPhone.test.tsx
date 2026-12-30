/**
 * The Board's select mode on a phone and each lane's box (board/useBoardSelect.tsx, cardPick.tsx LanePickBox), as the
 * Pull requests board has them. The failures these guard: a phone with no way to move several cards; the picks'
 * actions on a phone in a header row too narrow for them instead of the sheet at the bottom; Move to's menu drawn as a
 * desktop popover on a phone; the toast covering the sheet; a lane's box that picks the wrong cards, never shows the
 * mixed state, or names itself in a native title; a List group's box picking rows folded out of sight.
 */
import { expect, test } from 'bun:test';
import { expectFocusOn } from '../../tests/helpers/focus';
import { act } from 'react';
import { $, $$, CARDS, box, card, click, draw, hasDom, json, moveTo, net, pickedIds, useBoardHarness, wait } from './boardSelect.fixtures';

const { BOARD_LAYOUT_COOKIE } = await import('./board/boardLayout');

useBoardHarness();
const laneBox = (lane: string) => $(`[data-lane="${lane}"] [data-board-lane-box] [role="checkbox"]`)!;

test.if(hasDom)('a phone: Select in the header, picks in the stacked list, Move to in a sheet at the bottom', async () => {
  const drawn = draw({ phone: true });
  expect($('[data-board-sheet]')).toBeNull();
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  click(box('crd_march'));
  expect(drawn.opened).toEqual([]);
  // The sheet holds the picks' actions; the header keeps its own controls and Done.
  const sheet = $('[data-board-sheet]')!;
  expect(sheet.classList.contains('ib-prs-picksheet')).toBe(true);
  // A named group (one control: never a toolbar, which promises arrow keys).
  expect([sheet.getAttribute('role'), sheet.getAttribute('aria-label')]).toEqual(['group', 'Selected cards']);
  expect(sheet.querySelector('[data-board-picked]')!.textContent).toBe('2 selected');
  expect($('.ib-bhead [data-board-actions]')).toBeNull();
  expect($('.ib-bhead [data-board-select="done"]')).not.toBeNull();
  // The window's toast sits above the sheet (toastAbove.ts marks the root).
  expect($('.pn-inbox')!.hasAttribute('data-prs-sheet')).toBe(true);
  await moveTo('in_progress');
  expect($('.ib-pm-pos[data-phone]')).toBeNull();
  expect(net.writes.map((w) => w.moves.map((m) => `${m.card}:${m.column}`))).toEqual([['crd_dock:in_progress', 'crd_march:in_progress']]);
  expect($('[data-board-sheet]')).toBeNull();
  expect($('.pn-inbox')!.hasAttribute('data-prs-sheet')).toBe(false);
  expect(pickedIds()).toEqual([]);
  expectFocusOn($('[data-board-select="select"]'), 'Select');
  expect(drawn.toasts.at(-1)!.lead).toBe('Moved to In progress');
});

test.if(hasDom)('a phone: a refusal shows inside the sheet, above Move to, never off screen above the list', async () => {
  draw({ phone: true });
  net.bulk = () => json({ error: 'Not now.', code: 'conflict' }, 409);
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  click(box('crd_march'));
  await moveTo('done');
  const alerts = $$('[role="alert"]');
  expect(alerts.map((el) => [el.closest('[data-board-sheet]') !== null, el.textContent])).toEqual([[true, 'None of the 2 cards moved. Try again.']]);
  expect(alerts[0]!.compareDocumentPosition($('[data-board-sheet] [data-board-move]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test.if(hasDom)('a phone’s Move to opens as a sheet (the filter menu’s), over a scrim', async () => {
  draw({ phone: true });
  click($('[data-board-select="select"]')!);
  click(box('crd_dock'));
  const trigger = $('[data-board-move]')!;
  act(() => void trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })));
  click(trigger);
  await wait(20);
  expect($('.ib-pm-pos[data-phone] [data-board-move-menu]')).not.toBeNull();
  expect($('.ib-pm-scrim')).not.toBeNull();
});

test.if(hasDom)('each lane’s box picks the lane, shows mixed when some are picked, and clears it when all are', () => {
  draw();
  expect($('[data-board-lane-box]')).toBeNull();
  click($('[data-board-select="select"]')!);
  // Only lanes with cards have one.
  expect($$('[data-board-lane-box]').map((el) => el.closest<HTMLElement>('[data-lane]')!.dataset.lane)).toEqual(['backlog', 'todo', 'in_progress']);
  expect(laneBox('backlog').getAttribute('aria-label')).toBe('Select all in Backlog');
  // Named by the Board's own tooltip, never a native title.
  expect(laneBox('backlog').hasAttribute('title')).toBe(false);
  // The box is not in the heading that names the lane ("Backlog 2", not "Select all in Backlog Backlog 2").
  expect($('#ib-lane-backlog [data-board-lane-box]')).toBeNull();
  expect($('#ib-lane-backlog')!.textContent).toBe('Backlog2');
  click(laneBox('backlog'));
  expect(pickedIds()).toEqual(['crd_dock', 'crd_tide']);
  expect(laneBox('backlog').getAttribute('aria-checked')).toBe('true');
  click(box('crd_tide'));
  expect(laneBox('backlog').getAttribute('aria-checked')).toBe('mixed');
  click(box('crd_march'));
  expect(laneBox('todo').getAttribute('aria-checked')).toBe('true');
  // Mixed: the box picks the rest; all picked: it clears the lane, and only that lane.
  click(laneBox('backlog'));
  expect(pickedIds()).toEqual(['crd_dock', 'crd_tide', 'crd_march']);
  click(laneBox('backlog'));
  expect(pickedIds()).toEqual(['crd_march']);
  expect(laneBox('backlog').getAttribute('aria-checked')).toBe('false');
  expect($('[data-board-picked]')!.textContent).toBe('1 selected');
});

test.if(hasDom)('a List group’s box opens a folded group, so what it picks is on screen', () => {
  net.stored.set(BOARD_LAYOUT_COOKIE, 'list');
  const shipped = card('crd_shipped', 'Ship the harbor map', 'done', { moved_at: new Date().toISOString() });
  draw({ model: { serverSession: 's', cursor: 1, cards: [...CARDS, shipped], dropped_unseen: 0, seen_seq: 10 } });
  click($('[data-board-select="select"]')!);
  // No box in a group's heading; every group, an empty one too, holds the box's room, so the titles line up.
  expect($$('.ib-blgroup-h [data-board-lane-box]')).toHaveLength(0);
  expect($$('.ib-blgroup-top').map((el) => el.firstElementChild!.matches('[data-board-lane-box], [data-board-lane-room]'))).toEqual([true, true, true, true, true]);
  const fold = $('[data-board-list-fold="done"]')!;
  expect(fold.getAttribute('aria-expanded')).toBe('false');
  click($('[data-list-group="done"] [data-board-lane-box] [role="checkbox"]')!);
  expect(fold.getAttribute('aria-expanded')).toBe('true');
  expect(pickedIds()).toEqual(['crd_shipped']);
  expect($('[data-list-group="done"] [data-board-lane-box] [role="checkbox"]')!.getAttribute('aria-checked')).toBe('true');
});
