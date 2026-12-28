import type { InboxListRow } from '@plannotator/core/inbox-types';
import { scheduledOf, ScheduledTile, SuperCount, superOf, SuperTile } from '../scheduled/rowLook';
import { RowAgents, RowAgentTiles, RowWho, rowScriptOf } from './RowAgents';
import { ProjectName } from './ProjectName';
import { RowTip } from './RowTip';
import { leadParts } from './rowLead';
import { RowProjectMark } from './rowMarks';
import { RowPicture } from './RowPicture';
import { rowAgent, slotSession } from './rowParts';
import { RowSlot } from './RowSlot';
import { CLOUD_SESSION_HOST } from '../cloud/cloudSessions';

/**
 * Line 1's start in a three-line or phone row (approval "inbox-list-row-v2", 2026-10-30): the agents' tiles, then
 * the project hugging them, as a sidebar row's icon hugs its name. The tiles are a bounded run, so the project always
 * keeps the rest of the line: it never wraps, it ends in "…" (its tooltip shows it whole; not on a phone, where a
 * hover is a first tap). The project is left out in one project's list, which leaves the tiles alone.
 *
 * The project comes first in the DOM and the tiles after it, so a screen reader reads where, then who, not every agent's name first; CSS (`.ib-lead > .ib-atiles`, `order: -1`) draws the tiles first.
 *
 * `wide`: a one-line row has room for a third agent's tile.
 *
 * `picture`: the project's picture leads instead, and resting on it says who the agents are.
 */
export function LeadLine({ row, project, filtered, tip = true, picture = false, wide = false }: { row: InboxListRow; project: string; filtered: boolean; tip?: boolean; picture?: boolean; wide?: boolean }) {
  // What it draws is `leadParts`: anything new drawn here goes there too, or a row could fold it away (`leadEmpty`).
  const { project: withProject } = leadParts(filtered, false);
  const own = !!scheduledOf(row) || !!superOf(row);
  const pictured = picture && withProject && !own;
  const agent = rowAgent(row);
  const cloud = agent.kind === 'agent' && agent.host === CLOUD_SESSION_HOST;
  const name = <span className="ib-p" dir="auto"><ProjectName name={project} /></span>;
  const agents = { participants: row.participants, agent: rowAgent(row), lastAgent: row.last_agent, script: rowScriptOf(row, rowAgent(row), project) };
  return (
    <span className={`ib-from ib-lead${pictured ? ' ib-lead-p' : own ? '' : ' ib-lead-t'}`}>
      {pictured && (
        <RowWho {...agents} tip={tip}>
          <RowPicture row={row} />
        </RowWho>
      )}
      {withProject && !pictured && <RowProjectMark row={row} />}
      {pictured && !cloud ? (tip ? <RowTip content={project} cut>{name}</RowTip> : name) : (withProject || own) && <RowSlot row={row} session={slotSession(row)} project={project} tip={tip} pictured={pictured} />}
      {scheduledOf(row) ? <ScheduledTile /> : superOf(row) ? <><SuperTile row={row} /><SuperCount row={row} /></> : wide && !pictured ? <RowAgents {...agents} tip={tip} /> : <RowAgentTiles {...agents} tip={tip} said={pictured} />}
    </span>
  );
}
