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
import { withoutMarks } from './priority';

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
 * A list read with nothing arriving for this long fails (api.ts `getWithin`): a held connection (a phone back from
 * sleep over the tailnet, a proxy that keeps a dead socket) never answers, and a refresh waiting on it would swallow
 * every pull to refresh and Inbox click after it (App.tsx `refreshInbox` waits for the read it started).
 */
export const LIST_READ_MS = 12_000;

/** When each list read started, by the list it gave: the later number started later. */
const readOrder = new WeakMap<object, number>();
let reads = 0;
/** The place of the read that gave this list among the window's reads; 0 for a list no read gave as it is. */
export const listReadOrder = (list: object | null | undefined): number => (list ? (readOrder.get(list) ?? 0) : 0);

/** `asked`: the list the window shows now (listAsked.ts). */
export function createListReader<M extends InboxListDeltaModel & { list_version?: string }>(fetchList: (since: string) => Promise<ListReadAnswer<M>>, asked: () => string = () => ''): ListReader<M> {
  /** The list of the latest read to start that has landed, or of a frame since, as the server gave it: the next read names it. */
  let held: { version: string; model: M; list: string; started: number } | null = null;
  let started = 0;
  /** The read this tick's calls join: not started yet. */
  let next: Promise<M> | null = null;
  /**
   * Raised by `reset`: a read asked for before it still answers its caller but keeps nothing, so a read out across a
   * reset (a window taken off with its read still out) never becomes the list the next read is put together with.
   */
  let era = 0;

  /** The list as the window draws it: the same object for the same list, so its place among the reads stays with it. */
  const drawn = new WeakMap<object, M>();
  const shown = (asGiven: M): M => {
    let model = drawn.get(asGiven);
    if (!model) drawn.set(asGiven, (model = withoutMarks(readableList(asGiven))));
    return model;
  };

  /** `version` against the list held: how much later the server made it; null: not two of one run and kind. */
  const after = (version: string | undefined): number | null => {
    const theirs = inboxListVersionOf(version);
    const mine = inboxListVersionOf(held?.version);
    return theirs && mine && theirs.run === mine.run && theirs.kind === mine.kind ? theirs.n - mine.n : null;
  };

  const once = async (wanted: number): Promise<M> => {
    const mine = ++started;
    let order = ++reads;
    const list = asked();
    // Frames taken while the read is out move the list held on: the change is put with the one it was asked against.
    const base = held;
    const answer = await fetchList(base?.version ?? '');
    const current = wanted === era;
    let asGiven: M | null;
    if ('delta' in answer && answer.delta) {
      asGiven = base && answer.delta.since === base.version ? applyInboxListDelta<M>(base.model, answer) : null;
      if (!asGiven) {
        if (!current) throw new Error('The list read was out across a reset.');
        if (held === base) held = null;
        return once(wanted);
      }
    } else asGiven = answer as M;
    const newer = current ? after(asGiven.list_version) : null;
    if (newer !== null && newer < 0) return shown(held!.model);
    // The window moved to another list while this read was out, and that one is here.
    if (current && held && held.list !== list && held.list === asked()) return shown(held.model);
    // Made after the frames taken while it was out: the newest list, though it was asked for before them.
    if (newer !== null && newer > 0) order = ++reads;
    const model = shown(asGiven);
    readOrder.set(model, order);
    // Kept as the server gave it: a change is put together with every row the server counts, a left out one too.
    if (current && typeof asGiven.list_version === 'string' && (!held || (newer === null ? mine > held.started : newer > 0))) held = { version: asGiven.list_version, model: asGiven, list, started: mine };
    return model;
  };

  let out: Promise<M> | null = null;
  const read = (): Promise<M> => {
    if (next) return next;
    const wanted = era;
    // A macrotask later, so every call of this tick joins it.
    const mine: Promise<M> = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => {
      if (next === mine) next = null;
      return once(wanted);
    });
    next = mine;
    out = mine;
    const done = () => {
      if (out === mine) out = null;
    };
    void mine.then(done, done);
    return mine;
  };

  const take = ({ asked: list, ...frame }: InboxListFrame): M | 'held' | null => {
    const newer = list === asked() ? after(frame.list_version) : null;
    if (newer === null) return null;
    if (newer <= 0) return 'held';
    if (!frame.delta || after(frame.delta.since)! > 0) return null;
    const asGiven = applyInboxListDelta<M>(held!.model, frame as Parameters<typeof applyInboxListDelta<M>>[1]);
    if (!asGiven) return null;
    held = { version: frame.list_version, model: asGiven, list, started: ++started };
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
      held = null;
      next = null;
    },
  };
}
