import type { InboxListFrame } from '@plannotator/core/inbox-list-delta';
import type { ListModel } from '../api';
import { RECORD_LIST_WAIT_MS } from '../app/constants';

/** The list as the event stream brings it (App.tsx's stream effect). */
export function createStreamedList({ shown, has, latest, read, take, draw, gone }: {
  /** The list this window shows, as a frame names it (`asked`). */
  shown: () => string;
  /** Whether the list held has the records up to `seq`. */
  has: (seq: number) => boolean;
  latest: () => ListModel | null;
  read: () => Promise<ListModel | null>;
  take: (frame: InboxListFrame) => ListModel | 'held' | null;
  draw: (given: ListModel) => Promise<ListModel | null>;
  /** The effect that made this has ended. */
  gone: () => boolean;
}) {
  /** The list the stream carried last: the one shown, and the next records' comes the same way. */
  let carried: string | null = null;
  let waits: (() => void)[] = [];
  let lateRead: { at: number; list: Promise<ListModel | null> } | null = null;
  const landed = () => {
    for (const look of waits.splice(0)) look();
  };
  const came = (asked: string) => {
    carried = asked;
    landed();
  };
  /** The list a frame carries, drawn; one that is not taken always reads. `then`: told the list that has the change. */
  const frame = (sent: InboxListFrame, out: Promise<unknown> | null, otherwise: () => void, then?: (list: ListModel) => void): void => {
    if (gone()) return;
    const list = take(sent);
    if (list === 'held') {
      came(sent.asked);
      const held = latest();
      return void (held && then?.(held));
    }
    if (list) return void draw(list).then((next) => {
      came(sent.asked);
      if (next) then?.(next);
    });
    // It may be the very list a read is bringing: looked at once more as that one lands.
    const again = () => frame(sent, null, otherwise, then);
    if (out) return void out.then(again, again);
    otherwise();
  };
  /** The list that has the records up to `seq`, from the stream; null: it does not carry this window's. One that does not come is read. */
  const withRecord = (seq: number): Promise<ListModel | null> | null => {
    const real = seq > 0 && seq < Infinity;
    if (real && has(seq)) return Promise.resolve(latest());
    if (!real || carried !== shown()) return null;
    return new Promise((resolve) => {
      const asked = performance.now();
      const look = () => {
        if (!has(seq)) return void waits.push(look);
        clearTimeout(late);
        resolve(latest());
      };
      const late = setTimeout(() => {
        waits = waits.filter((one) => one !== look);
        if (has(seq)) return resolve(latest());
        carried = null;
        if (gone()) return resolve(null);
        // A send and its record wait side by side: one read for both, when it went out after both began.
        if (!lateRead || lateRead.at < asked) {
          const mine = { at: performance.now(), list: read().finally(() => { if (lateRead === mine) lateRead = null; }) };
          lateRead = mine;
        }
        resolve(lateRead.list);
      }, RECORD_LIST_WAIT_MS);
      look();
    });
  };
  return { frame, withRecord, landed };
}
