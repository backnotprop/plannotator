/**
 * The Refresh tip (the owner, 2026-12-19: "let users know they can click inbox to refresh like early on in their usage
 * period and they never showed again"): a one-time card at the Inbox control, the Sidebar tip's sibling (sidebarTip.ts)
 * with the same card and the same "seen once" kept by the Inbox (packages/shared/inbox/refresh-tip.ts, settings
 * `reveal.refresh_tip`, the claim `POST /api/inbox/reveal` `id: "refresh_tip"`). The rules the window keeps:
 *
 *  - On the plain Inbox list with at least `REFRESH_TIP_MIN_ROWS` threads, at the reveals' calm moment (as the Sidebar
 *    tip: a thread read and left, or the page idle; 60 s into the page; not the first-run screen; nothing typed or open,
 *    no toast). Its card points at the sidebar's Inbox row while the sidebar is docked open, else at the list's title,
 *    else (the title is for screen readers only beside the views) at the view that is on: pressing it refreshes too.
 *  - One tip at a time: it waits `yieldMs`, longer than the Sidebar tip's, so every other reveal and that tip go first,
 *    and stands down unclaimed when one of them took the moment; once up, the others hold back for the gap.
 *  - The person refreshing by Inbox (or Shift+R, or a pull) before it was seen, even on their first day: not needed
 *    (`step: "used"`, once a load), never shown.
 *  - Shown means seen (seenTip.ts): it leaves on Got it, Escape, or any press (counted as seen), or when its place goes.
 */
import { useEffect, useRef, useState } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { SettingsModel } from '../api';
import { REVEAL_TIMES, claimRevealOnce, noteOneTimeDialogShown, oneTimeDialogShownThisLoad, starRevealLeaveCounts, useRevealMoment } from '../reveal';
import { sayTipSeen, seenTipTabKey, useSeenTipTimer } from '../seenTip';

export const REFRESH_TIP_WORDS = {
  click: (name: string) => `Click ${name} to refresh the list.`,
  tap: (name: string) => `Tap ${name} to refresh the list.`,
  ok: 'Got it',
} as const;

/** The list is worth refreshing from this many threads. */
export const REFRESH_TIP_MIN_ROWS = 3;

/** ms. A test shrinks them (and puts them back). */
export const REFRESH_TIP_TIMES = {
  /** Longer than the Sidebar tip's 800 ms: that tip and every reveal sharing the moment claim first. */
  yieldMs: 1200,
  leaveMs: 130,
  seenMs: 2000,
};

export const REFRESH_TIP_KEY = 'plannotator-inbox-refresh-tip-key';

export function refreshTipDue(settings: Pick<SettingsModel, 'reveal'> | null | undefined): boolean {
  return !!settings && settings.reveal?.refresh_tip === true;
}

/** The control the card points at, by its name on screen: the docked sidebar's Inbox row, else the list's title, else the view that is on. */
export function refreshTipAnchor(sidebar: boolean, root: ParentNode = document): { side: 'right' | 'below'; el: HTMLElement; name: string } | null {
  const row = sidebar ? root.querySelector<HTMLElement>('aside.ib-side [data-inbox-nav]') : null;
  if (row) return { side: 'right', el: row, name: 'Inbox' };
  const title = root.querySelector<HTMLElement>('[data-list-refresh]');
  const view = title && title.getBoundingClientRect().width <= 1 ? root.querySelector<HTMLElement>('[data-view-bar] [aria-pressed="true"]') : null;
  if (view) return { side: 'below', el: view, name: view.textContent!.trim() };
  return title ? { side: 'below', el: title, name: 'Inbox' } : null;
}

let unclaimed = false;
let refreshedHere = false;
let onRefresh: (() => void) | null = null;
let tabKeyNow: (() => string) | null = null;

/** The person refreshed (a click on Inbox, Shift+R, a pull): the card up closes as seen; else a tip still owed is not needed. */
export function noteRefreshByPerson(): void {
  if (onRefresh) return onRefresh();
  if (!unclaimed || refreshedHere || !tabKeyNow) return;
  refreshedHere = true;
  void claimRevealOnce('refresh_tip', tabKeyNow(), 'used').catch(() => {});
}

export function resetRefreshTipForTests(): void {
  unclaimed = false;
  refreshedHere = false;
  onRefresh = null;
  tabKeyNow = null;
}

export interface RefreshTipInput {
  due: boolean;
  blocked: boolean;
  /** The plain Inbox list is on screen (no project, computer, agent or tag picked). */
  inboxList: boolean;
  sidebar: boolean;
  phone: boolean;
  listLoaded: boolean;
  firstRun: boolean;
  thread: string | null;
  rows: readonly InboxListRow[];
  clear: boolean;
  place: string;
  heldBack: () => boolean;
  toast: boolean;
  idle: boolean;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function useRefreshTip(input: RefreshTipInput) {
  const latest = useRef(input);
  latest.current = input;
  const key = useRef<string | null>(null);
  const tabKey = () => (key.current ??= seenTipTabKey(REFRESH_TIP_KEY, 'rt'));
  const [seen, setSeen] = useState(false);
  const wanted = (now: RefreshTipInput) => now.due && !now.blocked && !refreshedHere && now.inboxList && !now.firstRun && now.rows.length >= REFRESH_TIP_MIN_ROWS;
  const free = () => {
    const now = latest.current;
    return now.clear && now.inboxList && !now.toast && !now.heldBack() && refreshTipAnchor(now.sidebar) !== null;
  };
  const moment = useRevealMoment({
    wanted: wanted(input),
    thread: input.thread,
    rows: input.rows,
    clear: input.clear && input.inboxList,
    place: input.place,
    heldBack: input.heldBack,
    toast: input.toast,
    leaveCounts: (visit, now) => starRevealLeaveCounts(visit, now),
    idle: input.idle,
    idleCounts: (thread) => thread === null || !latest.current.phone,
    mayClaim: (pageAge) => wanted(latest.current) && latest.current.listLoaded && pageAge >= REVEAL_TIMES.pageAgeMs,
    holds: () => true,
    claim: async () => {
      await sleep(REFRESH_TIP_TIMES.yieldMs);
      for (let waited = 0; ; waited += REVEAL_TIMES.recheckMs) {
        if (oneTimeDialogShownThisLoad() || !wanted(latest.current)) return false;
        if (free()) break;
        if (waited >= REVEAL_TIMES.momentMs) return false;
        await sleep(REVEAL_TIMES.recheckMs);
      }
      noteOneTimeDialogShown();
      return (await claimRevealOnce('refresh_tip', tabKey(), 'hold')).show;
    },
  });
  unclaimed = moment.stage === 'none';
  tabKeyNow = tabKey;
  useEffect(
    () => () => {
      latest.current = { ...latest.current, due: false };
      unclaimed = false;
    },
    [],
  );
  const markSeen = () => {
    if (seen || moment.stage !== 'open') return;
    setSeen(true);
    sayTipSeen('refresh_tip', tabKey());
  };
  useSeenTipTimer({ id: 'refresh_tip', key: tabKey, up: moment.stage === 'open' && !seen, seenMs: REFRESH_TIP_TIMES.seenMs, onSeen: markSeen, onLost: moment.close });
  const close = (closedByPerson = false) => {
    if (closedByPerson) markSeen();
    moment.close();
  };
  return { stage: moment.stage, close };
}

/** While the card is up, a refresh by the person closes it, as seen. */
export function useRefreshClosesTip(up: boolean, leave: () => void): void {
  const latest = useRef(leave);
  latest.current = leave;
  useEffect(() => {
    if (!up) return;
    onRefresh = () => latest.current();
    return () => {
      onRefresh = null;
    };
  }, [up]);
}
