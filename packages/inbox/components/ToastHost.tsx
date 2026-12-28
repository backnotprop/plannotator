import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { LiveWords } from '../app/liveWords';
import { NO_TOASTS, TOAST_PLACES, type ToastPlace, type ToastView, type ToastViews, type WindowToast } from '../app/useWindowToast';
import { STRANGERS_MARKUP } from '../selectionToolbar';
import { floorOver, watchFloors } from '../toastFloor';
import { InboxToast, toastSpeech, type InboxToastModel } from './Toast';

/** How long one leaving is kept for its way out (toast.css: 160 ms). */
const LEAVE_MS = 200;
/** A place makes room for one coming or going under it as a toast comes in (toast.css). */
const MOVE = { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', composite: 'add' } as const;
const REST_PX = 16;
const PHONE_REST_PX = 20;

/** The dialog over the window, which makes everything outside it inert: the toast goes inside it, or it could not be pressed. */
function dialogOver(): HTMLDialogElement | null {
  const inside = document.activeElement?.closest('dialog');
  if (inside?.open) return inside;
  return [...document.getElementsByTagName('dialog')].filter((dialog) => dialog.open && !dialog.closest(STRANGERS_MARKUP)).at(-1) ?? null;
}

interface Leaving {
  place: ToastPlace;
  view: ToastView;
  how: 'out' | 'replaced';
}

/**
 * Where the window's toasts are drawn: one layer that sits in the window, and in the dialog over it while there is one,
 * above whatever they would cover (toastFloor.ts), with the top toast of each place. A place with none takes no room.
 * `covered`: something the toasts stay out of is up; they wait.
 */
export const ToastHost = memo(function ToastHost({ toasts, root, phone, covered }: { toasts: WindowToast; root: RefObject<HTMLElement | null>; phone: boolean; covered: boolean }) {
  const views = useSyncExternalStore(toasts.subscribe, toasts.get, () => NO_TOASTS);
  const now = covered ? NO_TOASTS : views;
  const [shown, setShown] = useState<{ now: ToastViews; old: readonly Leaving[] }>({ now: NO_TOASTS, old: [] });
  // In the same render, so one that leaves is never out of the page for a frame.
  if (shown.now !== now) {
    const left = TOAST_PLACES.flatMap((place): Leaving[] => {
      const [was] = shown.now[place];
      const [is] = now[place];
      if (!was || was.toast.id === is?.toast.id) return [];
      return [{ place, view: was, how: is && is.toast.id > was.toast.id ? 'replaced' : 'out' }];
    });
    const back = ({ place, view }: Leaving) => now[place][0]?.toast.id === view.toast.id;
    setShown({ now, old: [...shown.old, ...left].filter((one) => !back(one)) });
  }
  const { old } = shown;
  useEffect(() => {
    if (old.length === 0) return;
    const timer = setTimeout(() => setShown((s) => ({ ...s, old: s.old.filter((one) => !old.includes(one)) })), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [old]);

  useEffect(() => {
    toasts.hold('covered', covered);
    return () => toasts.hold('covered', false);
  }, [toasts, covered]);
  useEffect(() => {
    const away = () => toasts.hold('away', document.hidden);
    away();
    document.addEventListener('visibilitychange', away);
    return () => document.removeEventListener('visibilitychange', away);
  }, [toasts]);

  const [layer] = useState(() => {
    if (typeof document === 'undefined') return null;
    const el = document.createElement('div');
    el.className = 'ib-tell-layer';
    return el;
  });
  useEffect(() => () => layer?.remove(), [layer]);
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const drawn = TOAST_PLACES.flatMap((place) => shown.now[place].slice(0, 1).map((view) => ({ place, view })));
  const newest = drawn.reduce<ToastView | null>((last, { view }) => (last && last.toast.id > view.toast.id ? last : view), null);
  const any = newest !== null;
  // How far each place stands from the bottom of the layer, to move it from there when that changes.
  const stood = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    if (!layer) return;
    const stands = new Map<string, number>();
    for (const place of layer.querySelectorAll<HTMLElement>('[data-toast-place]')) {
      const name = place.dataset.toastPlace!;
      const up = layer.offsetHeight - place.offsetTop - place.offsetHeight;
      const by = up - (stood.current.get(name) ?? up);
      stands.set(name, up);
      if (by !== 0 && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) place.animate?.([{ translate: `0 ${by}px` }, { translate: '0 0' }], MOVE);
    }
    stood.current = stands;
  }, [layer, shown]);
  useLayoutEffect(() => {
    if (!layer || !any) return;
    const measure = () => {
      const boxes = [...layer.querySelectorAll<HTMLElement>('[data-inbox-toast]')].map((toast) => toast.getBoundingClientRect());
      if (boxes.length === 0) return;
      // One box around all of them; the layer is as high as they are together.
      const box = { left: Math.min(...boxes.map((b) => b.left)), right: Math.max(...boxes.map((b) => b.right)), height: Math.max(layer.offsetHeight, boxes[0]!.height) };
      const over = layer.parentElement?.tagName === 'DIALOG' ? layer.parentElement : null;
      const seen = window.visualViewport;
      // In the window the phone's page itself ends where the keyboard begins; in a dialog the layer is the screen's.
      const ground = over ? Math.min(window.innerHeight, seen ? seen.offsetTop + seen.height : Infinity) : (root.current?.getBoundingClientRect().bottom ?? window.innerHeight);
      const rest = phone ? PHONE_REST_PX : REST_PX;
      const up = floorOver(box, ground, rest, [...(over ?? document).querySelectorAll<HTMLElement>(over ? '.ib-acts-row, .ib-lo-acts, [data-recipient-list]' : '[data-recipient-list]')]) + (over ? window.innerHeight - ground : 0);
      if (up > rest) layer.style.setProperty('--tell-up', `${up}px`);
      else layer.style.removeProperty('--tell-up');
    };
    const place = (moves: boolean) => {
      const over = dialogOver();
      const home = over ?? root.current;
      if (home && layer.parentElement !== home) {
        // Moved while it shows: it is where it was, so nothing plays.
        if (moves) {
          layer.setAttribute('data-moved', '');
          requestAnimationFrame(() => requestAnimationFrame(() => layer.removeAttribute('data-moved')));
        }
        home.append(layer);
        layer.popover = over ? 'manual' : null;
        if (over) layer.showPopover?.();
        setDialog(over);
      }
      measure();
    };
    place(false);
    const again = () => place(true);
    // A dialog taken out of the page without closing takes the layer with it.
    const gone = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => !layer.isConnected && again());
    if (layer.parentElement?.parentElement) gone?.observe(layer.parentElement.parentElement, { childList: true });
    document.addEventListener('focusin', again);
    document.addEventListener('close', again, true);
    document.addEventListener('toggle', again, true);
    const unwatch = watchFloors(measure);
    return () => {
      gone?.disconnect();
      document.removeEventListener('focusin', again);
      document.removeEventListener('close', again, true);
      document.removeEventListener('toggle', again, true);
      unwatch();
    };
  }, [layer, any, shown.now, root, phone, dialog]);

  // React listens for every event on what a portal draws into (143 listeners): none until a toast shows.
  if (!layer || (!any && old.length === 0)) return null;
  const one = ({ toast, busy }: ToastView, leaving?: Leaving['how']) => (
    <InboxToast
      key={toast.id}
      toast={toast}
      phone={phone}
      busy={leaving ? false : busy}
      noKeys={dialog !== null}
      leaving={leaving}
      onDismiss={() => toasts.close(toast.id)}
      onUndo={() => toasts.undo(toast.id)}
      onAction={() => toasts.press(toast.id)}
      onHold={(why, held) => toasts.hold(`${why} ${toast.id}`, held)}
    />
  );
  return createPortal(
    <>
      {TOAST_PLACES.map((place) => {
        const going = old.filter((one) => one.place === place);
        const [top] = shown.now[place];
        if (!top && going.length === 0) return null;
        return (
          <div key={place} className="ib-tell-place" data-toast-place={place}>
            {[...going.map(({ view, how }) => one(view, how)), top && one(top)]}
          </div>
        );
      })}
      {/* The window's live region is inert under a dialog: here it is said again, where it is heard. */}
      {dialog && <DialogWords toast={newest?.toast} />}
    </>,
    layer,
  );
});

/** A live region says what is put in it after it is there. An older toast, the newest once those after it left, was said already. */
function DialogWords({ toast }: { toast: InboxToastModel | undefined }) {
  const [said, setSaid] = useState('');
  const last = useRef(0);
  const text = toast && toast.id >= last.current ? toastSpeech(toast, true) : '';
  useEffect(() => {
    last.current = Math.max(last.current, toast?.id ?? 0);
  }, [toast]);
  useEffect(() => {
    const timer = setTimeout(() => setSaid(text), 60);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <div className="ib-sr" aria-live="polite" data-toast-live="">
      {said}
    </div>
  );
}

export function LiveRegion({ words }: { words: LiveWords }) {
  const said = useSyncExternalStore(words.subscribe, words.get, () => '');
  return (
    <div className="ib-sr" aria-live="polite" data-inbox-live="">
      {said}
    </div>
  );
}
