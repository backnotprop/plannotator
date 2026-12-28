/**
 * The window's one toast, kept outside React: showing one draws ToastHost.tsx alone, never the window around it.
 *
 * What is up, how long it has left, what waits under it and whether its Undo is running all live here, in one stack
 * with the toast on screen on top:
 * - An Undo, or a problem not up long enough to be read, comes back after news that took its place. Something new the
 *   person did (a toast with its own Undo or button) ends both: they have gone on.
 * - A problem with no Undo stays until it is closed.
 * - The clock stops while anything holds it: a pointer or focus on the toast, a swipe, a hidden tab.
 * - An Undo runs once. Its handler returns a promise that ends with `false` when it did not go (and has said why):
 *   what it said then offers Try again.
 */
import { useSyncExternalStore } from 'react';
import type { InboxToastModel } from '../components/Toast';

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
  let view: ToastView | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let since: number | null = null;
  let ids = 0;
  const holds = new Set<string>();
  const heard = new Set<() => void>();
  const top = () => stack.at(-1);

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
  const set = (next: Entry[]) => {
    stop();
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

  const show = (words: ToastWords, ms = TOAST_MS): void => {
    announce(words);
    const now = top();
    // One never drawn (a reaction's, `Z` alone) gives way to what is on screen.
    if (words.hidden && now && !now.toast.hidden) return;
    stop();
    const problem = isProblem(words);
    const wentOn = !problem && !!(words.onUndo || words.action);
    const waits = ({ toast, seen, busy }: Entry) =>
      !wentOn && !toast.hidden && !busy && (toast.onUndo ? true : isProblem(toast) && seen < READ_MS && !(toast.lead === words.lead && toast.detail === words.detail));
    set([...stack.filter(waits), { toast: { ...words, id: ++ids }, left: problem ? Infinity : ms, seen: 0, busy: false }]);
  };

  const run = (entry: Entry, go: () => unknown): void => {
    if (entry.busy) return;
    const end = (went: unknown) => {
      drop(entry);
      const why = top();
      if (went !== false || !why || !isProblem(why.toast) || why.toast.action) return;
      const again: Entry = { ...why, toast: { ...why.toast, action: { label: 'Try again', onPress: () => run(again, go) } } };
      set([...stack.slice(0, -1), again]);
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

  return {
    show,
    /** The one on screen goes; what waited under it comes back. */
    dismiss: () => {
      const entry = top();
      if (entry) drop(entry);
    },
    /** Everything goes, what waits too (the tour starts over the window). */
    clear: () => set([]),
    /** The Undo of the one on screen, by its button or by `Z`. */
    undo: () => {
      const entry = top();
      if (entry?.toast.onUndo) run(entry, entry.toast.onUndo);
    },
    hold: (why: string, on: boolean) => {
      if (holds.has(why) === on) return;
      stop();
      if (on) holds.add(why);
      else holds.delete(why);
      const entry = top();
      if (!on && entry) entry.left = Math.max(entry.left, LEAST_MS);
      start();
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
