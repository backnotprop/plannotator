/**
 * The Inbox's sequence clock: the one number every log line takes its `seq` from.
 *
 * Today one store holds its own counter (`ownSeqClock`), raised by every line it writes or reads back and by
 * its `seq.json` floor. With several Inboxes on one computer (multiple Inboxes, `stores.ts`), every store takes
 * its seq from ONE clock, so a seq is unique on the computer whatever Inbox its line is in: the window's
 * stream, the phone relay, the device door's cursor and the seqs stored inside records stay one ordered number,
 * and a line moved between Inboxes keeps its seq.
 *
 * The clock only goes up. Synchronous on purpose, like the store: a write computes `now() + 1` and writes it in
 * one call, so two stores sharing a clock in one process cannot hand out the same number.
 */
export interface SeqClock {
  /** The highest seq handed out or seen. */
  now(): number;
  /** Raise the clock to at least `seq` (a line written or read back, a floor). Never lowers it. */
  observe(seq: number): void;
}

/** A clock of its own: one store's counter, as every store kept before multiple Inboxes. */
export function ownSeqClock(start = 0): SeqClock {
  let high = start;
  return {
    now: () => high,
    observe(seq) {
      if (seq > high) high = seq;
    },
  };
}
