/**
 * Picking Reviews' rows (the owner's ask, 2026-12-02: "Bulk actions, merge all, close all, approve all, from a
 * multiselect"; the thread list's picking, rowPicks.ts, unchanged in feel). "Select" in a row's menu, or ⌘ / Ctrl and
 * a click, or Shift and a click, starts it; while picking a click (or Enter) on a row picks it instead of opening it,
 * Shift and a click picks the rows between it and the last one pressed, and an open group's box picks the group.
 * The list's header is the picks' bar (ReviewsPickBar.tsx); Escape or Done ends it, as does another view or project.
 *
 * A pick is a row about open PRs (not one a Merge here just took: mergedHere.ts): a stack's row takes its open layers. While picking, a row's box takes its PR icon's
 * place (the 15px slot the docket's and the Reviewed marks take), so no title moves; a picked row is filled, never
 * outlined. A PR a run left out, or one the forge refused, stays picked and says why on its row, in Ship's stuck
 * look, until the next pick or Done.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import { inboxPullLabel, type InboxReviewRow } from '@plannotator/core/inbox-types';
import { boxState, useRowPicks } from '../rowPicks';
import { PickBox } from '../components/PickBar';
import { rowOpenPulls } from './docket';
import { useBulkRun } from '../prs/bulkActions';
import { rowMergedHere, useMergedHereMarks } from './mergedHere';

/** A row can be picked while it is about open PRs that did not just merge here (mergedHere.ts). */
const pickable = (row: InboxReviewRow, merged: ReturnType<typeof useMergedHereMarks>) => rowOpenPulls(row).length > 0 && !rowMergedHere(row, merged);

/** What a row and a group's heading read while picking. */
export interface ReviewPicksView {
  on: boolean;
  has: (rowId: string) => boolean;
  /** Why a picked row's PR stayed (a run left it out, or the forge refused it), or null. */
  failedOf: (row: InboxReviewRow) => string | null;
  /** A group's box: picks its rows, or lets them go when all are picked. */
  all: (rowIds: readonly string[]) => void;
  picked: ReadonlySet<string>;
}

export const ReviewPicksContext = createContext<ReviewPicksView | null>(null);

/** The picks a row reads: picking, and whether it is picked or stayed with a reason. Null while not picking. */
export function useRowPick(row: InboxReviewRow): { picked: boolean; failed: string | null } | null {
  const picks = useContext(ReviewPicksContext);
  const merged = useMergedHereMarks();
  if (!picks?.on || !pickable(row, merged)) return null;
  return { picked: picks.has(row.id), failed: picks.failedOf(row) };
}

/** An open group's box, over its heading's left; nothing while not picking or when none of its rows can be picked. */
export function ReviewGroupBox({ rows, label }: { rows: readonly InboxReviewRow[]; label: string }) {
  const picks = useContext(ReviewPicksContext);
  const merged = useMergedHereMarks();
  if (!picks?.on) return null;
  const ids = rows.filter((row) => pickable(row, merged)).map((row) => row.id);
  if (ids.length === 0) return null;
  return <PickBox state={boxState(ids, picks.picked)} label={`Select all in ${label}`} onPick={() => picks.all(ids)} />;
}

export interface ReviewPicks {
  view: ReviewPicksView;
  /** The picked rows, in the order drawn. */
  rows: readonly InboxReviewRow[];
  start: (rowId?: string) => void;
  leave: () => void;
  /** Every row drawn that can be picked, and the box over them. */
  drawnState: ReturnType<typeof boxState>;
  pickDrawn: () => void;
  /** After a run: rows whose PRs all went leave the picks; the rest stay, each failed PR with its words. */
  afterRun: (failed: ReadonlyMap<string, string>, went: ReadonlySet<string>) => void;
  /** A click on the list, before a row hears it: a pick, while picking or with ⌘ / Ctrl or Shift. */
  onClickCapture: (event: ReactMouseEvent) => void;
}

/**
 * The list's picks. `rows`: every row the list has (what can be picked: those about open PRs); `scope`: the view and
 * project (another one ends picking); `body`: the list's scroll box, whose rows are the order a Shift range runs over.
 */
export function useReviewPicks(rows: readonly InboxReviewRow[], scope: string, body: RefObject<HTMLElement | null>): ReviewPicks {
  const merged = useMergedHereMarks();
  const byId = useMemo(() => new Map(rows.filter((row) => pickable(row, merged)).map((row) => [row.id, row])), [rows, merged]);
  const picks = useRowPicks(useCallback((id: string) => byId.has(id), [byId]));
  const running = useBulkRun() !== null;
  const [failed, setFailed] = useState<ReadonlyMap<string, string>>(() => new Map());
  const forget = () => setFailed((was) => (was.size === 0 ? was : new Map()));
  const { leave: leavePicks } = picks;
  const leave = useCallback(() => {
    leavePicks();
    setFailed(new Map());
  }, [leavePicks]);
  const scopeWas = useRef(scope);
  useEffect(() => {
    if (scope === scopeWas.current) return;
    scopeWas.current = scope;
    leave();
  }, [scope, leave]);
  /** The rows drawn that can be picked, in order (a Shift range, Select all). */
  const order = () => [...(body.current?.querySelectorAll('[data-reviews-row]') ?? [])].map((el) => el.getAttribute('data-reviews-row')!).filter((id) => byId.has(id));
  const onClickCapture = (event: ReactMouseEvent) => {
    if (!(event.target instanceof Element) || event.target.closest('[data-reviews-stack-toggle], [data-pick-box]')) return;
    const el = event.target.closest<HTMLElement>('[data-reviews-row], [data-reviews-layer]');
    if (!el || !body.current?.contains(el)) return;
    // A layer of an unfolded stack picks its stack's row.
    const id = el.getAttribute('data-reviews-row') ?? el.closest('[data-reviews-stack]')?.getAttribute('data-reviews-stack') ?? null;
    if (!id || !byId.has(id)) return;
    if (!picks.on && !event.metaKey && !event.ctrlKey && !event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    // While a run goes the picks hold still: what it reports on is what was picked.
    if (running) return;
    forget();
    picks.press(id, event.shiftKey ? 'range' : 'toggle', order());
  };
  const picked = picks.picked;
  const pickedRows = useMemo(() => {
    const drawn = body.current ? order() : [...byId.keys()];
    const first = drawn.filter((id) => picked.has(id));
    const rest = [...picked].filter((id) => !first.includes(id));
    return [...first, ...rest].map((id) => byId.get(id)!).filter(Boolean);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked, byId]);
  const failedOf = useCallback(
    (row: InboxReviewRow) => {
      if (failed.size === 0) return null;
      const pulls = rowOpenPulls(row);
      const one = pulls.find((pull) => failed.has(pull.key));
      if (!one) return null;
      // A stack's row names the layer its words are about.
      return pulls.length > 1 ? `${inboxPullLabel(one)} ${failed.get(one.key)}` : failed.get(one.key)!;
    },
    [failed],
  );
  const view = useMemo<ReviewPicksView>(
    () => ({
      on: picks.on,
      picked,
      has: (id) => picked.has(id),
      failedOf,
      all: (ids) => {
        if (running) return;
        forget();
        picks.all(ids);
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [picks.on, picked, failedOf, picks.all, running],
  );
  const drawn = picks.on ? order() : [];
  return {
    view,
    rows: pickedRows,
    start: (rowId) => {
      forget();
      picks.start(rowId && byId.has(rowId) ? rowId : undefined);
    },
    leave,
    drawnState: boxState(drawn, picked),
    pickDrawn: () => {
      forget();
      picks.all(order());
    },
    afterRun: (failedNow, went) => {
      const stays = new Set<string>();
      for (const row of pickedRows) {
        const pulls = rowOpenPulls(row);
        if (pulls.some((pull) => failedNow.has(pull.key)) || !pulls.some((pull) => went.has(pull.key))) stays.add(row.id);
      }
      picks.drop([...picked].filter((id) => !stays.has(id)));
      setFailed(failedNow);
    },
    onClickCapture,
  };
}
