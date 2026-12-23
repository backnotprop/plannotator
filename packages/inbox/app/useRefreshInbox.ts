/**
 * Click Inbox to refresh (the owner, 2026-10-20: "Just click inbox, it refreshes"): Inbox, the project the list shows,
 * the list's title, its ↻, Shift+R and a phone's pull. `press` runs on every press: the list on screen takes what the
 * window already holds, at once. `read` runs behind it, one at a time (refreshGate.ts), and brings in what differs
 * (`useRefreshLanding`). The icon turns once whether or not anything changed; it does not say the read has ended.
 */
import { useEffect, useRef, useState } from 'react';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import { noteRefreshByPerson } from '../components/RefreshTipCard';
import { hasRows, showBroughtIn, shownAfter } from '../held';
import { holdView, restoreView, type ViewHold } from '../holdView';
import { actedSince, inputMark } from '../lastInput';
import { sameSections } from '../listSame';
import { nudgeInboxEvents } from '../sharedEvents';
import { REFRESH_SPIN_MS } from './constants';
import { refreshGate } from './refreshGate';

type Refresh = { press: (scope: string | null, closeThread: boolean) => void; read: (scope: string | null) => Promise<void> };

export function useRefreshInbox(refresh: Refresh) {
  const now = useRef(refresh);
  now.current = refresh;
  const [refreshSpin, setRefreshSpin] = useState<{ key: number; scope: string | null } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
  };
  useEffect(() => stop, []);
  const [refreshInbox] = useState(() =>
    refreshGate(
      (scope: string | null, closeThread: boolean) => {
        nudgeInboxEvents();
        noteRefreshByPerson();
        now.current.press(scope, closeThread);
      },
      (scope) => {
        setRefreshSpin((last) => ({ key: (last?.key ?? 0) + 1, scope }));
        stop();
        timer.current = setTimeout(() => setRefreshSpin(null), REFRESH_SPIN_MS);
        return now.current.read(scope);
      },
    ),
  );
  return { refreshInbox, refreshSpin };
}

/** Whether the read of a refresh pressed at the input mark `press` brings the list in whole, over `drawn`. */
export function refreshBrings(drawn: InboxListSection[] | null, groups: InboxListSection[], keep: string | null, press: number): boolean {
  if (!drawn || !hasRows(drawn)) return true;
  // The person is using the list again: only an agent's news moves rows. A Mark read made meanwhile stays in place.
  if (actedSince(press) && showBroughtIn(drawn, groups).size === 0) return false;
  return !sameSections(drawn, shownAfter(drawn, groups, { adopt: true, keep, open: null, gone: new Set() }));
}

/** A finger leaves its `:hover` behind, so only a mouse holds the view. */
const mouseOnRow = (body: HTMLElement): boolean => window.matchMedia('(hover: hover)').matches && body.querySelector('[data-thread-id]:hover') !== null;

/** The read of a refresh, landing on the list its press already drew. */
export function useRefreshLanding(shown: { readonly current: InboxListSection[] | null }, route: { readonly current: { thread: string | null } }, listBody: () => HTMLElement | null) {
  const [landing] = useState(() => {
    let press: number | null = null;
    let hold: ViewHold | null = null;
    return {
      /** `drew`: the window held a list and the press drew it. Without one, the read is taken whole. */
      pressed: (drew: boolean) => void (press = drew ? inputMark() : null),
      drew: () => press !== null,
      brings(groups: InboxListSection[]): boolean {
        if (press === null) return true;
        if (!refreshBrings(shown.current, groups, route.current.thread, press)) return false;
        const body = listBody();
        hold = body && mouseOnRow(body) ? holdView(body) : null;
        return true;
      },
      /** In the commit that draws what it brought, before the slide is played: the rows on screen stay where they were. */
      settle(body: HTMLElement | null) {
        if (body && hold) restoreView(body, hold);
        hold = null;
      },
    };
  });
  return landing;
}
