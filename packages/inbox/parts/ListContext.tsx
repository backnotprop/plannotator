/** Rows above the Inbox bands. None participate in bulk row actions or the thread list's own counts. */
import { HeldRowWho } from '../components/HeldRowWho';
import type { InboxListProps } from '../components/InboxList';
import { Icon } from '../icons';
import { awayLine, type MachinesModel } from '../machines';
import { CuratedLine } from '../super/QuietBand';

/** A linked machine that is away: one quiet line, as a thread's meta line reads (its rows are greyed below). `scope`: the one the filter shows. */
export function AwayLines({ machines, scope }: { machines?: Pick<MachinesModel, 'linked'>; scope?: string | null }) {
  return (machines?.linked ?? []).map((machine) => {
    const text = scope && scope !== machine.id ? null : awayLine(machine);
    return text && (
      <p key={machine.id} className="ib-away" data-machine-away={machine.id}>
        <Icon name="clock" size={14} />
        {text}
      </p>
    );
  });
}

export function ListContext(props: Pick<InboxListProps, 'listFilter' | 'machines' | 'machineScope' | 'phone' | 'sections' | 'archived' | 'projectNames'>) {
  return (
    <>
      {props.listFilter && <CuratedLine />}
      <AwayLines machines={props.machines} scope={props.machineScope} />
      {!props.phone && <HeldRowWho sections={props.sections} archived={props.archived} projectNames={props.projectNames} />}
    </>
  );
}
