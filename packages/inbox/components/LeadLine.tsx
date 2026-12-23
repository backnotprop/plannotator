import type { InboxListRow } from '@plannotator/core/inbox-types';
import { scheduledOf, ScheduledTile, SuperCount, superOf, SuperTile } from '../scheduled/rowLook';
import { RowAgentTiles, rowScriptOf } from './RowAgents';
import { rowHasBadge } from './RowBadge';
import { leadParts } from './rowLead';
import { RowProjectMark } from './rowMarks';
import { rowAgent, slotSession } from './rowParts';
import { RowSlot } from './RowSlot';

/**
 * Line 1's start in a three-line or phone row (approval "inbox-list-row-v2", 2026-10-30): the agents' tiles, then
 * the project hugging them, as a sidebar row's icon hugs its name. The tiles are a bounded run, so the project always
 * keeps the rest of the line: it never wraps, it ends in "…" (its tooltip shows it whole; not on a phone, where a
 * hover is a first tap). The project is left out in one project's list, which leaves the tiles alone.
 *
 * The project comes first in the DOM and the tiles after it, so a screen reader reads where, then who, as on a wide
 * row (`FromLine`), not every agent's name first; CSS (`.ib-lead > .ib-atiles`, `order: -1`) draws the tiles first.
 */
export function LeadLine({ row, project, filtered, tip = true }: { row: InboxListRow; project: string; filtered: boolean; tip?: boolean }) {
  // What it draws is `leadParts`: anything new drawn here goes there too, or a row could fold it away (`leadEmpty`).
  const { project: withProject } = leadParts(filtered, false);
  return (
    <span className="ib-from ib-lead">
      {withProject && <RowProjectMark row={row} />}
      {(withProject || !!scheduledOf(row) || !!superOf(row)) && <RowSlot row={row} session={slotSession(row)} project={project} tip={tip} />}
      {scheduledOf(row) ? <ScheduledTile /> : superOf(row) ? <><SuperTile row={row} /><SuperCount row={row} /></> : <RowAgentTiles participants={row.participants} agent={rowAgent(row)} lastAgent={row.last_agent} tip={tip} script={rowScriptOf(row, rowAgent(row), project)} card={rowHasBadge(row)} />}
    </span>
  );
}
