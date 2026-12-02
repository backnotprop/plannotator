import { useEffect, useState, type FocusEvent, type PointerEvent } from 'react';

/** Where nothing can hover (a finger, a coarse pointer): the frame's controls stay shown. */
export const NO_HOVER_QUERY = '(hover: none), (pointer: coarse)';

function noHover(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NO_HOVER_QUERY).matches;
}

function keyboardFocus(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  try {
    return target.matches(':focus-visible');
  } catch {
    return false;
  }
}

/**
 * Whether a drawing's controls (its zoom strip) show: while a pointer is over the frame or the keyboard is in it, and
 * always where nothing can hover. At rest with a mouse the drawing stands alone.
 */
export function useFrameChrome() {
  const [touch, setTouch] = useState(noHover);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(NO_HOVER_QUERY);
    const update = () => setTouch(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  const [hovered, setHovered] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  return {
    shown: touch || hovered || keyboard,
    handlers: {
      onPointerEnter: (e: PointerEvent) => { if (e.pointerType !== 'touch') setHovered(true); },
      onPointerLeave: () => setHovered(false),
      onFocus: (e: FocusEvent) => setKeyboard(keyboardFocus(e.target)),
      onBlur: (e: FocusEvent) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setKeyboard(false);
      },
    },
  };
}
