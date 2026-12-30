/**
 * A thread that opened by itself with the page (restored, or by its address) is not read because it opened. Its
 * opening look waits until the person does something in it (a click, a tap, a wheel or a key inside its pane: a
 * scroll, a pick, typing, a Send) or until the page has been shown with it for `SHOWN_MS` in all; a message seen on
 * sight meanwhile starts the time again and joins the look. Going to another thread first drops it: the row stays
 * new, bold, with its count and its place, even when the press that leaves (a close, Escape, a link) is inside it. A thread the person opens in the running window (the list, search, a
 * notification, a link) is looked at at once, as before. A draft put back or a scroll position restored is not the
 * person's doing: neither raises an input event.
 */
import { readRoute } from './app/route';

/** How long the page must be shown with the thread before it counts as read. */
export const SHOWN_MS = 15_000;
const INPUTS = ['pointerdown', 'click', 'keydown', 'wheel', 'touchmove'] as const;
/** A press is the person's doing only if it does not take them away (the thread's close, a link to another thread). */
const PRESS_SETTLES_MS = 250;

const routeThread = (): string | null => {
  try {
    return (readRoute() as { thread?: string | null }).thread ?? null;
  } catch {
    return null;
  }
};

interface Held {
  threadId: string;
  look: () => void;
  onSight: (through: number) => void;
  through: number | null;
  left: number;
  since: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export function createLoadLook(options: { shownMs?: number; doc?: Document; win?: Window; route?: () => string | null } = {}) {
  const shownMs = options.shownMs ?? SHOWN_MS;
  const route = options.route ?? routeThread;
  const doc = options.doc ?? (typeof document === 'undefined' ? undefined : document);
  const win = options.win ?? (typeof window === 'undefined' ? undefined : window);
  // The thread in the address when the page loaded; null once the route moved to another.
  let atLoad: string | null = route();
  let held: Held | null = null;

  const shown = () => !doc || doc.visibilityState !== 'hidden';
  const pause = () => {
    if (!held || held.since === null) return;
    held.left -= Date.now() - held.since;
    held.since = null;
    if (held.timer) clearTimeout(held.timer);
    held.timer = null;
  };
  const run = () => {
    if (!held || held.timer || !shown()) return;
    held.since = Date.now();
    held.timer = setTimeout(release, Math.max(0, held.left));
  };
  const stop = () => {
    pause();
    held = null;
    atLoad = null;
    doc?.removeEventListener('visibilitychange', onVisibility);
    for (const type of INPUTS) doc?.removeEventListener(type, onInput, true);
  };
  function release() {
    const was = held;
    stop();
    if (!was) return;
    was.look();
    if (was.through !== null) was.onSight(was.through);
  }
  function onVisibility() {
    if (shown()) run();
    else pause();
  }
  function onInput(event: Event) {
    const target = event.target as Element | null;
    const pane = target && typeof target.closest === 'function' ? target.closest('section.ib-pane') : null;
    if (!held || pane?.getAttribute('data-thread-id') !== held.threadId) return;
    const threadId = held.threadId;
    // Read after the input's own handlers: an Escape, a close or a link that moved the route leaves the thread new.
    setTimeout(() => {
      if (held?.threadId === threadId && route() === threadId) release();
    }, event.type === 'pointerdown' ? PRESS_SETTLES_MS : 0);
  }
  const onRoute = () => {
    const now = route();
    if (now === atLoad) return;
    atLoad = null;
    if (held && held.threadId !== now) stop();
  };
  win?.addEventListener('hashchange', onRoute);

  return {
    /** The open's look: now, or held when this is the thread the page loaded with and the person has not acted. */
    open(threadId: string, look: () => void, onSight: (through: number) => void): void {
      if (threadId !== atLoad || held?.threadId === threadId) {
        if (held?.threadId === threadId) held.look = look;
        else look();
        return;
      }
      held = { threadId, look, onSight, through: null, left: shownMs, since: null, timer: null };
      doc?.addEventListener('visibilitychange', onVisibility);
      for (const type of INPUTS) doc?.addEventListener(type, onInput, true);
      run();
    },
    /** A message seen on sight in a held thread: kept for the look, and the time starts again. True: held. */
    held(threadId: string, through: number): boolean {
      if (held?.threadId !== threadId) return false;
      held.through = Math.max(held.through ?? 0, through);
      pause();
      held.left = shownMs;
      run();
      return true;
    },
    /** The thread's look still waits. */
    waiting: (threadId: string | null | undefined): boolean => !!threadId && held?.threadId === threadId,
    dispose(): void {
      stop();
      win?.removeEventListener('hashchange', onRoute);
    },
  };
}

/** The window's one. */
export const loadLook = createLoadLook();
