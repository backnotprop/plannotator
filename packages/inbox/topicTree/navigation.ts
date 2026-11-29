/**
 * Modern Web Guidance keyboard, focus, and dialog helpers for Topic Tree:
 * - `toolbar`: `focusgroup="toolbar wrap"` with roving-tabindex fallback ONLY when `'focusGroup' in HTMLElement.prototype` is false
 * - `spatial-navigation`: live `getBoundingClientRect()` directional arrow-key navigation without blocking boundary scroll
 * - `light-dismiss-a-dialog`: `<dialog closedby="any">` with outside-click fallback ONLY when `'closedBy' in HTMLDialogElement.prototype` is false
 * - WCAG 2.4.11: keep keyboard focus unobscured beneath sticky headers
 */

import { useEffect, type RefObject } from 'react';

export interface SpatialBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export type SpatialKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown' | 'Home' | 'End';

export function isSpatialKey(key: string): key is SpatialKey {
  return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown' || key === 'Home' || key === 'End';
}

/**
 * Edge-based 2D spatial candidate selection from live `getBoundingClientRect()` boxes.
 * Returns null at grid boundaries so callers do not call `preventDefault()` and preserve native scroll.
 */
export function spatialGridStep(boxes: readonly SpatialBox[], from: number, key: SpatialKey): number | null {
  const last = boxes.length - 1;
  const here = boxes[from];
  if (!here || last < 0) return null;
  if (key === 'Home') return from === 0 ? null : 0;
  if (key === 'End') return from === last ? null : last;
  if (key === 'ArrowLeft') return from > 0 ? from - 1 : null;
  if (key === 'ArrowRight') return from < last ? from + 1 : null;

  const down = key === 'ArrowDown';
  const cx = (box: SpatialBox) => box.left + box.width / 2;
  const hereCx = cx(here);
  const tolerance = 2;

  const ahead = boxes
    .map((box, index) => ({ box, index }))
    .filter(({ box, index }) => index !== from && (down ? box.top >= here.bottom - tolerance : box.bottom <= here.top + tolerance));

  if (ahead.length === 0) return null;

  // Prefer candidates whose horizontal extent overlaps the current item's extent.
  const aligned = ahead.filter(({ box }) => box.right > here.left && box.left < here.right);
  const pool = aligned.length > 0 ? aligned : ahead;

  const scored = pool.map(({ box, index }) => {
    const gap = down ? Math.max(0, box.top - here.bottom) : Math.max(0, here.top - box.bottom);
    const perpOffset = Math.abs(cx(box) - hereCx);
    const score = aligned.length > 0 ? gap * 10000 + perpOffset : gap + 2.5 * perpOffset;
    return { index, score };
  });

  scored.sort((a, b) => a.score - b.score);
  return scored[0]?.index ?? null;
}

/** React hook: install roving-tabindex toolbar keyboard navigation ONLY when native `focusgroup` is absent. */
export function useRovingToolbar(barRef: RefObject<HTMLElement | null>, depsKey?: string): void {
  useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    if (typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype) return;

    const getItems = () => [...bar.querySelectorAll<HTMLButtonElement>('button')].filter((b) => !b.hidden);
    const syncInitial = () => {
      const list = getItems();
      if (list.length === 0) return;
      const focused = list.findIndex((b) => b === document.activeElement);
      const pressed = list.findIndex((b) => b.getAttribute('aria-pressed') === 'true');
      const active = focused >= 0 ? focused : pressed >= 0 ? pressed : 0;
      list.forEach((b, i) => {
        b.tabIndex = i === active ? 0 : -1;
      });
    };
    syncInitial();

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLButtonElement | null;
      const list = getItems();
      if (!target || !list.includes(target)) return;
      list.forEach((b) => {
        b.tabIndex = b === target ? 0 : -1;
      });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const list = getItems();
      const target = event.target as HTMLButtonElement | null;
      const index = target ? list.indexOf(target) : -1;
      if (index < 0) return;

      const vertical = bar.getAttribute('aria-orientation') === 'vertical';
      const rtl = typeof getComputedStyle === 'function' && getComputedStyle(bar).direction === 'rtl';
      let next = -1;
      if (vertical) {
        if (event.key === 'ArrowDown') next = (index + 1) % list.length;
        else if (event.key === 'ArrowUp') next = (index - 1 + list.length) % list.length;
      } else {
        if (event.key === 'ArrowRight') next = (index + (rtl ? -1 : 1) + list.length) % list.length;
        else if (event.key === 'ArrowLeft') next = (index + (rtl ? 1 : -1) + list.length) % list.length;
      }
      if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = list.length - 1;
      if (next < 0) return;

      event.preventDefault();
      list.forEach((b, i) => {
        b.tabIndex = i === next ? 0 : -1;
      });
      list[next]?.focus();
    };

    bar.addEventListener('focusin', onFocusIn);
    bar.addEventListener('keydown', onKeyDown);
    return () => {
      bar.removeEventListener('focusin', onFocusIn);
      bar.removeEventListener('keydown', onKeyDown);
    };
  }, [barRef, depsKey]);
}

/** React hook: install outside-click light-dismiss fallback ONLY when `<dialog closedby>` is unsupported. */
export function useDialogLightDismiss(dialogRef: RefObject<HTMLDialogElement | null>, onClose: () => void): void {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) return;

    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        if (typeof dialog.close === 'function') dialog.close();
        else onClose();
      }
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, [dialogRef, onClose]);
}

/** Keep focused element visible below a sticky header inside a scroll container or dialog (WCAG 2.4.11). */
export function ensureFocusUnobscured(target: HTMLElement, stickyHeader: HTMLElement | null, scroller: HTMLElement | null): void {
  if (!stickyHeader || stickyHeader.contains(target)) return;
  const headerBottom = stickyHeader.getBoundingClientRect().bottom;
  if (headerBottom <= 0) return;
  const minTop = headerBottom + 8;
  const rect = target.getBoundingClientRect();
  if (rect.top < minTop) {
    const delta = minTop - rect.top;
    if (scroller) scroller.scrollTop = Math.max(0, scroller.scrollTop - delta);
    else if (typeof window !== 'undefined' && typeof window.scrollBy === 'function') window.scrollBy(0, -delta);
  }
}
