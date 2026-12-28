/**
 * The window's one toast, kept outside React: showing one draws ToastHost.tsx alone, never the window around it.
 *
 * What is up, how long it has left, what waits under it and whether its Undo is running all live here, in one stack
 * with the toast on screen on top:
 * - An Undo, or a problem not up long enough to be read, comes back after news that took its place. Something new the
 *   person did (a toast with its own Undo or button) ends both: they have gone on.
 * - A problem with no Undo stays until it is closed.
 * - The clock stops while anything holds it: a pointer or focus on the toast, a swipe, a hidden tab. A toast's `until`
 *   is the server's clock: nothing stops it, and past it the toast is gone wherever it is.
 * - An Undo runs once. Its handler returns a promise that ends with what `show` answered for the problem it raised, when
 *   it did not go: that problem, and no other, then offers Try again.
 * - A toast never drawn (`hidden`) is kept beside the stack: `Z` reaches its Undo while nothing drawn has one.
 */
import { useSyncExternalStore } from 'react';
import type { InboxToastModel, ToastShown } from '../components/Toast';

export type ToastWords = Omit<InboxToastModel, 'id'>;
export interface ToastView {
  readonly toast: InboxToastModel;
  /** Its Undo (or Try again) is on its way: its buttons take no second press. */
  readonly busy: boolean;
}

/** The server tells an agent what an Undo takes back a little after this. */
const TOAST_MS = 7_000;
/** After a hold, or back from under another toast: never gone the moment it is let go. */
const LEAST_MS = 1_500;
/** Up this long, a problem has been read. */
const READ_MS = 2_500;
/** An Undo on its way keeps its toast this long at most; its end is told either way. */
const BUSY_MS = 30_000;

interface Entry {
  toast: InboxToastModel;
  left: number;
  seen: number;
  busy: boolean;
}

export function isProblem(toast: ToastWords): boolean {
  return toast.icon === 'warn' && !toast.onUndo && !toast.onReply;
}

export function createWindowToast(announce: (toast: ToastWords) => void) {
  let stack: Entry[] = [];
  let quiet: Entry | null = null;
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let view: ToastView | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since: number | null = null;
  let ids = 0;
  const holds = new Set<string>();
  const heard = new Set<() => void>();
  const top = () => stack.at(-1);
  const live = ({ toast, busy }: Entry) => busy || toast.until === undefined || Date.now() < toast.until;

  const stop = () => {
    clearTimeout(timer);
    const entry = top();
    if (since !== null && entry) {
      const spent = Date.now() - since;
      entry.seen += spent;
      entry.left = Math.max(0, entry.left - spent);
    }
    since = null;
  };
  const start = () => {
    const entry = top();
    if (!entry || holds.size > 0) return;
    since = Date.now();
    if (entry.left !== Infinity) timer = setTimeout(() => drop(entry), entry.left);
  };
  const changed = () => {
    const entry = top();
    if (entry?.toast !== view?.toast || entry?.busy !== view?.busy) view = entry ? { toast: entry.toast, busy: entry.busy } : null;
    for (const hear of heard) hear();
  };
  const set = (asked: Entry[]) => {
    stop();
    const next = asked.filter(live);
    const back = next.at(-1) !== top();
    const gone = stack.filter((entry) => !entry.busy && !next.some(({ toast }) => toast.id === entry.toast.id));
    stack = next;
    const entry = top();
    if (entry && back) entry.left = Math.max(entry.left, LEAST_MS);
    start();
    changed();
    for (const { toast } of gone) toast.onGone?.();
  };
  const drop = (entry: Entry) => {
    if (stack.includes(entry)) set(stack.filter((other) => other !== entry));
  };

  const keepQuiet = (next: Entry | null) => {
    const gone = quiet;
    clearTimeout(quietTimer);
    quiet = next;
    if (next) quietTimer = setTimeout(() => keepQuiet(null), Math.min(next.left, (next.toast.until ?? Infinity) - Date.now()));
    if (gone && !gone.busy) gone.toast.onGone?.();
  };

  /** Answers the toast's id, or nothing for one it did not keep: a hidden one while the toast on screen has an Undo of its own. */
  const show = (words: ToastWords, ms = TOAST_MS): ToastShown => {
    const now = top();
    if (words.hidden && now?.toast.onUndo) return announce({ ...words, onUndo: undefined });
    announce(words);
    stop();
    const problem = isProblem(words);
    const wentOn = !problem && !!(words.onUndo || words.action);
    const entry: Entry = { toast: { ...words, id: ++ids }, left: problem ? Infinity : ms, seen: 0, busy: false };
    if (wentOn) keepQuiet(words.hidden ? entry : null);
    if (words.hidden) {
      set(now ? [now] : []);
      return entry.toast.id;
    }
    const waits = ({ toast, seen, busy }: Entry) =>
      !wentOn && !busy && (toast.onUndo ? true : isProblem(toast) && seen < READ_MS && !(toast.lead === words.lead && toast.detail === words.detail));
    set([...stack.filter(waits), entry]);
    if (words.until !== undefined) setTimeout(() => set(stack), words.until - Date.now());
    return entry.toast.id;
  };

  const run = (entry: Entry, go: () => unknown): void => {
    if (entry.busy) return;
    const end = (went: unknown) => {
      drop(entry);
      const why = stack.find(({ toast }) => toast.id === went);
      if (!why || !isProblem(why.toast) || why.toast.action || why.toast.final) return;
      const again: Entry = { ...why, toast: { ...why.toast, action: { label: 'Try again', onPress: () => run(again, go) } } };
      set(stack.map((other) => (other === why ? again : other)));
    };
    stop();
    entry.busy = true;
    entry.left = BUSY_MS;
    start();
    changed();
    let going: unknown;
    try {
      going = go();
    } catch (cause) {
      drop(entry);
      throw cause;
    }
    if (going instanceof Promise) void going.then(end, (cause) => (drop(entry), Promise.reject(cause)));
    else end(going);
  };

  /** Takes away every toast `which` names, on screen, waiting under another or never drawn. */
  const dismissWhere = (which: (toast: InboxToastModel) => boolean) => {
    if (quiet && which(quiet.toast)) keepQuiet(null);
    if (stack.some(({ toast }) => which(toast))) set(stack.filter(({ toast }) => !which(toast)));
  };
  /** Whose Undo `Z` runs: the one on screen's, else the one never drawn. */
  const undoable = () => [top(), quiet].find((entry) => entry?.toast.onUndo && live(entry));

  return {
    show,
    /** That toast goes, wherever it is; with no id the one on screen. What waited under it comes back. */
    dismiss: (id: number | undefined = top()?.toast.id) => dismissWhere((toast) => toast.id === id),
    dismissWhere,
    /** Everything goes, what waits too (the tour starts over the window). */
    clear: () => {
      keepQuiet(null);
      set([]);
    },
    canUndo: () => undoable() !== undefined,
    /** An Undo, by its toast's button (`id`) or by `Z`. */
    undo: (id?: number) => {
      const entry = id === undefined ? undoable() : stack.find(({ toast }) => toast.id === id);
      if (!entry?.toast.onUndo) return;
      if (!live(entry)) return set(stack);
      run(entry, entry.toast.onUndo);
      if (entry === quiet) keepQuiet(null);
    },
    hold: (why: string, on: boolean) => {
      if (holds.has(why) === on) return;
      stop();
      if (on) holds.add(why);
      else holds.delete(why);
      const entry = top();
      if (!on && entry) entry.left = Math.max(entry.left, LEAST_MS);
      start();
      if (!on && !stack.every(live)) set(stack);
    },
    get: () => view,
    subscribe: (hear: () => void) => {
      heard.add(hear);
      return () => void heard.delete(hear);
    },
  };
}

export type WindowToast = ReturnType<typeof createWindowToast>;

/** Whether a toast is up, for what waits for a calm moment; a window with nothing waiting (`asked` false) is not drawn again for one. */
export function useToastUp(toasts: WindowToast, asked: boolean): boolean {
  return useSyncExternalStore(toasts.subscribe, () => asked && toasts.get() !== null, () => false);
}
