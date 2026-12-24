import type { ListModel } from '../api';
import { RECORD_LIST_WAIT_MS } from '../app/constants';

/** The list that has a record, from the stream: one that does not come in time is read. */
export function createStreamedList({ shown, has, latest, read }: {
  /** The list this window shows, as a frame names it (`asked`). */
  shown: () => string;
  has: (seq: number) => boolean;
  latest: () => ListModel | null;
  /** Null: the window is gone. */
  read: () => Promise<ListModel | null>;
}) {
  /** The list the stream carried last: the one shown, and the next records' comes the same way. */
  let carried: string | null = null;
  let waits: (() => void)[] = [];
  let lateRead: { at: number; list: Promise<ListModel | null> } | null = null;
  const landed = () => {
    for (const look of waits.splice(0)) look();
  };
  return {
    landed,
    came: (asked: string) => {
      carried = asked;
      landed();
    },
    /** The list that has the records up to `seq`; null: the stream does not carry this window's. */
    withRecord: (seq: number): Promise<ListModel | null> | null => {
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
          // A send and its record wait side by side: one read for both, when it went out after both began.
          if (!lateRead || lateRead.at < asked) {
            const mine = { at: performance.now(), list: read().finally(() => { if (lateRead === mine) lateRead = null; }) };
            lateRead = mine;
          }
          resolve(lateRead.list);
        }, RECORD_LIST_WAIT_MS);
        look();
      });
    },
  };
}
