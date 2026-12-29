/**
 * The list's finished rows, kept between reads (inbox.ts `listModel`). Most rows are the same from one read to the
 * next, and finishing one (its run words, PRs, tags, nudge, Done) costs more than looking at what it is made from. So
 * each row is kept beside those parts (`from`), compared by identity: a store record is replaced when it changes, never
 * edited. Any part that differs makes the row again.
 *
 * What a row is made from is listed once, where the read gathers it. A part that a finished row shows and `from` leaves
 * out is a stale row: inbox-kept-rows.test.ts compares every kept list with one made from nothing.
 *
 * Holds the rows of the last read of each kind, so at most `MAX_KINDS` lists; a thread no longer listed is forgotten.
 */
import type { InboxListRow } from "@plannotator/core/inbox-types";

const MAX_KINDS = 8;

interface Kept {
  from: readonly unknown[];
  row: InboxListRow;
}

export interface KeptRowsRead {
  row(threadId: string, from: readonly unknown[], make: () => InboxListRow): InboxListRow;
  /** The read is whole: its rows are the ones kept. Without it (it threw), the last read's stay. */
  done(): void;
}

function same(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function createInboxKeptRows() {
  const kinds = new Map<string, ReadonlyMap<string, Kept>>();
  return {
    /** `kind`: what the read asks for that changes how its rows are made. */
    read(kind: string): KeptRowsRead {
      const was = kinds.get(kind);
      const now = new Map<string, Kept>();
      return {
        row(threadId, from, make) {
          const held = was?.get(threadId);
          const one = held && same(held.from, from) ? held : { from, row: Object.freeze(make()) };
          now.set(threadId, one);
          return one.row;
        },
        done() {
          kinds.delete(kind);
          kinds.set(kind, now);
          while (kinds.size > MAX_KINDS) kinds.delete(kinds.keys().next().value!);
        },
      };
    },
    /**
     * A scoped read over a subset of threads of `kind` (e.g. `readCoordinatorList(onlyIds)`). Reuses kept rows from
     * the same `kind` and merges any newly built rows back on `done()` without evicting untouched threads.
     */
    partial(kind: string): KeptRowsRead {
      const was = kinds.get(kind);
      let updated: Map<string, Kept> | null = null;
      return {
        row(threadId, from, make) {
          const held = was?.get(threadId);
          if (held && same(held.from, from)) return held.row;
          const one = { from, row: Object.freeze(make()) };
          (updated ??= new Map()).set(threadId, one);
          return one.row;
        },
        done() {
          if (!updated) {
            if (was) {
              kinds.delete(kind);
              kinds.set(kind, was);
            }
            return;
          }
          const next = new Map(was);
          for (const [id, one] of updated) next.set(id, one);
          kinds.delete(kind);
          kinds.set(kind, next);
          while (kinds.size > MAX_KINDS) kinds.delete(kinds.keys().next().value!);
        },
      };
    },
    /** Every row is made again at the next read (tests). */
    clear: () => kinds.clear(),
  };
}

/** `row` as a machine's own, one object per row, so a kept row stays the same object in the merged list. */
export function createRowsOfMachine() {
  const made = new WeakMap<InboxListRow, InboxListRow & { machine: string }>();
  return (row: InboxListRow, machine: string): InboxListRow & { machine: string } => {
    let own = made.get(row);
    if (own?.machine !== machine) made.set(row, (own = Object.freeze({ ...row, machine })));
    return own;
  };
}
