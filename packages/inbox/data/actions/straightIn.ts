/**
 * "Put new messages straight into the list" (the owner, 2026-12-09: "Maybe we make it a setting"; config.json
 * `inboxStraightIn`, off by default; Settings → General → When an agent sends you something). Off, the list holds new
 * agent activity behind "N new · Show" exactly as before (held.ts). On, a list read that brings news is adopted as it
 * lands, as Show brings it in (the rows slide to their places and what came in lights up), so there is no line.
 * Notifications, sounds, unread marks and counts are the same either way.
 *
 * Kept in config.json like the Mark read warning, its neighbour in Settings: one choice for the person, so every window
 * and the phone follow it (`event: capabilities` names it when it changes, capabilities.ts). Turned on by the switch
 * (components/StraightInRow.tsx) or by the line's one-time tip (app/heldTip.tsx), both through `saveStraightIn`.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import { post, type SettingsModel } from '../../api';
import { inboxUrl } from '../../inboxUrl';
import { holdView, restoreView, type ViewHold } from '../../holdView';
import { showLandsIn } from '../../held';
import type { useListGroups } from '../../listGroups';

type WithStraightIn = { straight_in?: { on?: unknown } };

/** The switch as the settings read sends it, or null from an Inbox that predates it (no row then). */
export function straightInSetting(settings: SettingsModel | null): { on: boolean } | null {
  const on = (settings as WithStraightIn | null)?.straight_in?.on;
  return typeof on === 'boolean' ? { on } : null;
}

/** News goes straight into the list: only once the person turned it on. */
export const straightInOn = (settings: SettingsModel | null): boolean => straightInSetting(settings)?.on === true;

/** How App's list read takes what it brought (App.tsx `refreshList`): `adopt` puts it on screen, `slide` and `light` as Show. */
export interface ListReadTake<R extends { light?: boolean }> {
  adopt: boolean;
  slide: boolean;
  refresh: R | undefined;
}

/**
 * A list read that brought something new: off (or an Inbox without the setting), it is taken as asked, so news the
 * person did not ask for waits behind "N new · Show". On, it is adopted as Show brings it in: the rows slide to their
 * places and what came in lights up. A read the person asked for (an action, Show, a refresh) is never changed.
 */
export function straightInRead<R extends { light?: boolean; keepOpen?: boolean }>(take: ListReadTake<R>, settings: SettingsModel | null): ListReadTake<R> {
  if (take.adopt || !straightInOn(settings)) return take;
  // The list's part of Show first (`useStraightInShow`), before the rows are drawn; the open thread's row stays put.
  shower?.();
  return { adopt: true, slide: true, refresh: { ...take.refresh, light: true, keepOpen: true } as R };
}

/** What InboxList does as Show is pressed, for a straight-in arrival (set by `useStraightInShow`). */
let shower: (() => void) | null = null;

export function setStraightInShower(next: (() => void) | null): void {
  shower = next;
}

/** The list's groups, as InboxList holds them (listGroups.ts `useListGroups`). */
type ListGroupsOpen = Pick<ReturnType<typeof useListGroups>, 'state' | 'open'>;

/**
 * InboxList's part of a straight-in arrival, as its Show (InboxList `showNew`): the reader never moves (holdView.ts:
 * browser scroll anchoring cannot be relied on), and a closed group the rows land in opens, so they come in in sight.
 * `groups`: null where the list has none to open (List, Agents). `arrive`: what else Show does there (Agents' opens).
 * The view is noted as the read is taken; the commit that draws the rows puts it back before App's slide is measured,
 * then opens the groups they landed in (held.ts `showLandsIn`), and that commit is held too.
 */
export function useStraightInShow(body: RefObject<HTMLElement | null>, sections: readonly InboxListSection[], groups: ListGroupsOpen | null, arrive: () => void): void {
  const now = useRef({ sections, arrive });
  now.current = { sections, arrive };
  const pending = useRef<{ hold: ViewHold | null; from: readonly InboxListSection[] | null } | null>(null);
  useEffect(() => {
    const mine = () => {
      pending.current = { hold: body.current ? holdView(body.current) : null, from: now.current.sections };
      now.current.arrive();
    };
    setStraightInShower(mine);
    return () => {
      if (shower === mine) shower = null;
    };
  }, [body]);
  useLayoutEffect(() => {
    const was = pending.current;
    if (!was) return;
    pending.current = null;
    if (was.hold && body.current) restoreView(body.current, was.hold);
    const closed = was.from && groups ? showLandsIn(was.from, sections).filter((id) => !groups.state(id).open) : [];
    if (closed.length === 0) return;
    pending.current = { hold: was.hold, from: null };
    groups!.open(closed);
  });
}

/** App's settings take a saved answer through this (set where App runs `useSettingsSaves`). */
let adopt: ((on: boolean) => void) | null = null;

export function setStraightInAdopter(next: ((on: boolean) => void) | null): void {
  adopt = next;
}

/** Saves the choice; the answer goes into the window's settings at once (every other window hears the frame). */
export function saveStraightIn(on: boolean): Promise<boolean> {
  return post<{ straight_in: { on: boolean } }>(inboxUrl('/settings'), { straight_in: { on } }).then((saved) => {
    adopt?.(saved.straight_in.on);
    return saved.straight_in.on;
  });
}
