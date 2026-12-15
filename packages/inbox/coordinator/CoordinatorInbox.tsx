/** A single expandable entry for a coordinator's work in the unfiltered Inbox. Pending decisions stay outside the fold. */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useListModel } from '../data/queries/list';
import { gridRows } from '../grid/gridInput';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { Icon } from '../icons';
import { titleOf } from '../components/rowParts';
import { writeRoute } from '../app/writeRoute';
import { gridAskedByCoordinator } from '../grid/gridOn';
import { CoordinatorFace, coordinatorName } from './CoordinatorPresence';
import { CoordinatorMark } from './CoordinatorMark';
import { useWaitingLine, WorkerGroup } from './CoordinatorList';
import type { CoordinatorLine } from './useCoordinatorLines';
import { useCoordinatorLines } from './useCoordinatorLines';

type Open = (row: InboxListRow) => void;

function Entry({ coordinator, onOpen }: { coordinator: InboxCoordinator; onOpen: Open }) {
  const [open, setOpen] = useState(false);
  const { lines, groups, pending } = useCoordinatorLines(coordinator);
  const list = useListModel(useQueryClient());
  const sections = list?.sections;
  const chat = useMemo(() => sections && gridRows(sections).find((row) => row.thread_id === coordinator.thread_id), [sections, coordinator.thread_id]);
  const name = coordinatorName(coordinator, chat ?? list?.snoozed?.find((row) => row.thread_id === coordinator.thread_id)) || 'Coordinator';
  const waiting = groups.find((group) => group.group === 'needs_you')?.lines.length ?? 0;
  if (pending) return null;
  return (
    <section className="ib-co-inbox" data-co-inbox={coordinator.id} aria-label={name}>
      <div className="ib-co-inbox-head">
        <button type="button" aria-label={`Threads for ${name}`} aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name={open ? 'chevD' : 'chevR'} size={14} />
        </button>
        <button type="button" onClick={() => writeRoute({ page: 'inbox', project: null, thread: coordinator.thread_id })}>
          <CoordinatorFace chat={coordinator.thread_id} host={null} name={name} size={20} />
          <strong dir="auto">{name}</strong>
          <span className="ib-co-n">{lines.length} {lines.length === 1 ? 'thread' : 'threads'}</span>
          {waiting > 0 && <span className="ib-co-waiting">{waiting} {waiting === 1 ? 'needs' : 'need'} you</span>}
        </button>
      </div>
      {(open || waiting > 0) && <div className="ib-co-inbox-rows">
        {groups.map(({ group, lines: workers }) => (group === 'needs_you' || open) && (
          <WorkerGroup key={group} group={group} lines={workers} compact>
            {workers.map((line) => <Child key={line.id} line={line} onOpen={onOpen} />)}
          </WorkerGroup>
        ))}
      </div>}
    </section>
  );
}

/** One folded thread: why it needs the person, else what its agent at rest still waits on, else the coordinator's status. */
function Child({ line: { row, entry, place, id }, onOpen }: { line: CoordinatorLine; onOpen: Open }) {
  const waiting = useWaitingLine(row);
  return (
    <li>
      <button type="button" className="ib-co-child" data-co-child={id} onClick={() => onOpen(row)}>
        <CoordinatorMark mark={place.mark} seed={id} />
        <strong dir="auto">{titleOf(row)}</strong>
        <span dir="auto" data-co-waiting={!place.why && waiting ? '' : undefined}>{place.why ?? waiting ?? entry.status_line?.text}</span>
      </button>
    </li>
  );
}

export function CoordinatorInbox({ live, onOpen }: { live: readonly InboxCoordinator[]; onOpen: Open }) {
  useEffect(() => {
    gridAskedByCoordinator(true);
    return () => gridAskedByCoordinator(false);
  }, []);
  return <>{live.map((coordinator) => <Entry key={coordinator.id} coordinator={coordinator} onOpen={onOpen} />)}</>;
}
