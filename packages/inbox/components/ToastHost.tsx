import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { LiveWords } from '../app/liveWords';
import { NO_TOASTS, TOAST_PLACES, type ToastPlace, type ToastView, type ToastViews, type WindowToast } from '../app/useWindowToast';
import { STRANGERS_MARKUP } from '../selectionToolbar';
import { keyboardFocused } from '../shortcuts/guards';
import { floorOver, watchFloors } from '../toastFloor';
import { InboxToast, toastSpeech, type InboxToastModel } from './Toast';

/** How long one leaving is kept for its way out (toast.css: 160 ms). */
const LEAVE_MS = 200;
/** The toasts that show under the top one of a place (toast.css has their look); those under them are out of sight. */
const BEHIND = 2;
/** A place makes room for one coming or going under it as a toast comes in (toast.css). */
const MOVE = { duration: 220, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', composite: 'add' } as const;
/** Between two toasts (toast.css). */
const GAP_PX = 8;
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
  behind: number;
  how: 'out' | 'replaced' | 'behind';
}

const idOf = ({ toast }: ToastView) => toast.id;
const onToast = (target: EventTarget | null) => target instanceof Element && target.closest('[data-toast-place]') !== null;

/**
 * Where the window's toasts are drawn: one layer that sits in the window, and in the dialog over it while there is one,
 * above whatever they would cover (toastFloor.ts). A place with none takes no room; one with several is a stack. It opens
 * into a list once the pointer moves on it, until the pointer has left the toasts, while the keyboard is in it, or from a
 * finger's or a pen's tap on it to the next tap outside the toasts.
 * `covered`: something the toasts stay out of is up; they wait.
 */
export const ToastHost = memo(function ToastHost({ toasts, root, phone, covered }: { toasts: WindowToast; root: RefObject<HTMLElement | null>; phone: boolean; covered: boolean }) {
  const views = useSyncExternalStore(toasts.subscribe, toasts.get, () => NO_TOASTS);
  const now = covered ? NO_TOASTS : views;
  const [shown, setShown] = useState<{ now: ToastViews; old: readonly Leaving[] }>({ now: NO_TOASTS, old: [] });
  const [pointed, setPointed] = useState<ToastPlace | null>(null);
  const [within, setWithin] = useState<ToastPlace | null>(null);
  const isOpen = (place: ToastPlace) => (place === pointed || place === within) && shown.now[place].length > 1;
  const open = TOAST_PLACES.filter(isOpen).join(' ');
  // In the same render, so one that leaves is never out of the page for a frame.
  if (shown.now !== now) {
    const left = TOAST_PLACES.flatMap((place): Leaving[] => {
      const still = now[place].map(idOf);
      const covers = (view: ToastView) => still[0] !== undefined && still[0] > idOf(view);
      return shown.now[place].flatMap((view, index) => {
        if (still.includes(idOf(view))) return [];
        if (isOpen(place)) return [{ place, view, behind: 0, how: 'out' }];
        return [{ place, view, behind: index, how: index > 0 ? 'behind' : covers(view) ? 'replaced' : 'out' }];
      });
    });
    const back = ({ place, view }: Leaving) => now[place].some((one) => idOf(one) === idOf(view));
    setShown({ now, old: [...shown.old, ...left].filter((one) => !back(one)) });
    // A toast that goes from under the pointer, or with focus in it, does not say so.
    if (pointed && now[pointed].length === 0) setPointed(null);
    if (within && now[within].length === 0) setWithin(null);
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
    toasts.hold('open', open !== '');
    return () => toasts.hold('open', false);
  }, [toasts, open]);
  useEffect(() => {
    if (!pointed) return;
    // A mouse that left without a word (the toast under it was closed) closes the list as it moves on, a finger as it taps.
    const elsewhere = (event: PointerEvent) => {
      if (!onToast(event.target) && (event.type === 'pointerdown' || event.pointerType !== 'touch')) setPointed(null);
    };
    document.addEventListener('pointerdown', elsewhere, true);
    document.addEventListener('pointermove', elsewhere, true);
    return () => {
      document.removeEventListener('pointerdown', elsewhere, true);
      document.removeEventListener('pointermove', elsewhere, true);
    };
  }, [pointed]);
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
  const newest = TOAST_PLACES.flatMap((place) => shown.now[place].slice(0, 1)).reduce<ToastView | null>((last, view) => (last && idOf(last) > idOf(view) ? last : view), null);
  const any = newest !== null;
  const origin = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!any) origin.current = null;
  }, [any]);
  /** A finger, or a pen, which many a screen does not feel before it touches. */
  const byTap = useRef(false);
  useLayoutEffect(() => {
    if (!layer || !any) return;
    const measure = () => {
      const drawn = [...layer.querySelectorAll<HTMLElement>('[data-inbox-toast]')];
      if (drawn.length === 0) return;
      for (const stack of layer.querySelectorAll<HTMLElement>('[data-toast-place]')) {
        const cards = [...stack.querySelectorAll<HTMLElement>('.ib-tell:not([data-leaving])')].reverse();
        const [top] = cards;
        if (!top) continue;
        // The top one is as wide as the widest there was in its place, until the place is empty: no button moves sideways
        // while others come and go. Closed, the cards under it are as large as it is; open, each stands above those after it.
        const listed = stack.hasAttribute('data-open');
        const wide = Math.max(...(listed ? cards : [top]).map((card) => card.offsetWidth), parseFloat(stack.style.getPropertyValue('--tell-wide')) || 0);
        stack.style.setProperty('--tell-wide', `${wide}px`);
        stack.style.setProperty('--tell-w', `${top.offsetWidth}px`);
        stack.style.setProperty('--tell-h', `${top.offsetHeight}px`);
        let below = 0;
        for (const card of cards) {
          if (listed) card.style.setProperty('--tell-y', `${-below}px`);
          else card.style.removeProperty('--tell-y');
          below += card.offsetHeight + GAP_PX;
        }
        if (listed) stack.style.setProperty('--tell-over', `${below - top.offsetHeight}px`);
        else stack.style.removeProperty('--tell-over');
      }
      const boxes = drawn.map((toast) => toast.getBoundingClientRect());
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
  }, [layer, any, shown.now, open, root, phone, dialog]);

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
  }, [layer, shown, open]);

  // React listens for every event on what a portal draws into (143 listeners): none until a toast shows.
  if (!layer || (!any && old.length === 0)) return null;
  const one = ({ toast, busy }: ToastView, behind: number, listed: boolean, leaving?: Leaving['how']) => (
    <InboxToast
      key={toast.id}
      toast={toast}
      phone={phone}
      busy={leaving ? false : busy}
      // `Z` takes the newest: no other says so.
      noKeys={dialog !== null || behind > 0}
      behind={Math.min(behind, BEHIND + 1)}
      open={listed}
      leaving={leaving}
      origin={origin}
      onDismiss={(swiped) => toasts.close(toast.id, swiped)}
      onUndo={() => toasts.undo(toast.id)}
      onAction={() => toasts.press(toast.id)}
      onHold={(why, held) => toasts.hold(`${why} ${toast.id}`, held)}
    />
  );
  return createPortal(
    <>
      {TOAST_PLACES.map((place) => {
        const under = Math.min(shown.now[place].length - 1, BEHIND);
        const cards: { view: ToastView; behind: number; how?: Leaving['how'] }[] = [...shown.now[place].map((view, behind) => ({ view, behind })), ...old.filter((one) => one.place === place)];
        if (cards.length === 0) return null;
        // By age, so a card keeps its place in the page, and its movement, while others come and go.
        cards.sort((a, b) => idOf(a.view) - idOf(b.view));
        return (
          <div
            key={place}
            className="ib-tell-place"
            data-toast-place={place}
            data-under={under > 0 ? under : undefined}
            data-open={isOpen(place) ? '' : undefined}
            // Not on enter: a toast often comes up under a pointer that rests where it just clicked.
            onPointerMove={(event) => event.pointerType !== 'touch' && shown.now[place].length > 1 && setPointed(place)}
            // Not on the way to the toast above, which would drop from under the pointer as the list closes.
            onPointerLeave={(event) => event.pointerType === 'mouse' && !onToast(event.relatedTarget) && setPointed(null)}
            onPointerDown={(event) => void (byTap.current = event.pointerType !== 'mouse')}
            onClick={(event) => byTap.current && !(event.target as Element).closest('button') && shown.now[place].length > 1 && setPointed(place)}
            onFocus={(event) => keyboardFocused(event.target) && setWithin(place)}
            onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setWithin((was) => (was === place ? null : was))}
          >
            {cards.map(({ view, behind, how }) => one(view, behind, !how && isOpen(place), how))}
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
