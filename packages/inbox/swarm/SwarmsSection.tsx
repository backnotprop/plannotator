/**
 * The sidebar's Swarms section, between Coordinators and Agents (docs/agent-guides/inbox-swarm.md "Sidebar"): one row
 * per thread in the list that has a swarm (`row.swarm`, a linked computer's too), newest thread first. Read from the
 * rows the sidebar already has; nothing is asked of the server.
 */
import { useMemo, type ReactNode } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { pinnedLabel } from '../pins';
import { SwarmGlyph } from './SwarmBadge';

export function swarmRows(rows: readonly InboxListRow[]): InboxListRow[] {
  return rows.filter((row) => row.swarm === true).sort((a, b) => b.created_at.localeCompare(a.created_at) || a.thread_id.localeCompare(b.thread_id));
}

export function useSwarmRows(rows: readonly InboxListRow[] | undefined, on: boolean): readonly InboxListRow[] {
  return useMemo(() => (on && rows ? swarmRows(rows) : []), [on, rows]);
}

export function SwarmsSection({ rows, current, closed, header, labelId, bodyId, onOpen }: {
  rows: readonly InboxListRow[];
  current: string | null;
  closed: boolean;
  header: ReactNode;
  labelId: string;
  bodyId: string;
  onOpen: (row: InboxListRow) => void;
}) {
  return (
    <div className="ib-sheet-sec" data-swarms-section="" data-closed={closed ? '' : undefined}>
      <div className="ib-secrow">{header}</div>
      <div role="group" id={bodyId} aria-labelledby={labelId}>
        {!closed &&
          rows.map((row) => {
            const on = row.thread_id === current;
            return (
              <button key={row.thread_id} type="button" className={`ib-nav ib-sw-nav${on ? ' ib-on' : ''}`} aria-current={on ? 'page' : undefined} data-swarm-nav={row.thread_id} onClick={() => onOpen(row)}>
                <SwarmGlyph size={18} />
                <span className="ib-sw-navname" dir="auto">
                  {pinnedLabel(row)}
                </span>
              </button>
            );
          })}
      </div>
    </div>
  );
}
