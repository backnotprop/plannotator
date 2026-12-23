import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { markReconnecting } from '../pageMarks';
import { keyboardFocused } from '../shortcuts/guards';

/**
 * "Reconnecting…" and its Reload (the owner, 2026-11-30, for a phone that came back from the background with a dead
 * connection: "No reload; put a 'Reload' button on the 'Reconnecting…' line instead"). One quiet muted line while the
 * live stream is dead (liveStream.ts), gone with its next frame: under the list, and at the foot of the open thread
 * when no list is beside it (a phone, a stacked window, full screen; thread/ThreadSlot.tsx), as the stale page
 * notice moves there too.
 *
 * Reload is the stale page notice's (app/usePageReload.ts): what the person wrote is saved first, and anything not
 * saved stops it and says so. Never a reload by itself. While it saves (`busy`) it stays focusable (`aria-disabled`,
 * presses ignored), as the notice's does. The line is not live: the live region says "Reconnecting…" (App.tsx).
 *
 * Keyboard focus on Reload as the line goes moves to what the line sat over (`focusAfterLine`), never to the page.
 */
export function ReconnectingLine({ busy, onReload }: { busy: boolean; onReload: () => void }) {
  const words = useId();
  const button = useRef<HTMLButtonElement>(null);
  // A layout effect's cleanup runs while the button is still on the page, so it still knows focus is there.
  useLayoutEffect(() => {
    const el = button.current;
    return () => {
      if (!el || !el.isConnected || document.activeElement !== el || !keyboardFocused(el)) return;
      focusAfterLine(el)?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <p ref={markReconnecting} className="ib-relink" data-inbox-reconnecting="">
      <span id={words}>Reconnecting…</span>
      <button
        ref={button}
        type="button"
        className="ib-relink-go"
        onClick={() => !busy && onReload()}
        aria-disabled={busy || undefined}
        aria-busy={busy || undefined}
        aria-describedby={words}
        data-inbox-reconnect-reload=""
      >
        {busy ? 'Reloading…' : 'Reload'}
      </button>
    </p>
  );
}

/**
 * Where keyboard focus goes when the line goes with it: at a thread's foot, the reply control (the open box's field,
 * else Reply / Edit draft); under the list, the list (its selected row, else the row just above the line).
 */
export function focusAfterLine(el: HTMLElement): HTMLElement | null {
  const foot = el.closest<HTMLElement>('.ib-pfoot');
  if (foot) return foot.querySelector<HTMLElement>('.ib-rbox:not([hidden]) textarea') ?? foot.querySelector<HTMLElement>('[data-reply-button]');
  const list = el.closest('section');
  if (!list) return null;
  const rows = [...list.querySelectorAll<HTMLElement>('button.ib-row, button.ib-nrow[data-thread-id]')];
  return rows.find((row) => row.getAttribute('aria-current') === 'true') ?? rows.at(-1) ?? null;
}

/** How long the line stays once shown, at least: a Reload that flashes up and away under a finger is a hazard. */
export const RECONNECT_LINE_MIN_MS = 1_500;

/**
 * Whether the line shows: at once while the stream is dead (`dead`), and once shown for at least `minMs`, so a stream
 * marked dead and heard again within a frame (liveStream.ts `down`) never blinks it. Its first appearance is never
 * delayed.
 */
export function useReconnectLineShown(dead: boolean, minMs = RECONNECT_LINE_MIN_MS): boolean {
  const [showing, setShowing] = useState(false);
  const [minUp, setMinUp] = useState(false);
  // Adjusted in render (React's "state from the previous render"), so no frame draws the line gone and back.
  if (dead && !showing) {
    setShowing(true);
    setMinUp(false);
  }
  if (!dead && showing && minUp) setShowing(false);
  useEffect(() => {
    if (!showing) return;
    const timer = setTimeout(() => setMinUp(true), minMs);
    return () => clearTimeout(timer);
  }, [showing, minMs]);
  return dead || (showing && !minUp);
}
