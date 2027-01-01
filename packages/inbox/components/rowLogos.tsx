/** Which tools write in a row's thread, as logos at its end; resting on them says the agents' names. */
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
import { kindOf, rowAgentsOf, writersOf } from './LeadLine';
import { RowWhoTip } from './RowAgents';
import { PointedTip } from './RowTip';

const MOST = 3;
const NO_SESSIONS: ReadonlySet<string> = new Set();

export interface RowTool {
  host: string | null;
  /** Its session, when the person gave that agent a face: drawn in the logo's place. */
  agent: string | null;
  face: AgentFace;
}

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
  return [...tools.values()].slice(0, MOST);
}

/** The last to write at the end, the others behind it (look.css). */
function Logos({ tools }: { tools: readonly RowTool[] }) {
  return tools.map((tool) => <FaceOfMark key={`${tool.host} ${tool.agent}`} host={tool.host} agent={tool.agent} face={tool.face} />).reverse();
}

/**
 * The logos for a row that leads with its project's picture, or null: then its end is as it was. Every other row leads
 * with its agents' icons. Values the same for every row are the list's (rowParts.tsx `ListRows`).
 */
export function useRowLogos({ row, project, on, tip }: { row: InboxListRow; project: string; on: boolean; tip?: 'end' }): ReactElement | null {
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
  return tip ? <PointedTip side="bottom" align={tip} content={<RowWhoTip {...rowAgentsOf(row, project)} />}>{drawn}</PointedTip> : drawn;
}

/** After a row's project: the computer its thread is on. */
export function RowPlace({ place }: { place?: string }) {
  return place ? <span className="ib-place-name" dir="auto">{place}</span> : null;
}
