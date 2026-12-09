import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InboxPullsAnswer } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { PULLS_FOCUS_MS, PULLS_FOCUS_REFRESH_MS, PULLS_TICK_MS, pullsPendingMs } from '../pulls/usePulls';
import { onHiddenWritten, pullsShown, settleHidden, useHiddenChanges } from '../pulls/hiddenPulls';
import type { Route } from '../app/route';
import { boardInDocket, boardInProject, boardProjectName, sheetModel } from './sheetModel';
import { takeDocket, useDocket } from '../pulls/docket';
import { useHeldWhileMerging } from '../pulls/mergedHere';
import { onPullsRan } from './bulkActions';

export interface SheetPullsState {
  model: InboxPullsAnswer | null;
  error: string | null;
  loading: boolean;
  /** Ask the forges again now (after a merge, or the person's refresh). */
  refresh: () => void;
  /** Read again from the server's cache (no forge call): after a thread was asked for a guide or a Picture page. */
  reload: () => void;
}

/**
 * The Pull requests page's list (`GET /api/inbox/pulls?everywhere=1&machines=1`, with each linked machine's): read only while the page (or a PR opened from
 * it) is on screen, on the same clock as the Reviews page (on open, on focus after `PULLS_FOCUS_MS`, every
 * `PULLS_TICK_MS` while visible). The server answers from its cache in between: no extra polling of the forges.
 */
export function useSheetPulls(enabled: boolean): SheetPullsState {
  const [model, setModel] = useState<InboxPullsAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const lastAt = useRef(0);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingStep = useRef(0);
  const lastForcedAt = useRef(0);

  const read = useCallback(
    (refresh: boolean) => {
      if (!enabled) return;
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      pendingTimer.current = null;
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      lastAt.current = Date.now();
      setLoading(true);
      inboxApi
        .pulls(refresh, controller.signal, false, true)
        .then((answer) => {
          if (controller.signal.aborted) return;
          setModel(answer);
          settleHidden(answer.hidden, Date.now(), answer.hidden_repos);
          // The board on its own page (a phone's) follows the docket without Reviews' list read.
          takeDocket(answer.docket);
          setError(null);
          // Others (the projects' other PRs) and a linked machine's board still being read: on the server's next answer.
          const pending = answer.hosts.some((h) => h.others_pending) || Object.values(answer.machines ?? {}).some((m) => m.pending);
          // Later and later while it stays on its way, as the Reviews list asks (usePulls.ts `pullsPendingMs`).
          if (pending) pendingTimer.current = setTimeout(() => readRef.current(false), pullsPendingMs(pendingStep.current++));
          else pendingStep.current = 0;
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          setError(cause instanceof Error ? cause.message : 'The pull requests could not be read.');
        })
        .finally(() => {
          if (inFlight.current === controller) {
            inFlight.current = null;
            setLoading(false);
          }
        });
    },
    [enabled],
  );
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    if (!enabled) {
      inFlight.current?.abort();
      inFlight.current = null;
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
      pendingTimer.current = null;
      setLoading(false);
      return;
    }
    pendingStep.current = 0;
    read(false);
    lastForcedAt.current = Date.now();
    const onFocus = () => {
      // As the Reviews list (usePulls.ts): the forges at most once a minute, never cutting short a read on its way.
      if (Date.now() - lastAt.current < PULLS_FOCUS_MS) return;
      const forced = Date.now() - lastForcedAt.current >= PULLS_FOCUS_REFRESH_MS && !pendingTimer.current;
      if (forced) lastForcedAt.current = Date.now();
      read(forced);
    };
    const tick = setInterval(() => {
      if (document.visibilityState === 'visible') read(false);
    }, PULLS_TICK_MS);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(tick);
    };
  }, [enabled, read]);

  useEffect(
    () => () => {
      inFlight.current?.abort();
      if (pendingTimer.current) clearTimeout(pendingTimer.current);
    },
    [],
  );

  // A PR hidden or shown again (hiddenPulls.ts): read again from the server's cache.
  useEffect(() => onHiddenWritten(() => readRef.current(false)), []);
  // A bulk run from Reviews' picks merged, approved or closed PRs: the forges are asked again, as after the board's own.
  useEffect(() => onPullsRan(() => readRef.current(true)), []);

  const refresh = useCallback(() => read(true), [read]);
  const reload = useCallback(() => read(false), [read]);
  // What was hidden here leaves at once, before the server's next answer says so.
  const changes = useHiddenChanges();
  return { model: useMemo(() => pullsShown(model, changes), [model, changes]), error, loading, refresh, reload };
}

/**
 * The board as the window shows it: it follows Reviews' project filter and its Docket view, in Reviews' pane, on its
 * own page (a phone's) and beside a thread opened from Reviews (`project`, `docket`), and its head (the sidebar's
 * summary) counts what it shows.
 */
export function useBoardInProject(live: InboxPullsAnswer | null, route: Pick<Route, 'page' | 'project' | 'reviews' | 'view'>, names: ReadonlyMap<string, string>, projects: readonly { id: string; name: string }[]) {
  const own = route.page === 'reviews' || route.page === 'prs';
  const project = own ? (route.project ?? null) : (route.reviews?.project ?? null);
  const docketOn = (own ? route.view : route.reviews?.view) === 'docket';
  // While rows a Merge from Reviews' picks just took are held merged, the board beside them holds too (mergedHere.ts).
  const { model, docket } = useHeldWhileMerging({ model: live, docket: useDocket() });
  const board = useMemo(() => (model ? boardInDocket(boardInProject(model, project), docketOn ? docket : null) : null), [model, project, docketOn, docket]);
  const head = useMemo(() => (board ? sheetModel(board, Date.now(), {}).head : null), [board]);
  return { project, docket: docketOn, board, head, name: boardProjectName(project, names, projects) };
}

