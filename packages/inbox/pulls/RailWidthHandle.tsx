/**
 * ReviewRail's width (ReviewRail.tsx: a PR's review and this computer's work alike): dragged by its handle between
 * 180 and 480 px, arrowed 16 px at a time, a double click back to 280, and kept in one place for both pages, so the
 * rail is as wide on either as the person last left it. Pages use ReviewRail, not this file.
 */
import { useState } from 'react';

export const RAIL_WIDTH = { key: 'plannotator-inbox-pull-rail-width', initial: 280, min: 180, max: 480 };

function keptWidth(): number {
  try {
    const kept = Number(window.localStorage.getItem(RAIL_WIDTH.key));
    return kept >= RAIL_WIDTH.min && kept <= RAIL_WIDTH.max ? kept : RAIL_WIDTH.initial;
  } catch {
    return RAIL_WIDTH.initial;
  }
}

/** The rail's width and its setter (clamped, rounded, kept). The page sets `--ib-rail-w` from it. */
export function useRailWidth(): [number, (next: number) => void] {
  const [width, setWidth] = useState(keptWidth);
  const dragRail = (next: number) => {
    const clamped = Math.min(RAIL_WIDTH.max, Math.max(RAIL_WIDTH.min, Math.round(next)));
    setWidth(clamped);
    try {
      window.localStorage.setItem(RAIL_WIDTH.key, String(clamped));
    } catch {
      // Storage full or off: this visit only.
    }
  };
  return [width, dragRail];
}

/** The handle on the rail's edge (`.ib-prp-handle`, placed by `--ib-rail-w`). */
export function RailWidthHandle({ width, onWidth }: { width: number; onWidth: (next: number) => void }) {
  return (
    <div
      className="ib-prp-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the file rail"
      aria-valuemin={RAIL_WIDTH.min}
      aria-valuemax={RAIL_WIDTH.max}
      aria-valuenow={width}
      tabIndex={0}
      onDoubleClick={() => onWidth(RAIL_WIDTH.initial)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') onWidth(width - 16);
        if (event.key === 'ArrowRight') onWidth(width + 16);
      }}
      onPointerDown={(event) => {
        const from = event.clientX - width;
        const handle = event.currentTarget;
        handle.setPointerCapture(event.pointerId);
        const moved = (e: PointerEvent) => onWidth(e.clientX - from);
        const up = () => {
          handle.removeEventListener('pointermove', moved);
          handle.removeEventListener('pointerup', up);
        };
        handle.addEventListener('pointermove', moved);
        handle.addEventListener('pointerup', up);
      }}
      data-pull-rail-handle=""
    />
  );
}
