/**
 * Simple list's strip on top (stoppedTop.ts): the agents stopped on the person, longest wait first, under the
 * group's own band ("Stopped on you" and its count), as the groups draw it; it folds with that group's header. With
 * none it draws nothing at all, so the list starts where it always did.
 */
import type { ReactNode } from 'react';
import { INBOX_SECTIONS, type InboxListGroupId, type InboxListRow } from '@plannotator/core/inbox-types';
import type { FlatRow } from '../listView';
import { formatCount } from '../format';
import { liveCount } from './rowParts';
import { GroupBand } from './GroupBand';
import type { PhoneRowMount } from './phoneRowMount';

const STOPPED = INBOX_SECTIONS.find((section) => section.id === 'stopped')!;

export function StoppedTop({ rows, group, mount, draw }: {
  rows: readonly FlatRow[];
  group: { state: (id: InboxListGroupId) => { open: boolean }; toggle: (id: InboxListGroupId) => void };
  mount: PhoneRowMount;
  draw: (row: InboxListRow, drawn: InboxListGroupId) => ReactNode;
}) {
  if (rows.length === 0) return null;
  const open = group.state(STOPPED.id).open;
  return (
    <div className="ib-group" data-section-id={STOPPED.id} data-stopped-top="" role="group" aria-label={STOPPED.label}>
      <GroupBand
        open={open}
        onToggle={(band) => {
          // Focus in a row of the strip that closes goes to its header, not to the page.
          const active = document.activeElement;
          if (open && active !== band && band.parentElement?.contains(active)) band.focus({ preventScroll: true });
          group.toggle(STOPPED.id);
        }}
      >
        {STOPPED.label} <span className="ib-n">{formatCount(liveCount(rows.map((item) => item.row)))}</span>
      </GroupBand>
      {open && mount.rows('stopped-top', rows, (item) => item.row.thread_id, ({ row, drawn }) => draw(row, drawn))}
    </div>
  );
}
