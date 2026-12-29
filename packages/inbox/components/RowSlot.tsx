/** Same `.ib-p` element the project always used, so a name never changes a row's height. */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { rowSlot, type SlotNames } from '../rowSlot';
import { labelOf, useSessionLabels, type SessionLabels } from '../sessionLabels';
import { useSessionTitles } from '../sessionTitles';
import { projectKey, useRowSessions, type RowSessions } from '../severalSessions';
import { ProjectName } from './ProjectName';
import { RowTip } from './RowTip';
import { scheduledOf } from '../scheduled/rowLook';
import { agentNamesNow, givenName } from '../agents/agentNames';
import { cloudSessionSlot } from '../cloud/cloudSessions';
import { superOf } from '../super/rowLook';

interface SlotSources {
  labels: SessionLabels;
  titles: SessionLabels;
  sessions: RowSessions;
}

/**
 * The names every row's slot reads, read once for a whole list (`ListRows`, rowParts.tsx). A list mounts every row
 * of its open groups (about 2,200 on a large Inbox): three store subscriptions in each row's slot were 12 closures
 * and three listeners per row, all for the same three values.
 */
const RowSlotSources = createContext<SlotSources | null>(null);

/** The session labels alone, for the rows' agent tiles (RowAgents.tsx): they draw again when a label changes, not a title. */
const ListSessionLabels = createContext<SessionLabels | null>(null);

/** The labels the list read for its rows; null outside a list (the caller reads them itself). */
export function useListSessionLabels(): SessionLabels | null {
  return useContext(ListSessionLabels);
}

export function RowSlotNames({ children }: { children: ReactNode }) {
  const labels = useSessionLabels();
  const titles = useSessionTitles();
  const sessions = useRowSessions();
  const sources = useMemo(() => ({ labels, titles, sessions }), [labels, titles, sessions]);
  return (
    <RowSlotSources.Provider value={sources}>
      <ListSessionLabels.Provider value={labels}>{children}</ListSessionLabels.Provider>
    </RowSlotSources.Provider>
  );
}

type RowSlotProps = { row: InboxListRow; session: string | null; project: string; tip?: boolean; /** Draws the picture before the name, for the repository of a cloud session or the row's project (null); then any other row's name is its project alone. */ picture?: (repo: string | null) => ReactNode };

export function RowSlot(props: RowSlotProps) {
  const sources = useContext(RowSlotSources);
  return sources ? drawRowSlot(props, sources) : <OwnRowSlot {...props} />;
}

/** A row drawn outside a list (a settings preview, an intro): it reads the names itself. */
function OwnRowSlot(props: RowSlotProps) {
  const labels = useSessionLabels();
  const titles = useSessionTitles();
  const sessions = useRowSessions();
  return drawRowSlot(props, { labels, titles, sessions });
}

function drawRowSlot({ row, session, project, tip = true, picture }: RowSlotProps, { labels, titles, sessions }: SlotSources) {
  const key = projectKey(row.machine, row.project.id);
  const agents = sessions.agents.get(key) ?? [];
  // A conversation that went on under a new id: its rows are named as it is now.
  const now = session ? (sessions.heirs.get(`${row.machine ?? ''}|${session}`) ?? session) : null;
  const namesOf = (id: string): SlotNames => ({
    label: labelOf(labels, id) ?? agents.find((agent) => agent.session === id)?.label ?? null,
    title: labelOf(titles, id),
  });
  const own = now ? namesOf(now) : {};
  const names = now && now !== session && !own.label && !own.title ? namesOf(session!) : own;
  // A routine's row (scheduled/rowLook.tsx): its name is the sender, where the project sits.
  // A super thread's row (super/rowLook.tsx), the same way: its name is the sender.
  const sender = scheduledOf(row)?.name ?? superOf(row)?.name;
  if (sender) {
    const name = (
      <span className="ib-p" dir="auto" {...(superOf(row) ? { 'data-super-sender': '' } : { 'data-scheduled-sender': '' })}>
        {sender}
      </span>
    );
    return tip ? (
      <RowTip content={sender} cut>
        {name}
      </RowTip>
    ) : (
      name
    );
  }
  const slot = rowSlot({ project, session: now, names, several: sessions.several.has(key), peers: agents.map((agent) => ({ session: agent.session, ...namesOf(agent.session) })) });
  const agent = now ? agents.find((a) => a.session === now) : undefined;
  const cloud = cloudSessionSlot(agent, agent ? givenName(agentNamesNow(), agent.id, agent.session) : null, row.subject);
  if (cloud) {
    const drawn = (
      <span className="ib-p ib-cloudslot" dir="auto" data-session-slot="" data-cloud-slot="">
        {cloud.name && <span className="ib-cloudslot-n">{cloud.name}</span>}
        {cloud.repo && <span className="ib-cloudslot-r"><ProjectName name={cloud.repo} /></span>}
      </span>
    );
    if (picture) return <>{picture(cloud.repo)}{drawn}</>;
    return tip ? <RowTip content={[cloud.name, cloud.repo, agent!.cloud_session!.branch].filter(Boolean).join(' · ')}>{drawn}</RowTip> : drawn;
  }
  if (picture) return <>{picture(null)}<span className="ib-p" dir="auto"><ProjectName name={project} /></span></>;
  const text = (
    <span className="ib-p" dir="auto" {...(slot.kind === 'name' ? { 'data-session-slot': '' } : {})}>
      {slot.kind === 'name' && !slot.path ? slot.text : <ProjectName name={slot.text} />}
    </span>
  );
  if (!tip) return text;
  return slot.kind === 'name' ? (
    <RowTip content={slot.tip}>{text}</RowTip>
  ) : (
    <RowTip content={slot.text} cut>
      {text}
    </RowTip>
  );
}
