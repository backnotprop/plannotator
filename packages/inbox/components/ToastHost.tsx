import { memo, useEffect, useLayoutEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { LiveWords } from '../app/liveWords';
import type { ToastView, WindowToast } from '../app/useWindowToast';
import { STRANGERS_MARKUP } from '../selectionToolbar';
import { floorOver, watchFloors } from '../toastFloor';
import { InboxToast, toastSpeech } from './Toast';

/** How long the one leaving is kept for its way out (toast.css: 160 ms). */
const LEAVE_MS = 200;
const REST_PX = 16;
const PHONE_REST_PX = 20;

/** The dialog over the window, which makes everything outside it inert: the toast goes inside it, or it could not be pressed. */
function dialogOver(): HTMLDialogElement | null {
  const inside = document.activeElement?.closest('dialog');
  if (inside?.open) return inside;
  return [...document.getElementsByTagName('dialog')].filter((dialog) => dialog.open && !dialog.closest(STRANGERS_MARKUP)).at(-1) ?? null;
}

/**
 * Where the window's toast is drawn: one layer that sits in the window, and in the dialog over it while there is one,
 * above whatever the toast would cover (toastFloor.ts). `covered`: something the toast stays out of is up; it waits.
 */
export const ToastHost = memo(function ToastHost({ toasts, root, phone, covered }: { toasts: WindowToast; root: RefObject<HTMLElement | null>; phone: boolean; covered: boolean }) {
  const view = useSyncExternalStore(toasts.subscribe, toasts.get, () => null);
  const now = covered ? null : view;
  const [shown, setShown] = useState<{ now: ToastView | null; old: ToastView | null }>({ now: null, old: null });
  // In the same render, so the one that leaves is never out of the page for a frame.
  if (shown.now !== now) {
    const old = shown.now && shown.now.toast.id !== now?.toast.id ? shown.now : shown.old;
    setShown({ now, old: old?.toast.id === now?.toast.id ? null : old });
  }
  const leaving = shown.old?.toast.id;
  useEffect(() => {
    if (leaving === undefined) return;
    const timer = setTimeout(() => setShown((s) => (s.old?.toast.id === leaving ? { ...s, old: null } : s)), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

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
  const id = shown.now?.toast.id;
  const busy = shown.now?.busy;
  const label = shown.now?.toast.action?.label;
  useLayoutEffect(() => {
    if (!layer || id === undefined) return;
    const measure = () => {
      const toast = layer.querySelector<HTMLElement>('[data-inbox-toast]');
      const box = toast?.getBoundingClientRect();
      if (!toast || !box) return;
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
  }, [layer, id, label, root, phone, dialog]);

  // React listens for every event on what a portal draws into (143 listeners): none until a toast shows.
  if (!layer || (!shown.now && !shown.old)) return null;
  const one = (v: ToastView, going?: 'out' | 'replaced') => (
    <InboxToast key={v.toast.id} toast={v.toast} phone={phone} busy={going ? false : busy} noKeys={dialog !== null} leaving={going} onDismiss={() => toasts.dismiss(v.toast.id)} onUndo={() => toasts.undo(v.toast.id)} onHold={toasts.hold} />
  );
  return createPortal(
    <>
      {[shown.old && one(shown.old, shown.now ? 'replaced' : 'out'), shown.now && one(shown.now)]}
      {/* The window's live region is inert under a dialog: here it is said again, where it is heard. */}
      {dialog && <DialogWords text={shown.now ? toastSpeech(shown.now.toast, true) : ''} />}
    </>,
    layer,
  );
});

/** A live region says what is put in it after it is there. */
function DialogWords({ text }: { text: string }) {
  const [said, setSaid] = useState('');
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
