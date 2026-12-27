import { useState, type ReactNode } from 'react';
import type { InboxListGroupId, InboxListRow } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';

/**
 * A group's header: the whole header is the toggle (approval "inbox-list-groups-close"). Its chevron shows at once
 * while the pointer is on the header, as the sidebar's sections do (owner, 2026-11-08: no wait), or while keyboard
 * focus is on it. A touch never shows it, as before. `data-chev` shows it; inbox.css fades it in and out. Its own
 * state, so only this header redraws. `menu`: its right-click menu is open (RowMenu.tsx `bands`), the hover's fill;
 * `keys`: that menu's keys, while the band has one (no `aria-haspopup`: Enter toggles the band, it opens no menu).
 */
export function GroupBand({
  open,
  onToggle,
  menu = false,
  keys,
  children,
}: {
  open: boolean;
  onToggle: (band: HTMLButtonElement) => void;
  menu?: boolean;
  keys?: string;
  children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [focusShown, setFocusShown] = useState(false);
  return (
    <button
      type="button"
      className="ib-band"
      aria-expanded={open}
      data-chev={hovered || focusShown ? '' : undefined}
      data-menu={menu ? '' : undefined}
      aria-keyshortcuts={keys}
      onClick={(event) => onToggle(event.currentTarget)}
      onPointerEnter={(event) => {
        if (event.pointerType === 'touch') return;
        setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
      onFocus={(event) => {
        // Keyboard focus only: a click's focus (or a tap's) shows nothing by itself.
        let keyboard = true;
        try {
          keyboard = event.currentTarget.matches(':focus-visible');
        } catch {
          // No :focus-visible in this engine: count it as keyboard focus.
        }
        if (keyboard) setFocusShown(true);
      }}
      onBlur={() => setFocusShown(false)}
    >
      {children}
      <Icon name="chevR" className="ib-band-chev" />
    </button>
  );
}

/**
 * A closed group with an agent stopped or held up inside (Stopped on you, Holding up work, the Snoozed band): the
 * triangle, so a blocker never hides behind the fold.
 */
export function FoldedBlocker({ rows, group }: { rows: readonly InboxListRow[]; group: InboxListGroupId }) {
  const stopped = rows.some((row) => row.section === 'stopped');
  if (!stopped && !rows.some((row) => row.section === 'holding')) return null;
  const snoozed = group === 'snoozed';
  const words = snoozed
    ? stopped
      ? 'A snoozed thread is stopped on you'
      : 'A snoozed thread is holding up work'
    : stopped
      ? 'A closed thread is stopped on you'
      : 'A closed thread is holding up work';
  return (
    <span className="ib-zband-tri" data-stopped={stopped ? '' : undefined} data-snooze-blocker={snoozed ? '' : undefined} data-folded-blocker="" role="img" aria-label={words}>
      <Icon name="warn" size={14} />
    </span>
  );
}

/** Something new came into a closed group since it was closed: an unread row whose latest agent message or side note came after. */
export function newSince(rows: readonly InboxListRow[], since: number): boolean {
  return rows.some((row) => row.unread && Math.max(Date.parse(row.last_agent_at ?? row.last_at), Date.parse(row.last_note_at ?? '') || 0) > since);
}
