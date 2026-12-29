import type { CSSProperties } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxMarkHost } from '@plannotator/core/agents';
import { scheduledOf, ScheduledTile, SuperCount, superOf, SuperTile } from '../scheduled/rowLook';
import { RowAgents, RowAgentTiles, RowWhoTip, rowScriptOf } from './RowAgents';
import { ProjectName } from './ProjectName';
import { RowTip } from './RowTip';
import { readOwedInboxAgents } from '../agentsList';
import { leadParts } from './rowLead';
import { RowProjectMark } from './rowMarks';
import { RowPicture } from './RowPicture';
import { rowAgent, slotSession } from './rowParts';
import { RowSlot } from './RowSlot';
import { CLOUD_SESSION_HOST } from '../cloud/cloudSessions';

/** Hosts that share one logo are one kind. */
export const kindOf = (host: string) => host.replace(/^cloud-(claude)-session$/, '$1').replace(/^cloud-(?=(claude|hermes|openclaw|muse|devin)$)/, '').replace(/^claude-(code|app)$/, 'claude');

/** A row's agents: the last to write first, then in the order they joined. With only the last writer's host (an older Inbox), or a session not among them, every agent of that kind first. */
export function writersOf(row: InboxListRow) {
  const one = rowAgent(row);
  const agents = row.participants?.length ? row.participants : one.kind === 'agent' && one.host ? [{ host: one.host, session: one.session ?? '', name: one.name ?? row.last_agent?.name }] : [];
  const last = row.last_agent;
  if (!last || agents.length < 2) return agents;
  const kind = (agent: { host: string | null; name?: string | null }) => kindOf(inboxMarkHost(agent.host, undefined, agent.name) ?? '');
  const known = !!last.session && agents.some((agent) => agent.session === last.session);
  const wrote = (agent: (typeof agents)[number]) => (known ? agent.session === last.session : kind(agent) === kind(last));
  return [...agents.filter(wrote), ...agents.filter((agent) => !wrote(agent))];
}

/** The row's agents as its tiles, its words and its panel read them, and the project its panel names. */
export function rowAgentsOf(row: InboxListRow, project: string) {
  const agent = rowAgent(row);
  return { participants: row.participants, agent, lastAgent: row.last_agent, script: rowScriptOf(row, agent, project), project };
}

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
 * `picture`: the project's picture leads instead, and resting on it or on the name says who the agents are.
 */
export function LeadLine({ row, project, filtered, tip = true, picture = false, wide = false }: { row: InboxListRow; project: string; filtered: boolean; tip?: boolean; picture?: boolean; wide?: boolean }) {
  // What it draws is `leadParts`: anything new drawn here goes there too, or a row could fold it away (`leadEmpty`).
  const { project: withProject } = leadParts(filtered, false);
  const own = !!scheduledOf(row) || !!superOf(row);
  const pictured = picture && withProject && !own;
  const agent = rowAgent(row);
  const cloud = agent.kind === 'agent' && agent.host === CLOUD_SESSION_HOST;
  const name = <span className="ib-p" dir="auto"><ProjectName name={project} /></span>;
  const pictureOf = (repo: string | null) => <span className="ib-rwho"><RowPicture row={row} name={repo} /></span>;
  const agents = rowAgentsOf(row, project);
  const lead = (
    <span className={`ib-from ib-lead${pictured ? ' ib-lead-p' : own ? '' : ' ib-lead-t'}`} style={pictured ? ({ '--name': project.length } as CSSProperties) : undefined} onPointerEnter={pictured && tip ? readOwedInboxAgents : undefined}>
      {pictured ? !cloud && pictureOf(null) : withProject && <RowProjectMark row={row} />}
      {pictured && !cloud ? name : (withProject || own) && <RowSlot row={row} session={slotSession(row)} project={project} tip={tip} picture={pictured ? pictureOf : undefined} />}
      {scheduledOf(row) ? <ScheduledTile /> : superOf(row) ? <><SuperTile row={row} /><SuperCount row={row} /></> : wide && !pictured ? <RowAgents {...agents} tip={tip} /> : <RowAgentTiles {...agents} tip={tip && !pictured} {...(pictured && { said: true, participants: row.participants && writersOf(row) })} />}
    </span>
  );
  return pictured && tip ? <RowTip side="bottom" align="start" content={<RowWhoTip {...agents} />}>{lead}</RowTip> : lead;
}
