/** Reviews' PR pane: an address the list never had, and where focus goes once the pane closes. */
import { useEffect, useRef, type RefObject } from 'react';
import type { InboxPullsAnswer } from '@plannotator/core/inbox-types';
import { readRoute } from '../app/route';
import { writeRoute } from '../app/writeRoute';

/**
 * An address naming a PR the list does not have (a reload, Back, an old link) is cleared in place once the read has
 * settled (Others answered or failed), so a later read that brings that PR never opens its pane by itself. A pane that
 * was drawn keeps its address when the list stops naming it (keptStack.ts): only the person closes it.
 */
export function useClearUnfoundStack(stackId: string | null, drawn: string | null, model: Pick<InboxPullsAnswer, 'hosts'> | null): void {
  const had = useRef<string | null>(null);
  if (stackId && drawn) had.current = stackId;
  const settled = !!model && !model.hosts.some((h) => h.others_pending);
  useEffect(() => {
    if (!stackId || drawn || !settled || had.current === stackId) return;
    const route = readRoute();
    if (route.page === 'reviews' && route.stack === stackId && !route.layer) writeRoute({ ...route, stack: null, backLayer: null }, { replace: true });
  }, [stackId, drawn, settled]);
}

/**
 * The PR pane closed (its ×, Escape, Back) and took focus with it: focus goes back to the row that opened it (held in
 * place, heldReviews.ts), else that PR's row. The page sets the returned ref when a row opens the pane.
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
      const body = head.current?.closest('.ib-listcol')?.querySelector('.ib-lbody');
      if (!lost || !body) return;
      const row = (rowId ? body.querySelector<HTMLElement>(`[data-reviews-row="${CSS.escape(rowId)}"]`) : null) ?? body.querySelector<HTMLElement>(`[data-pulls-row="${CSS.escape(closed)}"]`);
      row?.focus({ preventScroll: true });
    });
  }, [open, head]);
  return opener;
}
