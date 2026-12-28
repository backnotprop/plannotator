import { useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/** How far a drag goes before it counts as a horizontal swipe rather than a tap or a scroll. */
const SLOP_PX = 6;
/** Past this share of the toast's width, letting go dismisses it. */
const DISMISS_SHARE = 0.4;
/** A flick this fast (px per ms) dismisses it from a shorter drag. */
const FLICK_SPEED = 0.5;
/** ...but never from less than this. */
const FLICK_MIN_PX = 16;

/** The toast fades as it travels: half gone at its own width. */
function fadeAt(dx: number, width: number): number {
  return Math.max(0.35, 1 - (Math.abs(dx) / (width || 1)) * 0.5);
}

/**
 * Swipe the toast away (touch, pen or mouse). It follows the pointer; let go past 40% of its width, or flicked, it goes
 * on out that way; short of that it returns. Both are the toast's own transition, from wherever the pointer left it
 * (toast.css). A drag that starts vertical is the page's, one that starts on a button is the button's.
 */
export function useSwipeAway(ref: RefObject<HTMLDivElement | null>, onDismiss: () => void, onHold: (held: boolean) => void) {
  const drag = useRef<{ id: number; x: number; y: number; dx: number; width: number; on: boolean; samples: { x: number; t: number }[] } | null>(null);

  const end = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const state = drag.current;
    const el = ref.current;
    if (!state || state.id !== event.pointerId || !el) return;
    drag.current = null;
    if (!state.on) return;
    const [first, last] = [state.samples[0], state.samples.at(-1)];
    const speed = first && last && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
    const flick = Math.abs(speed) >= FLICK_SPEED && Math.abs(state.dx) >= FLICK_MIN_PX && Math.sign(speed) === Math.sign(state.dx);
    const gone = !cancelled && (Math.abs(state.dx) >= state.width * DISMISS_SHARE || flick);
    if (gone) el.style.setProperty('--tell-out', `${Math.sign(state.dx) * (state.width + 24)}px 0`);
    el.removeAttribute('data-drag');
    el.style.translate = '';
    el.style.opacity = '';
    onHold(false);
    if (gone) onDismiss();
  };

  return {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
      if ((event.target as Element).closest('button')) return;
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, width: 0, on: false, samples: [{ x: event.clientX, t: event.timeStamp }] };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      const state = drag.current;
      const el = ref.current;
      if (!state || state.id !== event.pointerId || !el) return;
      const dx = event.clientX - state.x;
      const dy = event.clientY - state.y;
      if (!state.on) {
        if (Math.abs(dy) > SLOP_PX && Math.abs(dy) >= Math.abs(dx)) {
          drag.current = null;
          return;
        }
        if (Math.abs(dx) <= SLOP_PX) return;
        state.on = true;
        state.width = el.getBoundingClientRect().width || 1;
        try {
          el.setPointerCapture?.(event.pointerId);
        } catch {
          // A pointer the browser no longer tracks: the drag still works while it stays over the toast.
        }
        el.setAttribute('data-drag', '');
        onHold(true);
        window.getSelection?.()?.removeAllRanges();
      }
      state.dx = dx;
      state.samples = [...state.samples.filter((s) => event.timeStamp - s.t < 100), { x: event.clientX, t: event.timeStamp }];
      el.style.translate = `${dx}px 0`;
      el.style.opacity = String(fadeAt(dx, state.width));
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => end(event, false),
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => end(event, true),
  };
}
