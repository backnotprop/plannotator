import { useLayoutEffect, useRef, useState } from 'react';

/**
 * Whether an element is narrower than `min`, read before paint and on every
 * resize: a screen picks its narrow layout from its own width, not the
 * window's (the list beside a thread). Unmeasured (no layout, no
 * ResizeObserver) reads as `unmeasured`. `drawn` is false while the element
 * is not in the DOM yet (a screen still loading draws something else): it is
 * measured once it turns true.
 *
 * Crossing `min` swaps every row element for the other shape, which would
 * drop keyboard focus: the row that held it (`[data-thread-id]`) is noted
 * just before the swap and focused again (without scrolling) once the new
 * rows are in the DOM.
 */
export function useNarrowerThan<T extends HTMLElement = HTMLElement>(min: number, unmeasured: boolean, drawn = true, beforeChange?: () => void) {
  const ref = useRef<T>(null);
  const [narrower, setNarrower] = useState(unmeasured);
  const current = useRef(unmeasured);
  const focused = useRef<{ attr: string; id: string } | null>(null);
  const change = (next: boolean) => {
    const el = ref.current;
    const active = document.activeElement;
    focused.current = null;
    if (el && active instanceof HTMLElement && el.contains(active)) {
      for (const attr of ROW_ATTRS) {
        const id = active.closest(`[${attr}]`)?.getAttribute(attr);
        if (id) {
          focused.current = { attr, id };
          break;
        }
      }
    }
    beforeChange?.();
    setNarrower(next);
  };
  // The width last read with each value of `unmeasured`. Going back to one
  // (Back beside a thread) renders its answer in the same commit, so the rows
  // change once, not after a forced layout of the old ones at the new width.
  // The read before paint corrects it if the window changed meanwhile. Not
  // while focus is elsewhere: removing it (the pane Back closes) forces a
  // style pass mid-commit, and the new rows would be styled twice.
  const widths = useRef(new Map<boolean, number>());
  const [mode, setMode] = useState(unmeasured);
  if (mode !== unmeasured) {
    setMode(unmeasured);
    const width = widths.current.get(unmeasured);
    const active = typeof document === 'undefined' ? null : document.activeElement;
    const focusHere = !active || active === document.body || !!ref.current?.contains(active);
    if (drawn && focusHere && width !== undefined && (width < min) !== narrower) change(width < min);
  }
  useLayoutEffect(() => {
    current.current = narrower;
  }, [narrower]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !drawn) return;
    const read = (width: number) => {
      if (width > 0) widths.current.set(unmeasured, width);
      const next = width > 0 ? width < min : unmeasured;
      if (next === current.current) return;
      current.current = next;
      change(next);
    };
    read(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    // The border box, as getBoundingClientRect reads it: contentRect leaves out
    // the column's 1px border, so a 900px column would read 899 here.
    const observer = new ResizeObserver((entries) => read(entries[0]?.borderBoxSize?.[0]?.inlineSize ?? el.getBoundingClientRect().width));
    observer.observe(el);
    return () => observer.disconnect();
  }, [min, unmeasured, drawn, beforeChange]);
  useLayoutEffect(() => {
    const target = focused.current;
    focused.current = null;
    if (!target || !ref.current) return;
    const row = [...ref.current.querySelectorAll<HTMLElement>(`[${target.attr}]`)].find((r) => r.getAttribute(target.attr) === target.id);
    row?.focus({ preventScroll: true });
  }, [narrower]);
  return [ref, narrower] as const;
}

/** The attributes that name a row whose focus a layout swap keeps. */
const ROW_ATTRS = ['data-thread-id'];
