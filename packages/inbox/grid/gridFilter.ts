/**
 * Grid's filter (the owner, 2026-11-29: "I just need ways to filter it. What ended up with PRs versus what didn't?"):
 * Needs you and Not moving, and the PR picks the list's own filter has (Open, Draft, Merged, Closed, Has a PR, No
 * PR). Picks in one section keep a line that matches any of them; the two sections together keep a line that matches
 * both. This window's state only: no server, no setting, nothing saved. Pure.
 */
import type { GridLine } from '../../shared/inbox/grid';
import type { PullPick } from '../listFilter';

export type GridStatePick = 'you' | 'quiet';

export interface GridFilter {
  states: readonly GridStatePick[];
  pulls: readonly PullPick[];
}

export const NO_GRID_FILTER: GridFilter = { states: [], pulls: [] };

/** The state section's rows, in order: the groups' own headings. */
export const GRID_STATE_OPTIONS: ReadonlyArray<{ value: GridStatePick; label: string }> = [
  { value: 'you', label: 'Needs you' },
  { value: 'quiet', label: 'Not moving' },
];

export const gridPickCount = (filter: GridFilter): number => filter.states.length + filter.pulls.length;

/** Not moving keeps Stale lines too (round 4): work quiet for three hours is still work that is not moving. */
export function gridStateMatches(line: Pick<GridLine, 'group'>, pick: GridStatePick): boolean {
  return line.group === pick || (pick === 'quiet' && line.group === 'stale');
}

/**
 * As the list's, on the thread's own PR (`rowPull`): a thread whose PR is another line's work still has a PR, so No PR
 * and Has a PR keep what the Inbox list keeps. A PR whose state is not known yet is kept by Has a PR alone.
 */
export function gridPullMatches(line: Pick<GridLine, 'rowPull'>, pick: PullPick): boolean {
  if (pick === 'none') return line.rowPull === null;
  if (pick === 'any') return line.rowPull !== null;
  return line.rowPull === pick;
}

/** The line is kept by the filter; `skip`: one section left out (a menu row's count says what its own pick would keep). */
export function gridLineMatches(line: Pick<GridLine, 'group' | 'rowPull'>, filter: GridFilter, skip?: 'states' | 'pulls'): boolean {
  if (skip !== 'states' && filter.states.length > 0 && !filter.states.some((pick) => gridStateMatches(line, pick))) return false;
  if (skip !== 'pulls' && filter.pulls.length > 0 && !filter.pulls.some((pick) => gridPullMatches(line, pick))) return false;
  return true;
}
