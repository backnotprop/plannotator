import { useEffect, useRef, useState, type FocusEvent, type PointerEvent } from 'react';

/**
 * Where a finger may be used: the primary pointer cannot hover, or any pointer is coarse (a touchscreen laptop, whose
 * primary pointer is a fine trackpad). The frame's controls stay shown there.
 */
export const NO_HOVER_QUERY = '(hover: none), (any-pointer: coarse)';

function noHover(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(NO_HOVER_QUERY).matches;
}

/** A phone: the device's own pointer is a finger. */
export const COARSE_QUERY = '(pointer: coarse)';

function primaryCoarse(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(COARSE_QUERY).matches;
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
 * Whether a drawing's controls (its zoom strip) show: while a pointer is over the frame or the keyboard is in it,
 * always where a finger may be used, and after the frame was last touched by one. At rest with a mouse the drawing
 * stands alone, and the hidden strip takes no pointer (nativeDiagramReview.css).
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
  // The last press on the frame was a finger's (a device whose media queries do not say it has one).
  const [touched, setTouched] = useState(false);
  const lastPress = useRef<string>('');
  return {
    shown: touch || touched || hovered || keyboard,
    /** Whether a press here is a finger's: the last one on the frame was, or the device's own pointer is coarse (a phone). */
    finger: () => lastPress.current === 'touch' || primaryCoarse(),
    handlers: {
      onPointerEnter: (e: PointerEvent) => { if (e.pointerType !== 'touch') setHovered(true); },
      onPointerLeave: () => setHovered(false),
      onPointerDownCapture: (e: PointerEvent) => {
        lastPress.current = e.pointerType;
        setTouched(e.pointerType === 'touch');
      },
      onFocus: (e: FocusEvent) => setKeyboard(keyboardFocus(e.target)),
      onBlur: (e: FocusEvent) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setKeyboard(false);
      },
    },
  };
}
