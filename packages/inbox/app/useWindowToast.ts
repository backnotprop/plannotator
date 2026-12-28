/**
 * The window's toasts, kept outside React: showing one draws ToastHost.tsx alone, never the window around it.
 *
 * Each kind has a place of its own, so none covers another kind: what can be taken back, news, and a problem.
 * What is up, how long it has left and whether its Undo is running all live here, in one list, the oldest first; a
 * place shows its newest on top:
 * - Each has its own time, on top or under another. So time takes the oldest Undo, and the person (`Z`, ×) the newest.
 * - The same news, or the same problem, twice is one (two Undos that did not go are two, each with its Try again).
 * - A problem with no Undo stays until it is closed, or until the next thing done once it was up long enough to be read.
 * - The clocks stop while anything holds them: a pointer or focus on a toast, a swipe, a hidden tab. A toast's `until`
 *   is the server's clock: nothing stops it, and past it the toast is gone wherever it is.
 * - An Undo runs once, and after the one before it has landed (or got no answer for a while). Its handler returns a promise that ends with what `show`
 *   answered for the problem it raised, when it did not go: that problem, and no other, then offers Try again.
 * - A toast never drawn (`hidden`) is kept beside the list: `Z` reaches its Undo while nothing drawn has one.
 */
import { useSyncExternalStore } from 'react';
import type { InboxToastModel, ToastShown } from '../components/Toast';

export type ToastWords = Omit<InboxToastModel, 'id'>;
/** As they stand above each other in the window, from the top. */
export const TOAST_PLACES = ['error', 'news', 'undo'] as const;
export type ToastPlace = (typeof TOAST_PLACES)[number];
export interface ToastView {
  readonly toast: InboxToastModel;
  /** Its Undo (or Try again) is on its way: its buttons take no second press. */
  readonly busy: boolean;
}
/** What is up in each place, the newest first. */
export type ToastViews = Readonly<Record<ToastPlace, readonly ToastView[]>>;
export const NO_TOASTS: ToastViews = { error: [], news: [], undo: [] };

/** The server tells an agent what an Undo takes back a little after this. */
const TOAST_MS = 7_000;
/** After a hold, or up from under another toast: never gone the moment it is let go. */
const LEAST_MS = 1_500;
/** Up this long, a problem has been read. */
const READ_MS = 2_500;
/** An Undo on its way keeps its toast this long at most; its end is told either way. */
const BUSY_MS = 30_000;
/** One that gets no answer keeps the next from running this long at most, from when it began. */
const LAND_MS = 10_000;
/** A toast takes no press this long after a press took away one under it (a newer one of its place, or one of a place below), for it comes to where that one was: a double click was for that one. */
const DOWN_MS = 400;

interface Entry {
  toast: InboxToastModel;
  place: ToastPlace;
  left: number;
  /** How long it was on top of its place. */
  seen: number;
  busy: boolean;
  /** When a press took away one under it, and it came down. */
  downAt: number;
}

export function isProblem(toast: ToastWords): boolean {
  return toast.icon === 'warn' && !toast.onUndo && !toast.onReply;
}

function placeOf(toast: ToastWords): ToastPlace {
  if (isProblem(toast)) return 'error';
  return toast.onUndo || toast.action?.back ? 'undo' : 'news';
}

const sameWords = (a: ToastWords, b: ToastWords) => a.lead === b.lead && a.name === b.name && a.detail === b.detail;

export function createWindowToast(announce: (toast: ToastWords) => void) {
  let list: Entry[] = [];
  let quiet: Entry | null = null;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let views = NO_TOASTS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since: number | null = null;
  let ids = 0;
  /** The toast whose button is being pressed. */
  let pressed: number | undefined;
  /** The Undo on its way. */
  let landing: Promise<unknown> | null = null;
  const holds = new Set<string>();
  const heard = new Set<() => void>();
  const top = (place: ToastPlace) => list.findLast((entry) => entry.place === place);
  const find = (id: number) => list.find(({ toast }) => toast.id === id);
  const live = ({ toast, busy }: Entry) => busy || toast.until === undefined || Date.now() < toast.until;

  const stop = () => {
    clearTimeout(timer);
    if (since === null) return;
    const spent = Date.now() - since;
    since = null;
    for (const entry of list) {
      entry.left = Math.max(0, entry.left - spent);
      if (top(entry.place) === entry) entry.seen += spent;
    }
  };
  const start = () => {
    if (list.length === 0 || holds.size > 0) return;
    since = Date.now();
    const next = Math.min(...list.map(({ left }) => left));
    if (next === Infinity) return;
    timer = setTimeout(() => {
      stop();
      set(list.filter(({ left }) => left > 0));
    }, next);
  };
  const changed = () => {
    const was = [...views.error, ...views.news, ...views.undo];
    const seen = ({ toast, busy }: Entry) => was.find((view) => view.toast === toast && view.busy === busy) ?? { toast, busy };
    const of = (place: ToastPlace) => list.filter((entry) => entry.place === place).map(seen).reverse();
    views = { error: of('error'), news: of('news'), undo: of('undo') };
    for (const hear of heard) hear();
  };
  const set = (asked: Entry[], byPress = false) => {
    stop();
    const next = asked.filter(live);
    const old = list;
    const tops = TOAST_PLACES.map(top);
    list = next;
    for (const place of TOAST_PLACES) {
      const entry = top(place);
      if (entry && !tops.includes(entry)) entry.left = Math.max(entry.left, LEAST_MS);
      const gone = old.findLast((other) => other.place === place && !list.includes(other));
      const over = (entry: Entry) => (entry.place === place ? entry.toast.id < gone!.toast.id : TOAST_PLACES.indexOf(entry.place) < TOAST_PLACES.indexOf(place));
      // One on its way was pressed, though it goes only now.
      if (gone && (byPress || gone.busy)) for (const entry of list) if (over(entry)) entry.downAt = Date.now();
    }
    start();
    changed();
    for (const entry of old) if (!entry.busy && !find(entry.toast.id)) entry.toast.onGone?.();
  };
  const drop = (entry: Entry, byPress = true) => {
    if (list.includes(entry)) set(list.filter((other) => other !== entry), byPress);
  };

  const keepQuiet = (next: Entry | null) => {
    const gone = quiet;
    clearTimeout(quietTimer);
    quiet = next;
    if (next) quietTimer = setTimeout(() => keepQuiet(null), Math.min(next.left, (next.toast.until ?? Infinity) - Date.now()));
    if (gone && !gone.busy) gone.toast.onGone?.();
  };

  /** Answers the toast's id, or nothing for one it did not keep: a hidden one while a toast on screen has an Undo of its own. */
  const show = (words: ToastWords, ms = TOAST_MS): ToastShown => {
    if (words.hidden && top('undo')) return announce({ ...words, onUndo: undefined });
    announce(words);
    const place = placeOf(words);
    const entry: Entry = { toast: { ...words, id: ++ids }, place, left: place === 'error' ? Infinity : ms, seen: 0, busy: false, downAt: -Infinity };
    if (words.hidden) {
      keepQuiet(entry);
      return entry.toast.id;
    }
    stop();
    const stays = (other: Entry) => {
      if (words.about !== undefined && other.toast.about === words.about) return false;
      if (other.busy || other.place === 'undo') return true;
      // Its Try again is the only way left to take that back.
      if (other.place === place && other.toast.action?.back) return true;
      if (other.place === place && sameWords(other.toast, words)) return false;
      return other.place === 'news' || other.seen < READ_MS || holds.size > 0;
    };
    set([...list.filter(stays), entry]);
    if (words.until !== undefined) setTimeout(() => set(list), words.until - Date.now());
    return entry.toast.id;
  };

  const run = (entry: Entry, go: () => unknown): void => {
    if (entry.busy) return;
    const end = (went: unknown) => {
      drop(entry);
      const why = list.find(({ toast }) => toast.id === went);
      if (!why || why.place !== 'error' || why.toast.action || why.toast.final) return;
      const again: Entry = { ...why, toast: { ...why.toast, noKey: true, action: { label: 'Try again', back: true, onPress: go } } };
      set(list.map((other) => (other === why ? again : other)));
    };
    stop();
    entry.busy = true;
    entry.left = BUSY_MS;
    start();
    changed();
    let going: unknown;
    try {
      going = landing ? landing.then(go) : go();
    } catch (cause) {
      drop(entry);
      throw cause;
    }
    if (!(going instanceof Promise)) return end(going);
    const sent = going;
    const begun = landing ?? Promise.resolve();
    const landed = new Promise<void>((next) => {
      sent.then(() => next(), () => next());
      void begun.then(() => setTimeout(next, LAND_MS));
    });
    landing = landed;
    void landed.then(() => {
      if (landing === landed) landing = null;
    });
    void going.then(end, (cause) => (drop(entry), Promise.reject(cause)));
  };

  /** Takes away every toast `which` names, on top, under another or never drawn. */
  const dismissWhere = (which: (toast: InboxToastModel) => boolean) => {
    if (quiet && which(quiet.toast)) keepQuiet(null);
    if (list.some(({ toast }) => which(toast))) set(list.filter(({ toast }) => !which(toast)), pressed !== undefined);
  };
  /** What `Z` takes back, by its Undo or its `back` button: the newest one not on its way, or with none drawn the one never drawn. One by its button only (`noKey`) is not passed over. */
  const undoable = () => {
    const entry = list.findLast(({ place, busy }) => place === 'undo' && !busy) ?? quiet;
    return entry && !entry.toast.noKey && live(entry) ? entry : undefined;
  };
  const act = (entry: Entry) => {
    if (!entry.toast.action) return;
    const { back, onPress } = entry.toast.action;
    pressed = entry.toast.id;
    try {
      if (back) run(entry, onPress);
      else onPress();
    } finally {
      pressed = undefined;
    }
  };
  const settled = (entry: Entry) => Date.now() - entry.downAt >= DOWN_MS;
  /** The toast a button of `id` was pressed on, when it takes the press. */
  const pressable = (id: number) => {
    const entry = find(id);
    return entry && !entry.busy && settled(entry) ? entry : undefined;
  };

  return {
    show,
    /** That toast goes, wherever it is; with no id the one whose button is being pressed. */
    dismiss: (id: number | undefined = pressed) => dismissWhere((toast) => toast.id === id),
    dismissWhere,
    /** Everything goes (the tour starts over the window). */
    clear: () => {
      keepQuiet(null);
      set([]);
    },
    has: (which: (toast: InboxToastModel) => boolean) => list.some(({ toast }) => which(toast)),
    canUndo: () => undoable() !== undefined,
    /** An Undo by its toast's button (`id`), or what `Z` takes back. */
    undo: (id?: number) => {
      const entry = id === undefined ? undoable() : pressable(id);
      if (!entry) return;
      if (!live(entry)) return set(list);
      if (entry.toast.onUndo) run(entry, entry.toast.onUndo);
      else act(entry);
      if (entry === quiet) keepQuiet(null);
    },
    /** A toast's other button. */
    press: (id: number) => {
      const entry = pressable(id);
      if (entry) act(entry);
    },
    /** Its ×, also while its Undo is on its way, or a swipe: no double click, so one toast after the other can be swiped away. */
    close: (id: number, swiped = false) => {
      const entry = find(id);
      if (entry && (swiped || settled(entry))) drop(entry, !swiped);
    },
    hold: (why: string, on: boolean) => {
      if (holds.has(why) === on) return;
      stop();
      if (on) holds.add(why);
      else holds.delete(why);
      if (!on) for (const entry of list) entry.left = Math.max(entry.left, LEAST_MS);
      start();
      if (!on && !list.every(live)) set(list);
    },
    get: () => views,
    subscribe: (hear: () => void) => {
      heard.add(hear);
      return () => void heard.delete(hear);
    },
  };
}

export type WindowToast = ReturnType<typeof createWindowToast>;

/** Whether a toast is up, for what waits for a calm moment; a window with nothing waiting (`asked` false) is not drawn again for one. */
export function useToastUp(toasts: WindowToast, asked: boolean): boolean {
  return useSyncExternalStore(toasts.subscribe, () => asked && toasts.has(() => true), () => false);
}
