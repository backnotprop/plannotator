/** Reviews' PR pane: an address the list never had, and where focus goes once the pane closes. */
import { useEffect, useRef, type RefObject } from 'react';
import type { InboxPullsAnswer } from '@plannotator/core/inbox-types';
import { readRoute } from '../app/route';
import { writeRoute } from '../app/writeRoute';

/**
 * An address naming a PR the list does not have (a reload, Back, Forward, an old link) is cleared in place once a read
 * newer than the one on screen when the address came has settled (Others answered or failed), so a later read that
 * brings that PR never opens its pane by itself, and an answer read before the PR existed never clears it. A pane that
 * was drawn keeps its address when the list stops naming it (keptStack.ts): only the person closes it. Closed, the
 * address is forgotten: coming back to it (Forward) is a new address.
 */
export function useClearUnfoundStack(stackId: string | null, drawn: string | null, model: Pick<InboxPullsAnswer, 'hosts' | 'fetched_at'> | null): void {
  const had = useRef<string | null>(null);
  if (!stackId) had.current = null;
  if (stackId && drawn) had.current = stackId;
  // The read on screen when the address came (undefined: none yet, so any answer is newer).
  const came = useRef<{ stack: string | null; read: string | null | undefined }>({ stack: null, read: undefined });
  if (came.current.stack !== stackId) came.current = { stack: stackId, read: model ? model.fetched_at : undefined };
  const newer = !!model && (came.current.read === undefined || model.fetched_at !== came.current.read);
  const settled = newer && !model.hosts.some((h) => h.others_pending);
  useEffect(() => {
    if (!stackId || drawn || !settled || had.current === stackId) return;
    const route = readRoute();
    if (route.page === 'reviews' && route.stack === stackId && !route.layer) writeRoute({ ...route, stack: null, backLayer: null }, { replace: true });
  }, [stackId, drawn, settled]);
}

/**
 * The PR pane closed (its ×, Escape, Back) and took focus with it: focus goes back to the row that opened it (held in
 * place, heldReviews.ts), else that PR's row, else the list's heading. The page sets the returned ref when a row
 * opens the pane.
 */
export function useFocusBackToRow(open: string | null, head: RefObject<HTMLElement | null>): { current: string | null } {
  const opener = useRef<string | null>(null);
  const was = useRef<string | null>(open);
  useEffect(() => {
    const closed = was.current;
    was.current = open;
    if (!closed || open) return;
    const rowId = opener.current;
    opener.current = null;
    requestAnimationFrame(() => {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (!lost) return;
      const body = head.current?.closest('.ib-listcol')?.querySelector('.ib-lbody');
      const row = (rowId ? body?.querySelector<HTMLElement>(`[data-reviews-row="${CSS.escape(rowId)}"]`) : null) ?? body?.querySelector<HTMLElement>(`[data-pulls-row="${CSS.escape(closed)}"]`);
      (row ?? head.current?.querySelector<HTMLElement>('[data-pulls-heading]'))?.focus({ preventScroll: true });
    });
  }, [open, head]);
  return opener;
}
