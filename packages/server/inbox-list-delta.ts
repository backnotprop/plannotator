/**
 * Which list rows changed since a version the window holds (#2593; the
 * window's side and the wire are `packages/core/inbox-list-delta.ts`).
 *
 * The list is still computed whole on every read, exactly as before; only
 * the answer gets smaller. Per kind of list read (its query: the window always
 * asks the same one) the server keeps, for every row it last answered, a hash
 * of the row and the version at which it last changed, appeared or came back.
 * A read naming a version from this run and kind gets the rows changed after
 * it; every row it does not get is, by construction, the row the window
 * already holds. Anything else (no version, another run's, another kind's, a
 * version from before the kind was last reset, too many changes, one thread
 * with two different rows) gets the whole list, as before, plus a version.
 *
 * Only a read that asks (`since`: the window, a linked machine) is touched: the
 * phone, an older linked machine and an older window ask without it and get the
 * very same answer as before. Memory: one small entry per row per kind, at most `MAX_KINDS` kinds.
 *
 * The model's other fields (session labels, tags, agents...) are hashed the
 * same way. A read that also asks `same=1` gets a delta without the fields
 * unchanged since its version, named in `delta.same`, and takes them from the
 * list it holds; without `same=1` every field is sent, as before. A field that is
 * a record by id (`maps`, the agents past the list's 40) goes entry by entry, as the rows do.
 */

import { randomBytes } from "node:crypto";
import { lookAhead } from "@plannotator/shared/stat-ahead";
import { perfPhase } from "./inbox-perf";
import { INBOX_LIST_DELTA_LISTS, inboxListDeltaShape, inboxOrderAfter, inboxListRowsById, inboxListVersionOf, type InboxListDeltaOrder, type InboxListDelta, type InboxListDeltaModel, type InboxOrderMoved } from "@plannotator/core/inbox-list-delta";

/** Kinds of list read remembered at once (the window asks one; the rest is a bound). */
const MAX_KINDS = 8;

/** Past this share of the rows changed, the whole list is sent instead (it would be about as big). */
const MAX_CHANGED_SHARE = 0.5;
/** ...but a short list always gets its changes. */
const MIN_CHANGED_FOR_FULL = 16;
/** Orders of the sections kept per kind: a window is rarely further behind, and then gets the order whole. */
const MAX_ORDERS = 8;

interface Kind {
  id: number;
  /** The first version this kind's rows are known from: an older one cannot be answered. */
  from: number;
  rows: Map<string, { hash: number | bigint; at: number }>;
  /** The same for every other field of the model (the labels, the tags, the agents...). */
  fields: Map<string, { hash: number | bigint; at: number }>;
  /** Each entry of a field that is a record by id; `hash` null: gone since `at`. */
  maps: Map<string, Map<string, { hash: number | bigint | null; at: number }>>;
  /** The order of the sections and of each other list of rows. */
  orders: Map<InboxListDeltaOrder, { hash: number | bigint; at: number }>;
  /** The sections' last orders, each since `at`: what a read from an older version is told the moves from. */
  shown: { at: number; ids: string[][] }[];
}

/**
 * Fields never left out of a delta (small, and every read moves them), besides the lists of
 * rows the delta carries itself.
 */
const ALWAYS_SENT = new Set(["serverSession", "cursor", "list_version", "order_at", "sections", "snoozed", "pins", "coordinator_rows"]);

/** The moves from `start` to the sections as they are: the changed rows' own. Null when that is not all that moved. */
function orderMoved(start: Kind["shown"][number] | undefined, sections: Required<InboxListDelta>["sections"], changed: InboxListDelta["rows"]): InboxOrderMoved | null {
  if (!start) return null;
  const was = new Set(start.ids.flat());
  const is = new Set(sections.flatMap((section) => section.threads));
  const moves = new Set(changed.map((row) => row.thread_id));
  const out = [...was].filter((id) => moves.has(id) || !is.has(id));
  const put = sections.flatMap((section, i) => section.threads.flatMap((id, at) => (moves.has(id) || !was.has(id) ? [[i, at, id] as [number, number, string]] : [])));
  const moved = { from: start.at, sections: sections.map(({ threads: _threads, ...section }) => section), out, put };
  const after = inboxOrderAfter(start.ids, moved);
  return sections.every((section, i) => section.threads.length === after[i]!.length && section.threads.every((id, at) => id === after[i]![at])) ? moved : null;
}

export type InboxListAnswer<M> = (M & { list_version: string }) | (Omit<M, keyof InboxListDeltaModel> & { list_version: string; delta: InboxListDelta });

export function createInboxListVersions(options: { hash?: (text: string) => number | bigint } = {}) {
  const hash = options.hash ?? ((text: string) => Bun.hash(text));
  // A version names this run, so one from before a restart is never taken for one of now.
  const run = randomBytes(6).toString("hex");
  const kinds = new Map<string, Kind>();
  // Windows that ask together share one model, each with its own base: what it holds is stringified and hashed once.
  const read = new WeakMap<object, { texts: Map<unknown, string>; hashes: Map<unknown, number | bigint> }>();
  // A finished row is frozen and kept between reads (inbox-kept-rows.ts): hashed once for as long as it stands.
  const frozen = new WeakMap<object, number | bigint>();
  let kindIds = 0;
  let version = 0;

  const kindOf = (key: string): Kind => {
    let kind = kinds.get(key);
    if (kind) {
      // Most recently used last.
      kinds.delete(key);
      kinds.set(key, kind);
      return kind;
    }
    kind = { id: ++kindIds, from: version + 1, rows: new Map(), fields: new Map(), maps: new Map(), orders: new Map(), shown: [] };
    kinds.set(key, kind);
    while (kinds.size > MAX_KINDS) kinds.delete(kinds.keys().next().value!);
    return kind;
  };

  /** `run.kind.version` → the version, when it is this run's and this kind's. */
  const versionOf = (since: string | null, kind: Kind): number | null => {
    const named = inboxListVersionOf(since);
    if (!named || named.run !== run || named.kind !== kind.id) return null;
    return named.n >= kind.from && named.n <= version ? named.n : null;
  };

  /**
   * The answer to a list read of kind `key` (its query) whose whole model is
   * `model`: the model, or only what changed since `since`. Every answer
   * carries `list_version`, the version to name next time.
   */
  const answer = <M extends InboxListDeltaModel>(key: string, model: M, since: string | null, options: { same?: boolean; order?: boolean; moves?: boolean; maps?: readonly string[] } = {}): InboxListAnswer<M> => {
    const kind = kindOf(key);
    const now = ++version;
    const listVersion = `${run}.${kind.id}.${now}`;
    let memo = read.get(model);
    if (!memo) read.set(model, (memo = { texts: new Map(), hashes: new Map() }));
    const { texts, hashes } = memo;
    // The JSON of each row, as the answer sends it: the same text is the same row.
    const textOf = (row: object) => {
      let text = texts.get(row);
      if (text === undefined) texts.set(row, (text = JSON.stringify(row)));
      return text;
    };
    const hashOf = (value: unknown) => {
      const kept = typeof value === "object" && value !== null && Object.isFrozen(value) ? value : null;
      let h = (kept && frozen.get(kept)) ?? hashes.get(value);
      if (h === undefined) {
        h = hash(texts.get(value) ?? JSON.stringify(value));
        if (kept) frozen.set(kept, h);
        else hashes.set(value, h);
      }
      return h;
    };
    const rows = inboxListRowsById(model, (a, b) => textOf(a) === textOf(b));
    if (!rows) {
      // One thread with two different rows (two linked machines claim it): never sent as a change. Start the kind
      // again, so no later change is measured from rows the window may hold either way.
      kind.rows.clear();
      kind.fields.clear();
      kind.maps.clear();
      kind.orders.clear();
      kind.shown = [];
      kind.from = now + 1;
      return { ...model, list_version: listVersion };
    }
    const changed: InboxListDelta["rows"] = [];
    const base = versionOf(since, kind);
    for (const [id, row] of rows) {
      const h = hashOf(row);
      const held = kind.rows.get(id);
      const fresh = !held || held.hash !== h;
      if (fresh) kind.rows.set(id, { hash: h, at: now });
      if (base !== null && (fresh || held!.at > base)) changed.push(row);
    }
    // Rows gone since: forgotten, so one that comes back is sent again.
    for (const id of kind.rows.keys()) if (!rows.has(id)) kind.rows.delete(id);
    // Every other field's hash and the version it last changed at, kept on every read (a
    // whole answer too), so the next delta can leave out the ones the window's list already has as they are.
    const maps: Record<string, string[]> = {};
    const entries: Record<string, Record<string, unknown>> = {};
    for (const name of options.maps ?? []) {
      const value = ((model as Record<string, unknown>)[name] ?? {}) as Record<string, unknown>;
      let held = kind.maps.get(name);
      if (!held) kind.maps.set(name, (held = new Map()));
      maps[name] = [];
      entries[name] = {};
      for (const [id, entry] of Object.entries(value)) {
        const h = hashOf(entry);
        let was = held.get(id);
        if (!was || was.hash !== h) held.set(id, (was = { hash: h, at: now }));
        if (base !== null && was.at > base) entries[name]![id] = entry;
      }
      for (const [id, was] of held) {
        if (Object.hasOwn(value, id)) continue;
        if (was.hash !== null) held.set(id, { hash: null, at: now });
        if (base !== null && (was.hash !== null || was.at > base)) maps[name]!.push(id);
      }
    }
    const unchanged: string[] = [];
    for (const [name, value] of Object.entries(model)) {
      if (ALWAYS_SENT.has(name) || name in maps || value === undefined) continue;
      const h = hashOf(value);
      const held = kind.fields.get(name);
      const fresh = !held || held.hash !== h;
      if (fresh) kind.fields.set(name, { hash: h, at: now });
      else if (base !== null && held!.at <= base) unchanged.push(name);
    }
    for (const name of kind.fields.keys()) if ((model as Record<string, unknown>)[name] === undefined) kind.fields.delete(name);
    const shape = inboxListDeltaShape(model);
    const orderSame: InboxListDeltaOrder[] = [];
    for (const name of ["sections", ...INBOX_LIST_DELTA_LISTS] as const) {
      const ids = name === "sections" ? shape.sections : shape.lists[name];
      if (!ids) {
        kind.orders.delete(name);
        continue;
      }
      const h = hash(JSON.stringify(ids));
      const held = kind.orders.get(name);
      if (!held || held.hash !== h) {
        kind.orders.set(name, { hash: h, at: now });
        if (name === "sections") kind.shown = [...kind.shown, { at: now, ids: shape.sections.map((section) => section.threads) }].slice(-MAX_ORDERS);
      }
      else if (options.order && base !== null && held.at <= base) orderSame.push(name);
    }
    const tag = options.moves ? { order_at: kind.shown.at(-1)!.at } : {};
    if (base === null || (changed.length > MIN_CHANGED_FOR_FULL && changed.length > rows.size * MAX_CHANGED_SHARE)) {
      return { ...model, ...tag, list_version: listVersion };
    }
    const { sections: _sections, snoozed: _snoozed, pins: _pins, coordinator_rows: _coordinatorRows, ...rest } = model;
    // Only for a window that asks (`same`), so an older page never loses a field it reads.
    const same = options.same ? unchanged : [];
    for (const name of same) delete (rest as Record<string, unknown>)[name];
    for (const name of orderSame) {
      if (name === "sections") delete (shape as Partial<typeof shape>).sections;
      else delete shape.lists[name];
    }
    const moved = options.moves && !orderSame.includes("sections") ? orderMoved(kind.shown.findLast((order) => order.at <= base), shape.sections, changed) : null;
    if (moved) delete (shape as Partial<typeof shape>).sections;
    return { ...rest, ...entries, ...tag, list_version: listVersion, delta: { since: since!, rows: changed, ...shape, ...(moved ? { order_moved: moved } : {}), ...(orderSame.length > 0 ? { order_same: orderSame } : {}), ...(same.length > 0 ? { same } : {}), ...(options.maps?.length ? { maps } : {}) } } as InboxListAnswer<M>;
  };

  /** The version now for kind `key`: every list of that kind already given is at it or before. */
  const mark = (key: string): string => `${run}.${kindOf(key).id}.${version}`;

  return { answer, mark };
}

export type InboxListVersions = ReturnType<typeof createInboxListVersions>;

/**
 * Windows asking together use one fresh model. Drop the pending entry BEFORE
 * building it, so even a write during a slow transfer cannot leave the next
 * request with an old answer. Each distinct base needs its own delta.
 */
export function createInboxListBatch() {
  const pending = new Map<string, Promise<(since: string) => string>>();
  return async (key: string, since: string, build: () => (since: string) => unknown): Promise<string> => {
    let batch = pending.get(key);
    if (!batch) {
      batch = Bun.sleep(0).then(lookAhead).then((pass) => {
        pending.delete(key);
        const answer = pass(build);
        const texts = new Map<string, string>();
        return (base: string) => {
          let text = texts.get(base);
          if (text === undefined) {
            const model = answer(base);
            text = perfPhase("json", () => JSON.stringify(model));
            texts.set(base, text);
          }
          return text;
        };
      });
      pending.set(key, batch);
    }
    return (await batch)(since);
  };
}
