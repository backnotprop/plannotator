/**
 * New Inbox's ways in, with one Inbox (the owner's picks, 2026-11-30, "Yes, all three"): the header's + (on hover and
 * keyboard focus), a one-time tip at the header ("Want a separate Inbox? Add one here."), and New Inbox in the "?"
 * menu. Each opens the Inboxes card at New Inbox, its name field focused. No React components here.
 *
 * Opening: `requestNewInbox()` opens the card that is on screen: the phone's sheet, else the closed sidebar's list
 * title chevron, else the sidebar header's card (each registers with `useNewInboxOpener`).
 *
 * The tip: the Group and message rail tips' sibling. The "seen once" is the Inbox's (packages/shared/inbox/inboxes-tip.ts,
 * settings `reveal.inboxes_tip`, the claim `POST /api/inbox/reveal` `id: "inboxes_tip"`), never shown once a second
 * Inbox was ever made. The rules the window keeps:
 *  - Only with the Inboxes known (`wire`, the feature's gate: an older Inbox sends none) and one Inbox, the sidebar's
 *    header on screen on a computer, once it has been there `settleMs`. Never in the tour, on the first-run screen or
 *    while another one-time dialog or tip is claimed or up (App's offer, as the rail tip's), never within the gap of one
 *    shown on this load, and never while a dialog, menu or popover is open: it waits.
 *  - It goes by its own close, Escape (nothing else open), the +, the card opening from anywhere, or the header going.
 *    Every way out is final. No timer. The card opened before the tip ever showed retires it (`used`).
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { PAGE_OVERLAYS } from '../idleClock';
import { claimRevealOnce, noteOneTimeDialogShown, oneTimeDialogShownThisLoad } from '../reveal';

export const NEW_INBOX_TIP_WORDS = 'Want a separate Inbox? Add one here.';

/** ms. A test shrinks them (and puts them back). */
export const NEW_INBOX_TIP_TIMES = {
  /** The header on screen this long first, so the tip never pops up as the page loads. */
  settleMs: 1500,
  /** Something open over the page: it looks again this often. */
  recheckMs: 500,
  /** The way out (a 120 ms fade), then it is gone from the DOM. */
  leaveMs: 130,
};

type Where = 'phone' | 'desk' | 'side';
const ORDER: readonly Where[] = ['phone', 'desk', 'side'];
type Opener = { open: () => void; at: () => HTMLElement | null };
const openers: Record<Where, Opener[]> = { phone: [], desk: [], side: [] };

/**
 * On screen: in the page and not in an inert part (the closed sidebar is inert once its close settles; so is the hidden
 * hover peek, its copy).
 */
export function onScreen(el: HTMLElement | null): el is HTMLElement {
  return !!el && el.isConnected && !el.closest('[inert]');
}

/** Open the Inboxes card (or the phone's sheet) at New Inbox. False when none is on screen. */
export function requestNewInbox(): boolean {
  for (const where of ORDER) {
    const opener = [...openers[where]].reverse().find((entry) => onScreen(entry.at()));
    if (opener) {
      opener.open();
      return true;
    }
  }
  return false;
}

/** A card that can open at New Inbox (`where` null: not now); `at`: its trigger, for whether it is on screen. */
export function useNewInboxOpener(where: Where | null, open: () => void, at: () => HTMLElement | null): void {
  const latest = useRef({ open, at });
  latest.current = { open, at };
  useEffect(() => {
    if (!where) return;
    const entry: Opener = { open: () => latest.current.open(), at: () => latest.current.at() };
    openers[where].push(entry);
    return () => {
      const index = openers[where].indexOf(entry);
      if (index >= 0) openers[where].splice(index, 1);
    };
  }, [where]);
}

export type NewInboxTipStage = 'none' | 'open' | 'leaving';

let offered = false;
let stage: NewInboxTipStage = 'none';
let spentThisLoad = false;
let usedSent = false;
const listeners = new Set<() => void>();
const pageKey = `nt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const emit = () => {
  for (const listener of listeners) listener();
};
const setStage = (next: NewInboxTipStage) => {
  if (stage === next) return;
  stage = next;
  emit();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** A test starts each case as a fresh load. */
export function resetNewInboxTipForTests(): void {
  offered = false;
  stage = 'none';
  spentThisLoad = false;
  usedSent = false;
  shownBy = null;
  emit();
}

/** App's side: the Inbox has the tip for this page and nothing of this load rules it out. */
export function useNewInboxTipHost(due: boolean): void {
  useEffect(() => {
    if (offered === due) return;
    offered = due;
    emit();
  }, [due]);
}

/** The tip goes (its close, Escape, the +, the header going). Final: the claim stamped it. */
export function closeNewInboxTip(): void {
  if (stage === 'open') setStage('leaving');
}

/**
 * The Inboxes card opened (from anywhere): the tip goes; one never shown yet on a page that has it is retired for good
 * (the person found the card). Best effort: a lost answer only means it may still show once.
 */
export function inboxesCardOpened(): void {
  if (stage !== 'none') return closeNewInboxTip();
  if (!offered || spentThisLoad || usedSent) return;
  usedSent = true;
  spentThisLoad = true;
  void post<{ show: boolean }>(inboxUrl('/reveal'), { id: 'inboxes_tip', used: true }).catch(() => {});
}

export function useNewInboxTipStage(): NewInboxTipStage {
  return useSyncExternalStore(subscribe, () => stage, () => 'none');
}

/** The header that drew the tip (the sidebar's, never its hover peek's copy). */
let shownBy: object | null = null;

/**
 * The one-Inbox header's side. `enabled`: a computer (not the phone layout). The header must be on screen (the sidebar
 * open, not its hover peek) when the tip is claimed and while it shows.
 */
export function useNewInboxTip(header: { readonly current: HTMLElement | null }, enabled: boolean): NewInboxTipStage {
  const all = useNewInboxTipStage();
  const isOffered = useSyncExternalStore(subscribe, () => offered, () => false);
  const me = useRef({});
  const now = shownBy === me.current ? all : 'none';
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const here = () => enabledRef.current && onScreen(header.current) && !header.current.closest('[data-sidebar-peek]');

  useEffect(() => {
    if (!enabled || !isOffered || spentThisLoad) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let live = true;
    const look = () => {
      timer = null;
      if (!live || spentThisLoad || !offered || oneTimeDialogShownThisLoad()) return;
      if (!here() || document.visibilityState === 'hidden' || document.querySelector(PAGE_OVERLAYS)) {
        timer = setTimeout(look, NEW_INBOX_TIP_TIMES.recheckMs);
        return;
      }
      spentThisLoad = true;
      void claimRevealOnce('inboxes_tip', pageKey).then(
        (answer) => {
          if (!answer.show) return;
          // A yes with the header gone meanwhile (the sidebar closed): not shown, so not spent on this load. It asks
          // again with this page's key, which the Inbox answers yes again without a new stamp.
          if (!live || !here()) {
            spentThisLoad = false;
            if (live) timer = setTimeout(look, NEW_INBOX_TIP_TIMES.recheckMs);
            return;
          }
          noteOneTimeDialogShown();
          shownBy = me.current;
          setStage('open');
        },
        () => {},
      );
    };
    timer = setTimeout(look, NEW_INBOX_TIP_TIMES.settleMs);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [enabled, isOffered]);

  // The header went (the sidebar closed, the phone layout, a second Inbox): so does the tip, for good.
  useEffect(() => {
    if (now !== 'open') return;
    const timer = setInterval(() => {
      if (!here()) setStage('none');
    }, NEW_INBOX_TIP_TIMES.recheckMs);
    return () => clearInterval(timer);
  }, [now]);
  useEffect(
    () => () => {
      if (shownBy === me.current && stage !== 'none') setStage('none');
    },
    [],
  );

  useEffect(() => {
    if (now !== 'leaving') return;
    const timer = setTimeout(() => setStage('none'), NEW_INBOX_TIP_TIMES.leaveMs);
    return () => clearTimeout(timer);
  }, [now]);

  // Escape, with nothing else open over the page, closes only the tip.
  useEffect(() => {
    if (now !== 'open') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector(PAGE_OVERLAYS)) return;
      closeNewInboxTip();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [now]);
  return now;
}
