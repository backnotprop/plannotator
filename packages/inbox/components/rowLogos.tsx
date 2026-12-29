/** Which tools write in a row's thread, as logos at its end (rowWriters.tsx says the agents' own names). */
import type { ReactElement } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxMarkHost } from '@plannotator/core/agents';
import { hostHasMark } from '@plannotator/ui/components/inbox-thread/icons';
import { agentFaceOf } from '../agents/agentFaces';
import type { AgentFace } from '../agents/faceChoices';
import { useListAgentFaces } from '../agents/listFaces';
import { listedMarkHost, useListOhMyPi } from '../agents/ohMyPiMark';
import { readOwedInboxAgents } from '../agentsList';
import { FaceOfMark } from '../icons';
import { useGivenRowMarks } from '../letterMarks';
import { scheduledOf, superOf } from '../scheduled/rowLook';
import { agentName, namesList } from '../tags';
import { rowAgentsOf } from './LeadLine';
import { RowWhoTip } from './RowAgents';
import { PointedTip } from './RowTip';
import { writersOf } from './rowWriters';

const MOST = 3;
const NO_SESSIONS: ReadonlySet<string> = new Set();

export interface RowTool {
  host: string | null;
  /** Its session, when the person gave that agent a face: drawn in the logo's place. */
  agent: string | null;
  face: AgentFace;
}

/** Hosts that share one logo are one kind. */
const kindOf = (host: string) => host.replace(/^cloud-(?=(claude|hermes|openclaw|muse|devin)$)/, '').replace(/^claude-(code|app)$/, 'claude');

/** Each kind of agent in the row once, the last to write first; a script, or a tool with no logo, has none. */
export function rowTools(row: InboxListRow, ohMyPi: ReadonlySet<string> = NO_SESSIONS, faceOf: (session: string) => AgentFace = agentFaceOf): RowTool[] {
  const tools = new Map<string, RowTool>();
  for (const { host, session, name } of writersOf(row)) {
    const mark = listedMarkHost(ohMyPi, inboxMarkHost(host, undefined, name), session) ?? null;
    const kept = session ? faceOf(session) : 'agent';
    const face = kept === 'mark' ? 'agent' : kept;
    if (face === 'agent' && !hostHasMark(mark)) continue;
    const kind = kindOf(mark ?? '');
    if (!tools.has(kind)) tools.set(kind, { host: mark, agent: face === 'agent' ? null : session, face });
  }
  // An older Inbox says only the last writer's host, which may be several of the row's agents.
  const last = row.last_agent?.host ? kindOf(inboxMarkHost(row.last_agent.host, undefined, row.last_agent.name)) : null;
  const first = last === null ? undefined : tools.get(last);
  const all = [...tools.values()];
  return (first && !row.last_agent?.session ? [first, ...all.filter((t) => t !== first)] : all).slice(0, MOST);
}

/** How several stand together: side by side. */
function Logos({ tools }: { tools: readonly RowTool[] }) {
  return tools.map((tool) => <FaceOfMark key={`${tool.host} ${tool.agent}`} host={tool.host} agent={tool.agent} face={tool.face} />);
}

/**
 * The logos for a row that leads with its project's picture, or null: then its end is as it was. Every other row leads
 * with its agents' icons. Values the same for every row are the list's (rowParts.tsx `ListRows`).
 */
export function useRowLogos({ row, project, on, tip }: { row: InboxListRow; project: string; on: boolean; tip: boolean }): ReactElement | null {
  const ohMyPi = useListOhMyPi() ?? undefined;
  useListAgentFaces();
  const hidden = useGivenRowMarks()?.hideAgents;
  if (!on || hidden) return null;
  const tools = rowTools(row, ohMyPi);
  if (tools.length === 0) return null;
  // Every other row says its agents beside its project's name.
  const unsaid = scheduledOf(row) || superOf(row);
  const said = unsaid ? { role: 'img', 'aria-label': namesList(tools.map((t) => agentName(t.host))) } : { 'aria-hidden': true };
  const drawn = (
    <span className="ib-row-logos" data-row-logos={tools.length} onPointerEnter={tip ? readOwedInboxAgents : undefined} {...said}>
      <Logos tools={tools} />
    </span>
  );
  return tip ? <PointedTip side="bottom" align="end" content={<RowWhoTip {...rowAgentsOf(row, project)} />}>{drawn}</PointedTip> : drawn;
}
