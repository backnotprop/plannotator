/**
 * The window's side of a one-time tip that counts as shown only once it was seen (packages/shared/inbox/seen-tip.ts):
 * the message rail tip (thread/tickRailTip.ts), the Sidebar tip (sidebarTip.ts) and the Refresh tip (app/refreshTip.ts).
 * The page claims it with `step: "hold"` under this tab's key, and says `step: "seen"` once the card was on screen
 * `seenMs` in a visible, focused page, or the person closed it with its own buttons or Escape. A card that goes unseen
 * leaves the tip owed.
 */
import { useEffect, useRef } from 'react';
import type { InboxRevealClaimId } from './api';
import { claimRevealOnce } from './reveal';

export type SeenTipId = Extract<InboxRevealClaimId, 'rail_tip' | 'sidebar_tip' | 'refresh_tip'>;

/** This tab's key for a tip's claims, kept in sessionStorage so a reload of the tab keeps the hold it took as its own. */
export function seenTipTabKey(storageKey: string, prefix: string): string {
  const fresh = `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    const kept = sessionStorage.getItem(storageKey);
    if (kept && /^[A-Za-z0-9_-]{8,64}$/.test(kept)) return kept;
    sessionStorage.setItem(storageKey, fresh);
  } catch {
    // Storage refused: this load's own key (a reload then waits for the hold to lapse).
  }
  return fresh;
}

/** The person can see the page: shown and in front. */
export function pageLooked(): boolean {
  return document.visibilityState !== 'hidden' && (typeof document.hasFocus !== 'function' || document.hasFocus());
}

/** The card was seen: shown for good (a lost answer only leaves it owed). */
export function sayTipSeen(id: SeenTipId, key: string): void {
  void claimRevealOnce(id, key, 'seen').catch(() => {});
}

/**
 * While `up` (the card on screen, not seen yet): `onSeen` once it was on screen `seenMs` in a visible, focused page.
 * Hidden or behind another window, the wait starts again when the person is back, and the hold is renewed then
 * (`step: "keep"`, which never counts as another showing): refused (another window has it now that this one's lapsed,
 * or another tip showed meanwhile), `onLost`, and the card goes, unseen.
 */
export function useSeenTipTimer(input: { id: SeenTipId; key: () => string; up: boolean; seenMs: number; onSeen: () => void; onLost: () => void }): void {
  const latest = useRef(input);
  latest.current = input;
  const { up, seenMs } = input;
  useEffect(() => {
    if (!up) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let away = false;
    let live = true;
    const arm = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (!pageLooked()) {
        away = true;
        return;
      }
      if (away) {
        away = false;
        const now = latest.current;
        void claimRevealOnce(now.id, now.key(), 'keep').then(
          (answer) => {
            if (!answer.show && live) latest.current.onLost();
          },
          () => {},
        );
      }
      timer = setTimeout(() => latest.current.onSeen(), seenMs);
    };
    arm();
    document.addEventListener('visibilitychange', arm);
    window.addEventListener('focus', arm);
    window.addEventListener('blur', arm);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', arm);
      window.removeEventListener('focus', arm);
      window.removeEventListener('blur', arm);
    };
  }, [up, seenMs]);
}
