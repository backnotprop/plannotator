/**
 * ↑ ↓ Home End in the list (approval "inbox-keyboard-shortcuts"): focus moves
 * between the list's stops (each row, and each group's header) and never
 * opens a thread; Enter does. Tab order is unchanged (no roving tabindex: the
 * rows keep their own actions, design "Tab stays").
 */
import { listStops, stopElement, stopKeyOf, type ListStop } from './listRows';

export type ListMove = 'next' | 'previous' | 'first' | 'last';

/** The stop a move lands on, from `index` among `count` stops (-1: none focused). Null: nowhere to go. */
export function listMoveIndex(count: number, index: number, move: ListMove): number | null {
  if (count === 0) return null;
  switch (move) {
    case 'first':
      return 0;
    case 'last':
      return count - 1;
    case 'next':
      return index < 0 ? 0 : Math.min(count - 1, index + 1);
    case 'previous':
      return index < 0 ? 0 : Math.max(0, index - 1);
  }
}

/**
 * The list's stops on screen, in order: rows (one element per row) and the groups' headers; in the Agents view
 * (agentsView/) each agent's row and its "N more" too, so ↓ ↑ reach a folded agent and open it with Enter.
 */
export const LIST_STOPS = '[data-thread-id], button.ib-band, button[data-agent-head], button[data-agent-more]';
/**
 * Where a list key moves focus from `from` (a row or a group's header), or null: nowhere to go.
 * ↓ ↑ (`down`, `up`) stop on the rows and on every group's header, so a closed group can be reached and opened.
 * Home End (`first`, `last`) and J K with no thread open (`j`, `k`) go to threads only: the first or last row, the
 * next or previous row, from a header the row after or before it. With no row on screen (every group closed) Home
 * and End fall back to the headers.
 */
export function listKeyTarget(body: ParentNode, from: Element | null, key: 'down' | 'up' | 'first' | 'last' | 'j' | 'k'): HTMLElement | null {
  const to = keyStop(listStops(body), stopKeyOf(from), key);
  return to ? stopElement(body, to) : null;
}

function keyStop(all: readonly ListStop[], from: string | null, key: 'down' | 'up' | 'first' | 'last' | 'j' | 'k'): ListStop | null {
  const here = from === null ? -1 : all.findIndex((stop) => stop.key === from);
  if (key === 'down' || key === 'up') {
    const at = listMoveIndex(all.length, here, key === 'down' ? 'next' : 'previous');
    return at === null ? null : (all[at] ?? null);
  }
  const isRow = (stop: ListStop) => stop.row !== null;
  if (key === 'first') return all.find(isRow) ?? all[0] ?? null;
  if (key === 'last') return all.findLast(isRow) ?? all.at(-1) ?? null;
  if (here < 0) return all.find(isRow) ?? null;
  // The nearest row past `from` in the list's order (a row's own neighbour, or the first row under a header).
  return (key === 'j' ? all.slice(here + 1).find(isRow) : all.slice(0, here).findLast(isRow)) ?? null;
}
