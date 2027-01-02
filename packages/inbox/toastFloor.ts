import { useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * What the window's toast stays above: an open thread's foot (Reply, Send) and, on a phone, a full-screen file's bar,
 * its captions and its comment card. Each says so itself while it is in the page, so a toast never searches a long
 * thread for them.
 */
const floors = new Set<HTMLElement>();
const heard = new Set<() => void>();
const tell = () => {
  for (const hear of heard) hear();
};

/** A ref callback for one. */
export function toastFloor(el: HTMLElement | null): (() => void) | undefined {
  if (!el) return undefined;
  floors.add(el);
  tell();
  return () => {
    floors.delete(el);
    tell();
  };
}

/** The same for an element that has a ref of its own. */
export function useToastFloor(ref: RefObject<HTMLElement | null>, on = true): void {
  const held = useRef<{ el: HTMLElement; off?: () => void } | null>(null);
  useLayoutEffect(() => {
    const el = on ? ref.current : null;
    if ((held.current?.el ?? null) === el) return;
    held.current?.off?.();
    held.current = el ? { el, off: toastFloor(el) } : null;
  });
  useLayoutEffect(
    () => () => {
      held.current?.off?.();
      held.current = null;
    },
    [],
  );
}

/** Gathered into full screen's corner control: gone for the toast from the moment the mark flips, though the fade takes longer. */
const GATHERED = '[data-tools="tucked"] :is(.ib-fcomp, .ib-fcomp-pillwrap), .ib-fvdock[data-bar="tucked"] .ib-fvbar';
const GAP_PX = 8;

/** Where a part rests, its own transform taken out: a card flying back from the corner is measured where it lands. */
function restingBox(node: HTMLElement): { top: number; bottom: number; left: number; right: number } {
  const box = node.getBoundingClientRect();
  const { transform, transformOrigin } = getComputedStyle(node);
  if (!transform || transform === 'none' || typeof DOMMatrixReadOnly === 'undefined') return box;
  const m = new DOMMatrixReadOnly(transform);
  if (m.m22 <= 0) return box;
  const origin = parseFloat(transformOrigin.split(' ')[1] ?? '') || 0;
  const top = box.top - m.m42 - origin * (1 - m.m22);
  return { top, bottom: top + box.height / m.m22, left: box.left, right: box.right };
}

type Box = ReturnType<typeof restingBox>;
/** A thread's foot at rest is a bare row, in the way only under its buttons (then the toast goes over the row); with the reply open it is, all of it. */
function inTheWay(el: HTMLElement): Box[] {
  const { top, bottom, left, right } = restingBox(el);
  if (!el.classList.contains('ib-pfoot') || el.querySelector('textarea, [contenteditable]')) return [{ top, bottom, left, right }];
  return [...el.querySelectorAll('button, a')].map((button) => button.getBoundingClientRect()).flatMap((b) => (b.width > 0 ? [{ top, bottom, left: b.left, right: b.right }] : []));
}

/**
 * How far above `ground` toasts of this box sit: at `rest`, or just over whatever it would cover there, one over the
 * other, and never past the window's top. `more`: parts asked about besides the ones that said so (a dialog's own buttons).
 */
export function floorOver(toast: Pick<DOMRect, 'left' | 'right' | 'height'>, ground: number, rest: number, more: Iterable<HTMLElement> = []): number {
  const boxes = [...floors, ...more]
    .filter((el) => !el.matches(GATHERED) && !el.closest('[inert]'))
    .flatMap(inTheWay)
    .filter((b) => b.bottom - b.top > 0 && b.right > b.left && b.left < toast.right && b.right > toast.left)
    .sort((a, b) => b.top - a.top);
  let up = rest;
  for (const b of boxes) if (b.top < ground - up && b.bottom > ground - up - toast.height) up = ground - b.top + GAP_PX;
  return Math.round(Math.max(rest, Math.min(up, ground - toast.height - GAP_PX)));
}

/** Runs `measure` whenever a floor comes, goes, changes size or has finished moving. */
export function watchFloors(measure: () => void): () => void {
  let frame = 0;
  const soon = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      measure();
    });
  };
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon);
  const marks = typeof MutationObserver === 'undefined' ? null : new MutationObserver(soon);
  const watch = () => {
    sizes?.disconnect();
    marks?.disconnect();
    for (const el of floors) {
      sizes?.observe(el);
      const tools = el.closest('[data-tools], [data-bar]');
      if (tools) marks?.observe(tools, { attributes: true, attributeFilter: ['data-tools', 'data-bar'] });
    }
    soon();
  };
  const landed = (event: Event) => {
    if (floors.has(event.target as HTMLElement)) soon();
  };
  watch();
  heard.add(watch);
  window.addEventListener('resize', soon);
  window.visualViewport?.addEventListener('resize', soon);
  document.addEventListener('transitionend', landed, true);
  document.addEventListener('transitioncancel', landed, true);
  return () => {
    cancelAnimationFrame(frame);
    sizes?.disconnect();
    marks?.disconnect();
    heard.delete(watch);
    window.removeEventListener('resize', soon);
    window.visualViewport?.removeEventListener('resize', soon);
    document.removeEventListener('transitionend', landed, true);
    document.removeEventListener('transitioncancel', landed, true);
  };
}
