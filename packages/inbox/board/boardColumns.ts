/**
 * The Board's columns, edited (inbox-lanes.ts): pure functions from the list the Board has to the list the person
 * means, sent whole to `POST /api/inbox/board/lanes`. Ids are kept, so a rename or a move never changes what a column is.
 */
import type { InboxCardWire, InboxLane, InboxLaneKind } from '@plannotator/core/inbox-types';
import { INBOX_LANE_NAME_MAX, INBOX_LANES_MAX, inboxLaneNameKey } from '@plannotator/core/inbox-types';
import { InboxApiError } from '../api';
import type { BoardLaneEdit } from '../data/boardLanesApi';
import { laneOfCard, type BoardColumns } from './model';

export { INBOX_LANE_NAME_MAX, INBOX_LANES_MAX };

/** The lanes as the edit sends them: ids, names, colours and kinds. */
export function laneEdits(lanes: readonly InboxLane[]): BoardLaneEdit[] {
  return lanes.map((lane) => ({ id: lane.id, name: lane.name, color: lane.color, kind: lane.kind }));
}

/** A name read as one line, or null when it is empty. */
export function cleanLaneName(value: string): string | null {
  const name = value.replace(/\s+/g, ' ').trim();
  return name === '' ? null : name;
}

/** Whether another lane (not `self`) already has this name, ignoring case and spaces. */
export function laneNameTaken(lanes: readonly Pick<InboxLane, 'id' | 'name'>[], name: string, self: string | null): boolean {
  const key = inboxLaneNameKey(name);
  return lanes.some((lane) => lane.id !== self && inboxLaneNameKey(lane.name) === key);
}

/** Where a column added from the Board goes: before the first Done column, so a new step sits among the work and not after the end. */
export function addedAt(lanes: readonly BoardLaneEdit[]): number {
  const done = lanes.findIndex((lane) => lane.kind === 'done');
  return done < 0 ? lanes.length : done;
}

/** A column added: the kind of the column before it (a step of the same work), In progress when that one is Done or Backlog. */
export function addLane(lanes: readonly BoardLaneEdit[], name: string, kind?: InboxLaneKind): BoardLaneEdit[] {
  const at = addedAt(lanes);
  const before = lanes[at - 1]?.kind;
  const own: InboxLaneKind = kind ?? (before === 'todo' || before === 'in_progress' || before === 'in_review' ? before : 'in_progress');
  return [...lanes.slice(0, at), { name, color: null, kind: own }, ...lanes.slice(at)];
}

export function renameLane(lanes: readonly BoardLaneEdit[], id: string, name: string): BoardLaneEdit[] {
  return lanes.map((lane) => (lane.id === id ? { ...lane, name } : lane));
}

export function colorLane(lanes: readonly BoardLaneEdit[], id: string, color: string | null): BoardLaneEdit[] {
  return lanes.map((lane) => (lane.id === id ? { ...lane, color } : lane));
}

export function kindLane(lanes: readonly BoardLaneEdit[], id: string, kind: InboxLaneKind): BoardLaneEdit[] {
  return lanes.map((lane) => (lane.id === id ? { ...lane, kind } : lane));
}

/** A column moved from one place to another (clamped): the list's order after a drag or a Move left / right. */
export function moveLane<T>(lanes: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= lanes.length) return [...lanes];
  const next = [...lanes];
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item!);
  return next;
}

/** How many cards read in each lane (Cancelled left out), by lane id: what Delete asks about. */
export function laneCounts(cards: readonly InboxCardWire[], board: BoardColumns): Map<string, number> {
  const counts = new Map<string, number>(board.lanes.map((lane) => [lane.id, 0]));
  for (const card of cards) {
    if (card.column === 'dropped') continue;
    const id = laneOfCard(card, board).id;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/** Whether removing this lane leaves a Board the server accepts: at least one other column, and one Done column. */
export function canRemoveLane(lanes: readonly Pick<InboxLane, 'id' | 'kind'>[], id: string): boolean {
  const rest = lanes.filter((lane) => lane.id !== id);
  return rest.length > 0 && rest.some((lane) => lane.kind === 'done');
}

/** The words for a refused or failed edit. A stale list says so; the server's own words stand for a bad name. */
export function boardRefusal(cause: unknown): { line: string; stale: boolean } {
  if (cause instanceof InboxApiError) {
    if (cause.code === 'board_changed') return { line: 'The columns changed somewhere else. Showing the latest; make your change again.', stale: true };
    if (cause.code === 'validation_error' || cause.code === 'lane_not_empty' || cause.code === 'lane_not_found') return { line: cause.message, stale: false };
  }
  return { line: 'That did not save. Try again.', stale: false };
}
