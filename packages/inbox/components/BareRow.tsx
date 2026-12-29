/**
 * A list row that failed to draw: its title alone, which still opens the thread. It reads as little of the row as it
 * can, and carries what the list finds and marks a row by: the row menu's wrapper, the picked mark, the keys.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { debugNote } from '../debugLog';
import { notePressPointer, pressRow } from '../starPress';
import type { ListRowProps } from './listRowProps';
import { PickBox, PickMark } from './PickBar';

export function BareRow({ row, shape, selected, away, lit, menu, keys, picking = false, picked = false, onPick, onOpen, error, focusWasIn }: ListRowProps & { error: unknown; focusWasIn: () => boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const title = [row.thread_name, row.subject].find((one) => typeof one === 'string' && one.trim() !== '') ?? 'Untitled thread';
  const wide = shape === 'wide', phone = shape === 'phone' || shape === 'phone-line';
  const id = row.thread_id;

  useEffect(() => {
    // The fields the error names, never its words: those can quote what the row holds.
    const words = error instanceof Error ? error.message : '';
    debugNote('row_bare', { thread: id, error: error instanceof Error ? error.name : typeof error, fields: Object.keys(row).filter((field) => new RegExp(`\\b${field}\\b`).test(words)) });
    // Once for each time the row turned bare.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The keyboard stays on the row as it turns bare, and as it draws again.
  useLayoutEffect(() => {
    const mine = button.current;
    if (focusWasIn()) mine?.focus({ preventScroll: true });
    const list = mine?.closest('.ib-lbody');
    return () => {
      if (document.activeElement !== mine) return;
      queueMicrotask(() => {
        if (document.activeElement === document.body) list?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const drawn = (
    <button
      ref={button}
      type="button"
      className={`${wide ? 'ib-row' : shape === 'narrow' ? 'ib-nrow' : 'ib-mrow'}${row.unread ? ' ib-u' : ''}${selected ? ' ib-sel' : ''}${picked ? ' ib-picked' : ''}`}
      aria-pressed={picking ? picked : undefined}
      aria-current={selected ? 'true' : undefined}
      aria-keyshortcuts={keys}
      data-thread-id={id}
      data-bare-row=""
      data-away={away ? '' : undefined}
      data-lit={lit ? '' : undefined}
      data-menu={phone && menu ? '' : undefined}
      onPointerDown={notePressPointer}
      onClick={(event) => pressRow(event, id, () => onOpen(row))}
    >
      {phone && picking && <PickMark on={picked} />}
      {wide ? (
        <>
          <span className="ib-w-proj" />
          <span className="ib-w-head"><span className="ib-title">{title}</span></span>
        </>
      ) : shape === 'narrow' ? (
        <div className="ib-l2"><span className="ib-title">{title}</span></div>
      ) : (
        <span className="ib-m2">{title}</span>
      )}
    </button>
  );
  if (phone) return drawn;
  return (
    <div className="ib-rw" data-row={id} data-menu={menu ? '' : undefined}>
      {picking && onPick && <PickBox row state={picked ? 'all' : 'none'} label={`Select ${title}`} onPick={(event) => onPick(row, event)} />}
      {drawn}
    </div>
  );
}
