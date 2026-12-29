/** The one run of rows a view draws, in parts: Priority's ranked threads, then every other that waits on the person. */
import { formatCount } from '../format';
import type { FlatRow, ListSort } from '../listView';

export interface ListPart {
  key: string;
  head: string | null;
  rows: FlatRow[];
}

export function listParts(rows: FlatRow[], sort: ListSort | undefined): ListPart[] {
  const waiting = sort?.waiting;
  if (!waiting) return [{ key: 'list', head: null, rows }];
  return [
    { key: 'priority', head: null, rows: rows.filter(({ row }) => waiting(row) === null) },
    { key: 'waiting', head: 'Waiting on you', rows: rows.filter(({ row }) => waiting(row) === 'waiting') },
    { key: 'waiting-old', head: 'Waiting more than two weeks', rows: rows.filter(({ row }) => waiting(row) === 'old') },
  ].filter((part) => part.rows.length > 0);
}

export const PartHead = ({ part }: { part: ListPart }) =>
  part.head && (
    <div className="ib-band ib-part-h" role="heading" aria-level={3} data-list-part={part.key}>
      {part.head} <span className="ib-n">{formatCount(part.rows.length)}</span>
    </div>
  );
