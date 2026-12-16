import { useCallback, useEffect, useRef, useState } from 'react';

/** How a page shows its comments: cards beside the text, one list, or not at all. */
export type CommentsView = 'beside' | 'list' | 'hidden';

const VIEWS: ReadonlySet<unknown> = new Set<CommentsView>(['beside', 'list', 'hidden']);

/** True for a stored value that is one of the three views. For a host's `store.read`. */
export function isCommentsView(value: unknown): value is CommentsView {
  return VIEWS.has(value);
}

/**
 * Where the remembered view is kept. The host owns the storage and its key:
 * `read` answers the remembered view (its own default when nothing is stored
 * or storage fails) and `write` keeps a new one. Neither may throw.
 */
export interface CommentsViewStore {
  read(): CommentsView;
  write(view: CommentsView): void;
}

/** How many threads are not resolved. `undefined` while the list is not known yet. */
export function openThreadCount(
  threads: readonly { readonly resolved: boolean }[] | undefined,
): number | undefined {
  return threads?.filter((thread) => !thread.resolved).length;
}

interface Visit {
  readonly key: string;
  readonly shown: boolean;
  readonly handled: string | null;
  readonly away?: boolean;
  readonly listed?: boolean;
}

export interface UseCommentsViewOptions {
  /** Injected storage for the remembered view. Read once, on mount. */
  store: CommentsViewStore;
  /** The host's own list pane is open (a docked panel, a sheet). */
  listOpen: boolean;
  setListOpen: (open: boolean) => void;
  /** Open the host's list pane on arrival at a page when List is the remembered view. */
  restoreList: boolean;
  /** This page draws List in the page itself (`CommentsBeside` with `arrangement="list"`), so List never opens the host's pane. Default false. */
  inPage?: boolean;
  /** A comment the address names. Handed over once per page as `arrival`. */
  arrivalId?: string | undefined;
  /** Identifies the page. What is true "for this visit" resets when it changes. */
  pageKey: string;
}

export interface CommentsViewState {
  /** The view to draw now. */
  view: CommentsView;
  /** The reader picks a view: remembered through the store. */
  choose: (next: CommentsView) => void;
  /** Show comments for this visit without changing what is remembered. */
  showForNow: () => void;
  /** Put comments away for this visit without remembering Hidden. */
  hideForNow: () => void;
  closeList: () => void;
  toggleList: () => void;
  /** Turn to List for this visit without changing what is remembered. */
  listForNow: () => void;
  /** The linked comment, until it is handled. */
  arrival: string | undefined;
  /** The linked comment was opened: it is not handed over again on this page. */
  consumeArrival: (id: string) => void;
}

/**
 * The comments view of one page: the remembered choice, what holds only for
 * this visit (shown or hidden for now, List for now), and a linked comment
 * that is handed over exactly once.
 */
export function useCommentsView({
  store,
  listOpen,
  setListOpen,
  restoreList,
  inPage = false,
  arrivalId,
  pageKey,
}: UseCommentsViewOptions): CommentsViewState {
  const kept = useRef(store);
  kept.current = store;
  const [remembered, setRemembered] = useState<CommentsView>(() => store.read());
  const [visit, setVisit] = useState<Visit>({ key: pageKey, shown: false, handled: null });
  const current: Visit = visit.key === pageKey ? visit : { key: pageKey, shown: false, handled: null };
  const amend = useCallback(
    (change: Partial<Visit>) =>
      setVisit((previous) => ({
        ...(previous.key === pageKey ? previous : { key: pageKey, shown: false, handled: null }),
        ...change,
      })),
    [pageKey],
  );
  const arrival = arrivalId !== undefined && current.handled !== arrivalId ? arrivalId : undefined;
  useEffect(() => {
    if (listOpen && !inPage && arrival !== undefined) amend({ handled: arrival, shown: true });
  }, [listOpen, inPage, arrival, amend]);
  const view: CommentsView =
    listOpen && !inPage
      ? 'list'
      : current.away === true || (remembered === 'hidden' && !current.shown && arrival === undefined)
        ? 'hidden'
        : inPage && (remembered === 'list' || current.listed === true)
          ? 'list'
          : 'beside';
  const choose = useCallback(
    (next: CommentsView) => {
      kept.current.write(next);
      setRemembered(next);
      amend({ shown: false, away: false, listed: false });
      setListOpen(next === 'list' && !inPage);
    },
    [setListOpen, amend, inPage],
  );
  const listForNow = useCallback(() => {
    if (inPage) amend({ listed: true, away: false });
    else setListOpen(true);
  }, [inPage, amend, setListOpen]);
  const showForNow = useCallback(() => amend({ shown: true, away: false }), [amend]);
  const hideForNow = useCallback(() => amend({ away: true }), [amend]);
  const consumeArrival = useCallback((id: string) => amend({ handled: id, shown: true, away: false }), [amend]);
  const closeList = useCallback(() => {
    if (remembered === 'list') choose('beside');
    else setListOpen(false);
  }, [remembered, choose, setListOpen]);
  const toggleList = useCallback(() => {
    if (listOpen) closeList();
    else setListOpen(true);
  }, [listOpen, closeList, setListOpen]);
  const restoredFor = useRef<string | null>(null);
  useEffect(() => {
    if (restoredFor.current === pageKey || !restoreList || inPage) return;
    restoredFor.current = pageKey;
    if (remembered === 'list' && !listOpen) setListOpen(true);
  }, [restoreList, inPage, remembered, listOpen, setListOpen, pageKey]);
  return { view, choose, showForNow, hideForNow, closeList, toggleList, listForNow, arrival, consumeArrival };
}
