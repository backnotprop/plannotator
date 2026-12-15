/** A single expandable entry for a coordinator's work in the unfiltered Inbox. Pending decisions stay outside the fold. */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useListModel } from '../data/queries/list';
import { gridRows } from '../grid/gridInput';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { titleOf } from '../components/rowParts';
import { gridAskedByCoordinator } from '../grid/gridOn';
import { CoordinatorFace, coordinatorName } from './CoordinatorPresence';
import { CoordinatorMark } from './CoordinatorMark';
import { WorkerGroup } from './CoordinatorList';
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
        {/* The whole row opens and closes the fold; its chevron shows after the count on hover (FoldChev), never on the left. */}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} data-fold-row="">
          <CoordinatorFace chat={coordinator.thread_id} host={null} name={name} size={20} />
          <strong dir="auto">{name}</strong>
          <span className="ib-co-n">{lines.length} {lines.length === 1 ? 'thread' : 'threads'}</span>
          <FoldChev open={open} />
          {waiting > 0 && <span className="ib-co-waiting">{waiting} {waiting === 1 ? 'needs' : 'need'} you</span>}
        </button>
      </div>
      {(open || waiting > 0) && <div className="ib-co-inbox-rows">
        {groups.map(({ group, lines: workers }) => (group === 'needs_you' || open) && (
          <WorkerGroup key={group} group={group} lines={workers} compact>
            {workers.map(({ row, entry, place, id }) => (
              <li key={id}>
                <button type="button" className="ib-co-child" data-co-child={id} onClick={() => onOpen(row)}>
                  <CoordinatorMark mark={place.mark} seed={id} />
                  <strong dir="auto">{titleOf(row)}</strong>
                  <span dir="auto">{place.why ?? entry.status_line?.text}</span>
                </button>
              </li>
            ))}
          </WorkerGroup>
        ))}
      </div>}
    </section>
  );
}

export function CoordinatorInbox({ live, onOpen }: { live: readonly InboxCoordinator[]; onOpen: Open }) {
  useEffect(() => {
    gridAskedByCoordinator(true);
    return () => gridAskedByCoordinator(false);
  }, []);
  return <>{live.map((coordinator) => <Entry key={coordinator.id} coordinator={coordinator} onOpen={onOpen} />)}</>;
}
