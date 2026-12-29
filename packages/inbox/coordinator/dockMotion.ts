import { useLayoutEffect, useRef, type RefObject } from 'react';
import { useShellProgress } from '@plannotator/ui/components/shell';

/**
 * The panel beside the coordinator's chat opens and closes as the Inbox sidebar does (the person, 2026-12-20: "Same
 * animations, same for when it opens as well"): the sidebar's own spring on one progress value, the dock's width =
 * its resting width × progress so the chat follows continuously, the content held at the resting width against the
 * right edge, clipped to the open share, its opacity on the same progress. At rest the stylesheet owns the width
 * again (resize, file width, full screen). Returns whether the content is drawn: false only once a close has settled.
 */
export function useDockMotion(open: boolean, dock: RefObject<HTMLElement | null>, inner: RefObject<HTMLElement | null>): boolean {
  const { progress, mounted } = useShellProgress(open);
  const held = useRef(0);
  const gap = useRef(0);
  // The dock's width while it rests open: a close starts from it, even when the same commit leaves full screen.
  const resting = useRef(0);

  const hold = (width: number) => {
    const d = dock.current;
    const i = inner.current;
    if (!d || !i || !width) return;
    held.current = width;
    // The pane gap before the dock closes with it, so a closed panel leaves none.
    gap.current = parseFloat(d.parentElement ? getComputedStyle(d.parentElement).columnGap : '') || 0;
    d.setAttribute('data-co-moving', '');
    i.style.width = `${width}px`;
  };

  const write = (value: number) => {
    const d = dock.current;
    const i = inner.current;
    if (!d) return;
    const p = Math.min(1, Math.max(0, value));
    if (p >= 1) {
      d.removeAttribute('data-co-moving');
      for (const name of ['width', 'margin-inline-start']) d.style.removeProperty(name);
      for (const name of ['width', 'opacity', 'clip-path']) i?.style.removeProperty(name);
      held.current = 0;
      resting.current = d.getBoundingClientRect().width;
      return;
    }
    if (!held.current) {
      // Opening from closed: the resting width is what the stylesheet draws.
      d.style.removeProperty('width');
      hold(d.getBoundingClientRect().width);
    }
    d.style.width = `${held.current * p}px`;
    d.style.marginInlineStart = `${-gap.current * (1 - p)}px`;
    if (i) {
      i.style.opacity = String(p);
      i.style.clipPath = `inset(0 0 0 ${held.current * (1 - p)}px)`;
    }
    if (p <= 0) held.current = 0;
  };
  const writeRef = useRef(write);
  writeRef.current = write;

  useLayoutEffect(() => {
    if (open || held.current || !resting.current) return;
    hold(resting.current);
    if (dock.current) dock.current.style.width = `${resting.current}px`;
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    const d = dock.current;
    if (!d) return;
    const measure = () => {
      if (!d.hasAttribute('data-co-moving') && progress.get() >= 1) resting.current = d.getBoundingClientRect().width;
    };
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    watch?.observe(d);
    writeRef.current(progress.get());
    const stop = progress.on('change', (value) => writeRef.current(value));
    return () => {
      stop();
      watch?.disconnect();
    };
  }, [progress, dock]);

  return mounted;
}
