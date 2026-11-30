import { useId } from 'react';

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
 */
export function ReconnectingLine({ busy, onReload }: { busy: boolean; onReload: () => void }) {
  const words = useId();
  return (
    <p className="ib-relink" data-inbox-reconnecting="">
      <span id={words}>Reconnecting…</span>
      <button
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
