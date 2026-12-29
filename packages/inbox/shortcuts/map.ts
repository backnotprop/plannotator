/**
 * The shortcut map's layout (components/ShortcutMap.tsx): which registry
 * actions share a row, in what order, in which group and column. The keys and
 * words come from the registry; this says only where they go.
 */
import type { ShortcutScopeDefinition } from '@plannotator/ui/shortcuts';
import type { OpenReviewKeys } from './review';
import { inboxAppShortcuts, inboxArtifactsShortcuts, inboxBoardShortcuts, inboxDecisionShortcuts, inboxFileViewerShortcuts, inboxListShortcuts, inboxListPickShortcuts, inboxPrBoardShortcuts, inboxSearchShortcuts, inboxThreadShortcuts, inboxTileShortcuts } from './index';

export type Ref = { scope: ShortcutScopeDefinition<any>; action: string; only?: number };

export interface MapRow {
  /** The row's words; absent: the first action's description. */
  label?: string;
  /** The actions whose keys the row shows, in order (J K: next, then previous). */
  keys: Ref[];
  /** Actions the row stands for without showing their keys again (Escape in every scope). */
  also?: Ref[];
  /** The keys are a range's ends: 1–9. */
  range?: true;
}

export interface MapGroup {
  title: string;
  rows: MapRow[];
  /** The open review's keys (withReviewKeys): drawn as they are, never left out for being the review's. */
  review?: true;
}

const app = (action: string): Ref => ({ scope: inboxAppShortcuts, action });
const list = (action: string): Ref => ({ scope: inboxListShortcuts, action });
const thread = (action: string): Ref => ({ scope: inboxThreadShortcuts, action });
const file = (action: string, only?: number): Ref => ({ scope: inboxFileViewerShortcuts, action, only });
const grid = (action: string, only?: number): Ref => ({ scope: inboxArtifactsShortcuts, action, only });
const board = (action: string, only?: number): Ref => ({ scope: inboxBoardShortcuts, action, only });
const tiles = (action: string, only?: number): Ref => ({ scope: inboxTileShortcuts, action, only });
const decide = (action: string, only?: number): Ref => ({ scope: inboxDecisionShortcuts, action, only });
/** The four arrows of a move, each its own keycap with no "or" between them. */
const arrows = (ref: (action: string, only?: number) => Ref, action: string): Ref[] => [0, 1, 2, 3].map((i) => ref(action, i));

/**
 * Two columns: Everywhere and List on the left, Thread and Files on the right. Every key of an open file or of the
 * Artifacts grid is in Files (approval "inbox-keyboard-keys-2026-11-07", item 6), so Thread keeps movement and verbs.
 */
export const MAP_COLUMNS: MapGroup[][] = [
  [
    {
      title: 'Everywhere',
      rows: [
        { keys: [{ scope: inboxSearchShortcuts, action: 'openSearch' }] },
        { keys: [app('openMap')] },
        { keys: [app('compose')] },
        { keys: [app('refresh')] },
        { keys: [app('goInbox')] },
        { keys: [app('goBoard')] },
        { keys: [app('goPulls')] },
        { keys: [app('goDrafts')] },
        { keys: [app('goSettings')] },
        { keys: [app('toggleSidebar')] },
      ],
    },
    {
      title: 'List',
      rows: [
        { label: 'Move between threads', keys: [list('previous'), list('next')] },
        { label: 'First or last thread', keys: [list('first'), list('last')] },
        { keys: [list('open')] },
        { keys: [list('filter')] },
        { keys: [thread('markRead')] },
        { keys: [thread('archive')] },
        { keys: [thread('snooze')] },
        { keys: [thread('undo')] },
        { label: 'Row, card or message menu', keys: [list('rowMenu')], also: [thread('messageMenu')] },
        { keys: arrows(board, 'move') },
        { keys: [board('ends')] },
      ],
    },
  ],
  [
    {
      title: 'Thread',
      rows: [
        { keys: [thread('find')] },
        { keys: [thread('reply')] },
        { label: 'Send the reply', keys: [thread('send')] },
        { label: 'Next or previous thread', keys: [thread('nextThread'), thread('previousThread')] },
        { label: 'Next or previous message', keys: [thread('nextMessage'), thread('previousMessage')] },
        { keys: [thread('firstNew')] },
        { keys: [thread('openItems')] },
        { keys: [thread('close')], also: [app('leavePage'), file('escape'), { scope: inboxPrBoardShortcuts, action: 'leaveSelect' }, { scope: inboxListPickShortcuts, action: 'leavePicks' }] },
      ],
    },
    {
      title: 'Decide',
      rows: [
        { keys: [decide('pick', 0), decide('pick', 8)], also: [decide('pick')], range: true },
        { keys: [decide('accept')] },
      ],
    },
    {
      title: 'Files',
      rows: [
        { keys: [thread('openNewest')] },
        { keys: arrows(tiles, 'move') },
        { keys: [thread('artifacts')] },
        { keys: arrows(grid, 'move') },
        { keys: [grid('ends')] },
        { keys: [thread('fullScreen')] },
        { label: 'Next or previous file', keys: [file('next', 0), file('previous', 0)], also: [file('next'), file('previous')] },
        { keys: [file('toggleTools')] },
        { keys: [file('toggleAnnotate')] },
        { keys: [file('commentVideo')] },
      ],
    },
  ],
];

export const present = (ref: Ref) => ref.scope.shortcuts[ref.action] !== undefined;

/** The map's rows as they are drawn now: a row whose actions are all absent (an extra that is off) is left out. */
export function mapColumns(columns: MapGroup[][] = MAP_COLUMNS): MapGroup[][] {
  return columns.map((groups) => groups.map((group) => ({ ...group, rows: group.rows.filter((row) => row.keys.some(present)) })).filter((group) => group.rows.length > 0));
}

/**
 * With a review on screen (shortcuts/review.ts): its keys first, under the code review app's name and in its words,
 * and the Inbox's rows lose the keys the review takes (a row left with none is dropped by the map).
 */
export function withReviewKeys(columns: MapGroup[][], review: OpenReviewKeys | null): { columns: MapGroup[][]; hidden: ReadonlySet<string> } {
  if (!review) return { columns, hidden: new Set() };
  const group: MapGroup = { title: review.title, review: true, rows: review.rows.map((keys) => ({ keys: [...keys] })) };
  return { columns: columns.map((groups, i) => (i === 0 ? [group, ...groups] : groups)), hidden: review.claimed };
}

