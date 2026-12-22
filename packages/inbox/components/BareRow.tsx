/** A list row that failed to draw: its title alone, which still opens the thread. It reads as little of the row as it can. */
import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { ListRowProps } from './listRowProps';

export function BareRow({ row, shape, selected, onOpen }: { row: InboxListRow; shape: ListRowProps['shape']; selected: boolean; onOpen: (row: InboxListRow) => void }) {
  const title = [row.thread_name, row.subject].find((one) => typeof one === 'string' && one.trim() !== '') ?? 'Untitled thread';
  const wide = shape === 'wide';
  return (
    <button
      type="button"
      className={`${wide ? 'ib-row' : shape === 'narrow' ? 'ib-nrow' : 'ib-mrow'}${row.unread ? ' ib-u' : ''}${selected ? ' ib-sel' : ''}`}
      aria-current={selected ? 'true' : undefined}
      data-thread-id={row.thread_id}
      data-bare-row=""
      onClick={() => onOpen(row)}
    >
      {wide ? (
        <>
          <span className="ib-from" />
          <span className="ib-subj"><span className="ib-title">{title}</span></span>
        </>
      ) : shape === 'narrow' ? (
        <div className="ib-l2"><span className="ib-title">{title}</span></div>
      ) : (
        <span className="ib-m2">{title}</span>
      )}
    </button>
  );
}
