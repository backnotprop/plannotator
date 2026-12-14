/** Rows above the Inbox bands. None participate in bulk row actions or the thread list's own counts. */
import type { InboxListProps } from '../components/InboxList';
import { CoordinatorBoundary, CoordinatorInboxPart } from '../coordinator/coordinatorLazy';
import { Icon } from '../icons';
import { awayLine } from '../machines';
import { CuratedLine } from '../super/QuietBand';

export function ListContext(props: Pick<InboxListProps, 'coordinators' | 'onOpen' | 'listFilter' | 'machines' | 'machineScope'>) {
  const { coordinators } = props;
  // Each linked machine that is away, in the list it shows (every machine, or the one the filter shows).
  const awayLines = (props.machines?.linked ?? []).flatMap((machine) => {
    const text = props.machineScope && props.machineScope !== machine.id ? null : awayLine(machine);
    return text ? [{ id: machine.id, text }] : [];
  });
  return (
    <>
      {coordinators && (
        <CoordinatorBoundary retry={CoordinatorInboxPart.retry}>
          <CoordinatorInboxPart.Part live={coordinators} onOpen={props.onOpen} />
        </CoordinatorBoundary>
      )}
      {props.listFilter && <CuratedLine />}
      {awayLines.map((line) => (
        // A linked machine that is away: one quiet line, as a thread's meta line reads (its rows are greyed below).
        <p key={line.id} className="ib-away" data-machine-away={line.id}>
          <Icon name="clock" size={14} />
          {line.text}
        </p>
      ))}
    </>
  );
}
