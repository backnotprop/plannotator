/**
 * Plannotator Inbox: the window's list read sends only what changed (#2593).
 *
 * The window reads `GET /api/inbox/threads` again after every agent message.
 * With a few hundred open threads that answer was about 0.35 MB, and a
 * browser keeps each answer's bytes long after it was read. So the window
 * names the list it holds (`since=<list_version>`) and the server answers with
 * the rows that changed since then, the order of every row by its id, and the
 * rest of the model as it is. The window puts the two together into the very
 * model a full read gives (`applyInboxListDelta`).
 *
 * Pure, so the server's tests and the window build the same thing. The server
 * side (which rows changed since a version) is `packages/server/inbox-list-delta.ts`.
 */

import type { InboxAgent, InboxAgentsGroup, InboxListRow, InboxListSection, InboxRowDelivery } from "./inbox-types";

/** The model's lists of rows besides the sections: kept in order by id in a delta. */
export const INBOX_LIST_DELTA_LISTS = ["snoozed", "pins", "coordinator_rows"] as const;
export type InboxListDeltaList = (typeof INBOX_LIST_DELTA_LISTS)[number];

export type InboxListDeltaOrder = "sections" | InboxListDeltaList;

/** `run.kind.n`: `n` rises with every answer of one run, whatever its kind. */
export function inboxListVersionOf(version: string | null | undefined): { run: string; kind: number; n: number } | null {
  const match = version ? /^([0-9a-f]+)\.(\d+)\.(\d+)$/.exec(version) : null;
  return match ? { run: match[1]!, kind: Number(match[2]), n: Number(match[3]) } : null;
}

/**
 * The list on `event: deliveries` (`list=` on the stream): a delta answer from `since`, the stream's frame before it, or
 * only the versions when the change is too big or the list is another's. It fits every list from `since` up to its own
 * version: what changed after `since` covers what changed after any later one. `asked`: the query it is the list of.
 */
export type InboxListFrame<M extends InboxListDeltaModel = InboxListDeltaModel> = { asked: string; list_version: string } & (Partial<Omit<M, keyof InboxListDeltaModel>> & { delta?: InboxListDelta });

/** A section in a delta: its id and label, and its rows by thread id, in order. */
export type InboxListDeltaSection = Omit<InboxListSection, "threads"> & { threads: string[] };

/** The `delta` of a list read answered as a change (`?since=` named a version the server still knows). */
export interface InboxListDelta {
  /** The version this change is from: the list the window holds. */
  since: string;
  /** Every row that is new or different since then (each thread once). */
  rows: InboxListRow[];
  sections?: InboxListDeltaSection[];
  /** `snoozed` and `pins` by thread id, in order; absent when the full model has no such list. */
  lists: Partial<Record<InboxListDeltaList, string[]>>;
  /**
   * `sections` and the lists of rows left out because their order is as the list at `since` has it (1,600 ids are
   * most of a small change). Only to a read that asks (`order=1`).
   */
  order_same?: InboxListDeltaOrder[];
  /** Instead of `sections`: how their order came out of the one at `from`. Only to a read that asks (`order=2`). */
  order_moved?: InboxOrderMoved;
  /**
   * The model's other fields left out because they are as the list at `since` has them (the
   * session labels, the tags, the agents...): taken from that list. Only to a read that asks (`same=1`).
   */
  same?: string[];
  /**
   * Fields that are a record by id, sent entry by entry: the answer has the entries that are new or different since
   * then, and here are the ids gone since. Only to a read that asks (`apart=1`).
   */
  maps?: Record<string, string[]>;
}

/**
 * The agents past the list's first 40, apart from the groups (`apart=1`): with 1,000 of them a read would else carry
 * every one's record whenever one moved. `agents_more`: a coordinator's, by machine and id, sent as `delta.maps` has it;
 * `boats` and `places`: the ids for place badges, left out while they are the same. `apart=2`: the first 40 are apart too,
 * and each group names them in order (`listed`), so an agent that moved is one record and not every one's.
 */
export interface InboxAgentsApart {
  agents?: (InboxAgentsGroup & { listed?: string[] })[];
  agents_more?: Record<string, InboxAgent>;
  boats?: string[];
  places?: InboxAgentsGroup["places"];
}

export function inboxAgentsApart(groups: readonly InboxAgentsGroup[], first = false): Required<InboxAgentsApart> {
  const agents_more: Record<string, InboxAgent> = {};
  for (const group of groups) for (const agent of [...(first ? group.agents : []), ...(group.past_cap ?? [])]) agents_more[`${group.machine ?? ""}\n${agent.id}`] = agent;
  const places: NonNullable<InboxAgentsGroup["places"]> = {};
  for (const badge of ["conductor-app", "conductor"] as const) {
    const ids = groups.flatMap((group) => group.places?.[badge] ?? []).sort();
    if (ids.length) places[badge] = ids;
  }
  return {
    agents: groups.map(({ past_cap: _past, boats: _boats, places: _places, ...group }) => (first ? { ...group, agents: [], listed: group.agents.map((agent) => agent.id) } : group)),
    agents_more,
    boats: groups.flatMap((group) => group.boats ?? []).sort(),
    places,
  };
}

/** The groups as they were before `inboxAgentsApart` (all badge ids on the first). */
export function inboxAgentsTogether(model: InboxAgentsApart): InboxAgentsGroup[] | undefined {
  if (!model.agents || !model.agents_more) return model.agents;
  const more = new Map<string, InboxAgent[]>();
  for (const [key, agent] of Object.entries(model.agents_more)) {
    const machine = key.slice(0, key.indexOf("\n"));
    const list = more.get(machine);
    if (list) list.push(agent);
    else more.set(machine, [agent]);
  }
  return model.agents.map(({ listed, ...group }, i) => {
    const apart = more.get(group.machine ?? "") ?? [];
    const first = new Set(listed);
    const byId = new Map(listed ? apart.map((agent) => [agent.id, agent]) : []);
    const past = listed ? apart.filter((agent) => !first.has(agent.id)) : apart;
    return {
      ...group,
      ...(listed ? { agents: listed.flatMap((id) => byId.get(id) ?? []) } : {}),
      ...(past.length ? { past_cap: past } : {}),
      ...(i === 0 && model.boats?.length ? { boats: model.boats } : {}),
      ...(i === 0 && model.places && Object.keys(model.places).length ? { places: model.places } : {}),
    };
  });
}

/**
 * The sections' order as what moved: from the order `from`, take the threads in `out` away, then put each of `put`
 * (section, place in it, thread) in, one after the other. `sections`: every section without its threads.
 * `from`: the `order_at` of the list it starts at. A list with another `order_at` cannot use it, and is read whole.
 */
export interface InboxOrderMoved {
  from: number;
  sections: Omit<InboxListSection, "threads">[];
  out: string[];
  put: [section: number, at: number, id: string][];
}

/** The one rule for an order that moved: the server sends it only when it gives the order it has, the window applies it. */
export function inboxOrderAfter(start: readonly (readonly string[])[], moved: Pick<InboxOrderMoved, "sections" | "out" | "put">): string[][] {
  const out = new Set(moved.out);
  const order = moved.sections.map((_, i) => (start[i] ?? []).filter((id) => !out.has(id)));
  for (const [section, at, id] of moved.put) order[section]?.splice(at, 0, id);
  return order;
}

/** What a list model needs for a delta: its sections, and the other lists of rows when it has them. */
export interface InboxListDeltaModel {
  /** With `order=2`: names the order of `sections`, the same number for as long as it stands. */
  order_at?: number;
  sections: InboxListSection[];
  snoozed?: InboxListRow[];
  pins?: InboxListRow[];
  coordinator_rows?: InboxListRow[];
}

/** Every row of a model by thread id; null when one id stands for two different rows (never sent as a delta). */
export function inboxListRowsById(model: InboxListDeltaModel, same: (a: InboxListRow, b: InboxListRow) => boolean): Map<string, InboxListRow> | null {
  const rows = new Map<string, InboxListRow>();
  const add = (row: InboxListRow): boolean => {
    const held = rows.get(row.thread_id);
    if (held && held !== row && !same(held, row)) return false;
    if (!held) rows.set(row.thread_id, row);
    return true;
  };
  for (const section of model.sections) for (const row of section.threads) if (!add(row)) return null;
  for (const list of INBOX_LIST_DELTA_LISTS) for (const row of model[list] ?? []) if (!add(row)) return null;
  return rows;
}

/** The order of a model, by thread id: what a delta carries besides the changed rows. */
export function inboxListDeltaShape(model: InboxListDeltaModel): Required<Pick<InboxListDelta, "sections" | "lists">> {
  const lists: InboxListDelta["lists"] = {};
  for (const list of INBOX_LIST_DELTA_LISTS) {
    const rows = model[list];
    if (Array.isArray(rows)) lists[list] = rows.map((row) => row.thread_id);
  }
  return { sections: model.sections.map((section) => ({ ...section, threads: section.threads.map((row) => row.thread_id) })), lists };
}

/**
 * The model a full read would have given: `answer` (a delta answer: the rest
 * of the model as it is now, and `delta`) over `base` (the model the window
 * holds, at `delta.since`). Null when the two do not fit (a row the delta
 * names is in neither, or a field in `delta.same` the held list lacks): the
 * window then reads the whole list.
 */
export function applyInboxListDelta<M extends InboxListDeltaModel>(base: M, answer: Omit<M, keyof InboxListDeltaModel> & { delta: InboxListDelta }): M | null {
  const rows = inboxListRowsById(base, () => true);
  if (!rows) return null;
  for (const row of answer.delta.rows) rows.set(row.thread_id, row);
  let missing = false;
  const take = (ids: readonly string[]): InboxListRow[] =>
    ids.map((id) => {
      const row = rows.get(id);
      if (!row) missing = true;
      return row!;
    });
  const { delta, ...rest } = answer;
  // The fields left out (`delta.same`), from the list held; one it does not have is a misfit, as a missing row is.
  const kept: Record<string, unknown> = {};
  for (const name of delta.same ?? []) {
    if (!(name in base)) return null;
    kept[name] = (base as unknown as Record<string, unknown>)[name];
  }
  for (const [name, gone] of Object.entries(delta.maps ?? {})) {
    const held = (base as unknown as Record<string, object | undefined>)[name];
    if (!held) return null;
    const map: Record<string, unknown> = { ...held, ...((rest as Record<string, unknown>)[name] as object) };
    for (const id of gone) delete map[id];
    (rest as Record<string, unknown>)[name] = map;
  }
  const same = new Set(delta.order_same);
  const order = same.size > 0 ? inboxListDeltaShape(base) : null;
  const moved = delta.order_moved;
  if (moved && moved.from !== base.order_at) return null;
  const after = moved && inboxOrderAfter(base.sections.map((section) => section.threads.map((row) => row.thread_id)), moved);
  const sections = same.has("sections") ? order!.sections : moved ? moved.sections.map((section, i) => ({ ...section, threads: after![i]! })) : delta.sections;
  if (!sections) return null;
  const model = { ...kept, ...rest, sections: sections.map((section) => ({ ...section, threads: take(section.threads) })) } as Record<string, unknown>;
  for (const list of INBOX_LIST_DELTA_LISTS) {
    const ids = same.has(list) ? order!.lists[list] : delta.lists[list];
    if (same.has(list) && !ids) return null;
    if (ids) model[list] = take(ids);
  }
  return missing ? null : (model as unknown as M);
}

/**
 * Some row's delivery can still move with the live sessions, so
 * `event: deliveries` reads the list again: anything but delivered, and
 * saved for an agent that only reads the thread (`reads`), which only a store
 * line (its read) changes.
 */
export function hasMovingDelivery(sections: readonly InboxListSection[] | null): boolean {
  const moves = (d: InboxRowDelivery | null | undefined) => !!d && d.state !== 'delivered' && !(d.state === 'saved' && d.reason === 'reads');
  // A launched thread's row (`run` present, launch only) moves with its agent: Starting, Working, Stopped on you.
  return !!sections?.some((section) => section.threads.some((row) => moves(row.delivery) || row.run !== undefined));
}
