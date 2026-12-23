/**
 * The window's list reads (#2593), behind `inboxApi.list()`.
 *
 * Only what changed: every read names the list this window holds
 * (`since=<list_version>`), and an answer with `delta` carries only the rows
 * that changed since; `applyInboxListDelta` (core) puts them together with
 * that list into the model a full read gives. The first read, one after a
 * restart of the Inbox, and one the server cannot answer as a change get the
 * whole list. A change that does not fit the list it names (it never should)
 * is dropped and the whole list read instead.
 *
 * Calls in the same tick share one read: a burst of events (a message, its
 * question, a delivery, a draft) is one read, not one each. A call while a
 * read is out starts its own, as before: the one out may predate what the
 * caller just did, and a slow answer never holds a newer one back (the window
 * keeps the newest by cursor, and of two with the same cursor the one whose
 * read started later, `listReadOrder`: a pin or a deletion moves no cursor). Each answer is put together with the list it
 * was asked against, so two reads out at once land right in either order.
 *
 * A frame of the event stream can carry the change itself (`take`). Both write through here, and of two lists of one
 * kind the one the server made later wins: a read that lands after a newer frame gives the list held.
 */

import { applyInboxListDelta, inboxListVersionOf, type InboxListDelta, type InboxListDeltaModel, type InboxListFrame } from '@plannotator/core/inbox-list-delta';
import { readableList } from './listReadable';

/** What a list read answers: the whole model, or (`delta`) the model without its rows and what changed. */
export type ListReadAnswer<M> = M | (Omit<M, keyof InboxListDeltaModel> & { delta: InboxListDelta });

export interface ListReader<M> {
  /** The list as it is now: a read that starts after this call (shared with the other calls of this tick). */
  read: () => Promise<M>;
  /**
   * The list on a frame: the model it makes; `held` when the list held is as new; null when it does not fit (a frame
   * was missed, another run's or kind's list, too big to carry): the caller reads once.
   */
  take: (frame: InboxListFrame) => M | 'held' | null;
  /** The read out now, or null: a frame that does not fit may name the list it is bringing. */
  out: () => Promise<M> | null;
  /** Forget the lists held: the next read is a whole one, and a read already out keeps nothing when it lands. */
  reset: () => void;
}

/**
 * Grid (approval "inbox-agent-grid"): the reads ask for Grid's fields (`grid=1`) only while Grid is on and its page
 * shows (grid/gridOn.ts). Otherwise the list is the one it was before Grid, byte for byte.
 */
let gridAsked = false;
export const setListGrid = (on: boolean): void => {
  gridAsked = on;
};
export const listGridAsked = (): boolean => gridAsked;

/**
 * A list read with nothing arriving for this long fails (api.ts `getWithin`): a held connection (a phone back from
 * sleep over the tailnet, a proxy that keeps a dead socket) never answers, and a refresh waiting on it would swallow
 * every pull to refresh and Inbox click after it (App.tsx `refreshInbox` waits for the read it started).
 */
export const LIST_READ_MS = 12_000;

/** Lists kept to put a change together with: the newest few, for reads that were out at once. */
const KEPT_LISTS = 4;

/** When each list read started, by the list it gave: the later number started later. */
const readOrder = new WeakMap<object, number>();
let reads = 0;
/** The place of the read that gave this list among the window's reads; 0 for a list no read gave as it is. */
export const listReadOrder = (list: object | null | undefined): number => (list ? (readOrder.get(list) ?? 0) : 0);

export function createListReader<M extends InboxListDeltaModel & { list_version?: string }>(fetchList: (since: string) => Promise<ListReadAnswer<M>>): ListReader<M> {
  /** Lists by version, oldest first. */
  const kept = new Map<string, M>();
  /** The version the next read names: the list of the latest read to start that has landed. */
  let held: { version: string; started: number } | null = null;
  let started = 0;
  /** The read this tick's calls join: not started yet. */
  let next: Promise<M> | null = null;
  /**
   * Raised by `reset`: a read asked for before it still answers its caller but keeps nothing, so a read out across a
   * reset (a window taken off with its read still out) never becomes the list the next read is put together with.
   */
  let era = 0;

  const keep = (version: string, model: M) => {
    kept.delete(version);
    kept.set(version, model);
    while (kept.size > KEPT_LISTS) kept.delete(kept.keys().next().value!);
  };

  /** The list as the window draws it: the same object for the same list, so its place among the reads stays with it. */
  const drawn = new WeakMap<object, M>();
  const shown = (asGiven: M): M => {
    let model = drawn.get(asGiven);
    if (!model) drawn.set(asGiven, (model = readableList(asGiven)));
    return model;
  };

  /** `version` against the list held: how much later the server made it; null: not two of one run and kind. */
  const after = (version: string | undefined): number | null => {
    const theirs = inboxListVersionOf(version);
    const mine = inboxListVersionOf(held?.version);
    return theirs && mine && theirs.run === mine.run && theirs.kind === mine.kind ? theirs.n - mine.n : null;
  };

  const once = async (asked: number): Promise<M> => {
    const mine = ++started;
    let order = ++reads;
    const answer = await fetchList(held?.version ?? '');
    const current = asked === era;
    let model: M | null;
    if ('delta' in answer && answer.delta) {
      const base = kept.get(answer.delta.since);
      model = base ? applyInboxListDelta<M>(base, answer) : null;
      if (!model) {
        if (!current) throw new Error('The list read was out across a reset.');
        kept.clear();
        held = null;
        return once(asked);
      }
    } else model = answer as M;
    const newer = current ? after(model.list_version) : null;
    const newest = newer !== null && newer < 0 ? kept.get(held!.version) : undefined;
    if (newest) return shown(newest);
    // Made after the frames taken while it was out: the newest list, though it was asked for before them.
    if (newer !== null && newer > 0) order = ++reads;
    // Kept as the server gave it: a change is put together with every row the server counts, a left out one too.
    const asGiven = model;
    model = shown(asGiven);
    readOrder.set(model, order);
    if (current && typeof model.list_version === 'string') {
      keep(model.list_version, asGiven);
      if (!held || (newer === null ? mine > held.started : newer > 0)) held = { version: model.list_version, started: mine };
    }
    return model;
  };

  let out: Promise<M> | null = null;
  const read = (): Promise<M> => {
    if (next) return next;
    const asked = era;
    // A macrotask later, so every call of this tick joins it.
    const mine: Promise<M> = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
      if (next === mine) next = null;
      return once(asked);
    });
    next = mine;
    out = mine;
    const done = () => {
      if (out === mine) out = null;
    };
    void mine.then(done, done);
    return mine;
  };

  const take = (frame: InboxListFrame): M | 'held' | null => {
    const newer = after(frame.list_version);
    if (newer === null) return null;
    if (newer <= 0) return 'held';
    const base = kept.get(held!.version);
    if (!frame.delta || !base || after(frame.delta.since)! > 0) return null;
    const asGiven = applyInboxListDelta<M>(base, frame as Parameters<typeof applyInboxListDelta<M>>[1]);
    if (!asGiven) return null;
    keep(frame.list_version, asGiven);
    held = { version: frame.list_version, started: ++started };
    const model = shown(asGiven);
    readOrder.set(model, ++reads);
    return model;
  };

  return {
    read,
    take,
    out: () => out,
    reset: () => {
      era += 1;
      kept.clear();
      held = null;
      next = null;
    },
  };
}
