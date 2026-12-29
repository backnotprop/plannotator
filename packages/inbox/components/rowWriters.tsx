import type { CSSProperties } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { readOwedInboxAgents } from '../agentsList';
import { scheduledOf, superOf } from '../scheduled/rowLook';
import { labelOf, titledOnly, useSessionLabels, type SessionLabels } from '../sessionLabels';
import { agentName } from '../tags';
import { reads } from '../thread/speaker';
import { rowAgentsOf } from './LeadLine';
import { RowWhoTip } from './RowAgents';
import { rowAgent, titleOf } from './rowParts';
import { useListSessionLabels } from './RowSlot';
import { RowTip } from './RowTip';

/** A row's agents: the last to write first where the row says which it was, then in the order they joined. */
export function writersOf(row: InboxListRow) {
  const one = rowAgent(row);
  const agents = row.participants?.length ? row.participants : one.kind === 'agent' && one.host ? [{ host: one.host, session: one.session ?? '', name: one.name }] : [];
  const last = row.last_agent;
  // An older Inbox says only the host: then the one agent of it.
  const wrote = last?.session ? agents.find((a) => a.session === last.session) : agents.filter((a) => a.host === last?.host).length === 1 ? agents.find((a) => a.host === last?.host) : undefined;
  return wrote ? [wrote, ...agents.filter((a) => a !== wrote)] : agents;
}

/**
 * The names of a row's agents, for after its project's name, "+N" past three; null when none has a name of its own: one
 * that is not its tool's (its logo says that, rowLogos.tsx), its thread's, its project's or a title its host made up.
 */
export function rowWriters(row: InboxListRow, project: string, labels: SessionLabels): string | null {
  const names = writersOf(row).flatMap(({ host, session, name }) => {
    const own = titledOnly(session) ? null : labelOf(labels, session);
    const known = [host ? agentName(host) : null, host || name ? agentName(host, name) : null, titleOf(row), row.subject, project];
    return own && !known.some((said) => reads(own, said)) ? [own] : [];
  });
  const texts = [...new Set(names)];
  if (texts.length === 0) return null;
  return texts.length > 3 ? `${texts.slice(0, 2).join(', ')} +${texts.length - 2}` : texts.join(', ');
}

/** After a row's project: the computer its thread is on, then, on a row that leads with its project's picture, who writes in it. */
export function RowPlace({ row, project, place, pictured, tip }: { row: InboxListRow; project: string; place?: string; pictured: boolean; tip: boolean }) {
  return (
    <>
      {place && <span className="ib-place-name" dir="auto">{place}</span>}
      {pictured && !scheduledOf(row) && !superOf(row) && <RowWriters row={row} project={project} tip={tip} />}
    </>
  );
}

type Props = { row: InboxListRow; project: string; tip: boolean };

function RowWriters(props: Props) {
  const listed = useListSessionLabels();
  return listed ? drawWriters(props, listed) : <OwnRowWriters {...props} />;
}

function OwnRowWriters(props: Props) {
  return drawWriters(props, useSessionLabels());
}

/** Hidden from a screen reader: the row's own words name its agents. Rested on, it opens the project's panel. */
function drawWriters({ row, project, tip }: Props, labels: SessionLabels) {
  const words = rowWriters(row, project, labels);
  if (!words) return null;
  const drawn = <span className="ib-row-who" style={{ '--who': words.length } as CSSProperties} dir="auto" aria-hidden="true" onPointerEnter={tip ? readOwedInboxAgents : undefined}>{words}</span>;
  return tip ? <RowTip side="bottom" align="start" content={<RowWhoTip {...rowAgentsOf(row, project)} />}>{drawn}</RowTip> : drawn;
}
