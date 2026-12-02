/**
 * Whether the thread's message rail (parts/ThreadTickRail.tsx) shows: the person's one choice, kept by the Inbox
 * (config.json `inboxThreadTicks`, through data/actions/threadTicks.ts) so every window and every load agree. The
 * owner, 2026-11-30: "right clicking on the thread or right clicking on the content rail should allow me to like hide
 * it". Hidden from the rail's right-click menu (parts/TickRailMenu.tsx), the thread's ⋯ menu (TickRailMenuItem) or
 * the rail's one-time tip (thread/tickRailTip.ts); shown again from the thread's ⋯ menu, or Undo on the toast.
 *
 * A small store outside React, so neither Thread nor App takes a prop for it: App hands it the settings it holds
 * (`useTickRailHost`, which another window's save reaches through `event: capabilities`), the rail and the ⋯ menu
 * read it. A change shows at once, then is saved; a refused save puts it back and says so. This browser keeps a copy
 * (`TICK_RAIL_HIDDEN_KEY`) only to draw the last choice before the settings read: it is never the truth.
 */
import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';
import type { SettingsModel } from '../api';
import type { InboxToastModel } from '../components/Toast';
import { saveThreadTicks } from '../data/actions/threadTicks';
import { oneTimeDialogShownThisLoad } from '../reveal';

export const TICK_RAIL_WORDS = {
  hide: 'Hide message rail',
  show: 'Show message rail',
  hidden: 'Message rail hidden',
  where: 'Show it again from the thread’s ⋯ menu.',
  hideFailed: 'Couldn’t hide the message rail',
  showFailed: 'Couldn’t show the message rail',
} as const;

export const TICK_RAIL_HIDDEN_KEY = 'plannotator-inbox-thread-ticks-hidden';

type Toast = (toast: Omit<InboxToastModel, 'id'>) => void;

interface State {
  /** What the Inbox kept (or this browser's copy before the settings read). */
  saved: boolean;
  /** The person's choice while its save is on its way. */
  asked: boolean | null;
  /** The one-time tip is offered on this page (App: the Inbox has it and nothing else one-time holds it back). */
  tip: boolean;
}

function readHiddenHere(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(TICK_RAIL_HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

function keepHere(shown: boolean): void {
  try {
    if (shown) localStorage.removeItem(TICK_RAIL_HIDDEN_KEY);
    else localStorage.setItem(TICK_RAIL_HIDDEN_KEY, '1');
  } catch {
    // Storage refused (private mode): the settings read still draws the right choice.
  }
}

let state: State = { saved: !readHiddenHere(), asked: null, tip: false };
let fromSettings: boolean | null = null;
/**
 * The rail was hidden on this load (here, or in another window): the tip is never offered again on it, as the Inbox
 * then never reports it due (ticks-tip.ts `hiddenAt`). Someone who hid the rail knows it.
 */
let hidThisLoad = false;
/** App offers the tip but for the gap after a one-time thing shown on this load (the tour, a stale page, another up: no). */
let hostFree = false;
/** And no one-time thing was shown on this load within the gap. */
let gapFree = false;
/**
 * This load drew the tip and it was not seen yet (thread/tickRailTip.ts): still offered, though the tip's own show
 * starts this load's gap for the other one-time things, so the next rail can draw it again. Never past App's own holds.
 */
let owedHere = false;
const tipNow = () => hostFree && (gapFree || owedHere) && !hidThisLoad;
function hid(): void {
  hidThisLoad = true;
  if (state.tip) emit({ tip: false });
}
/** The tip drawn on this load and not seen yet (true), or seen (false). */
export function setTickRailTipOwed(owed: boolean): void {
  owedHere = owed;
  if (state.tip !== tipNow()) emit({ tip: tipNow() });
}
export const tickRailTipOwed = (): boolean => owedHere;
let toast: Toast | null = null;
let say: ((words: string) => void) | null = null;
const listeners = new Set<() => void>();
/** Thread id → how many of its rails would draw ticks now, hidden or not (a thread can be in more than one pane). */
const rails = new Map<string, number>();

function emit(next: Partial<State>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The switch as the settings read (or a capabilities frame) sends it; null from an Inbox without it. */
export function tickRailSetting(settings: SettingsModel | null): boolean | null {
  const on = (settings as { thread_ticks?: { on?: unknown } } | null)?.thread_ticks?.on;
  return typeof on === 'boolean' ? on : null;
}

/**
 * App's side: the settings it holds (taken only when their value changes, so a read from before a save lands never
 * puts the old choice back), whether the tip is offered but for this load's gap (`tipFree`), its toast and its polite region.
 */
export function useTickRailHost(settings: SettingsModel | null, tipFree: boolean, showToast: Toast, speak: (words: string) => void): void {
  toast = showToast;
  say = speak;
  const setting = tickRailSetting(settings);
  const outOfGap = !oneTimeDialogShownThisLoad();
  useLayoutEffect(() => {
    if (setting === null || setting === fromSettings) return;
    fromSettings = setting;
    keepHere(setting);
    emit({ saved: setting });
    if (!setting) hid();
  }, [setting]);
  useEffect(() => {
    hostFree = tipFree;
    gapFree = outOfGap;
    if (state.tip !== tipNow()) emit({ tip: tipNow() });
  }, [tipFree, outOfGap]);
}

/** The rail shows: the person's choice on its way, else what the Inbox kept. */
export function useTickRailShown(): boolean {
  return useSyncExternalStore(subscribe, () => state.asked ?? state.saved, () => true);
}

/** The one-time tip is offered on this page. */
export function useTickRailTipOffered(): boolean {
  return useSyncExternalStore(subscribe, () => state.tip, () => false);
}

/** Read outside React (the tip's timers). */
export const tickRailTipOffered = (): boolean => state.tip;

/**
 * Show or hide the rail in every window. Hiding says so in a toast with Undo and where to bring it back (`quiet`: no
 * toast, as Undo itself). A refused save puts the rail back as it was and says so.
 */
export function setTickRailShown(next: boolean, options: { quiet?: boolean } = {}): void {
  if ((state.asked ?? state.saved) === next) return;
  emit({ asked: next });
  if (!next) hid();
  if (!next && !options.quiet) {
    toast?.({ icon: 'check', lead: TICK_RAIL_WORDS.hidden, detail: TICK_RAIL_WORDS.where, onUndo: () => setTickRailShown(true, { quiet: true }) });
  }
  saveThreadTicks(next).then(
    (kept) => {
      keepHere(kept);
      emit({ saved: kept, asked: state.asked === next ? null : state.asked });
    },
    () => {
      if (state.asked !== next) return;
      emit({ asked: null });
      toast?.({ icon: 'warn', lead: next ? TICK_RAIL_WORDS.showFailed : TICK_RAIL_WORDS.hideFailed });
    },
  );
}

/** What the rail's tip says once through the window's polite region. */
export function sayTickRail(words: string): void {
  say?.(words);
}

/** The rail for `threadId` would draw ticks (hidden or not): the thread's ⋯ menu offers Hide or Show for it. */
export function useRailPresence(threadId: string, present: boolean): void {
  useEffect(() => {
    if (!present) return;
    rails.set(threadId, (rails.get(threadId) ?? 0) + 1);
    emit({});
    return () => {
      const left = (rails.get(threadId) ?? 1) - 1;
      if (left > 0) rails.set(threadId, left);
      else rails.delete(threadId);
      emit({});
    };
  }, [threadId, present]);
}

export function useThreadHasRail(threadId: string): boolean {
  return useSyncExternalStore(subscribe, () => rails.has(threadId), () => false);
}

/** A test starts each case as a fresh load. */
export function resetTickRailForTests(): void {
  state = { saved: !readHiddenHere(), asked: null, tip: false };
  fromSettings = null;
  hidThisLoad = false;
  hostFree = false;
  gapFree = false;
  owedHere = false;
  toast = null;
  say = null;
  rails.clear();
}
