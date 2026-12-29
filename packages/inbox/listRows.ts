/**
 * The list on screen as data: its groups and the rows in each, top to bottom, as the last commit drew them. What asks
 * for the order, the next row, or whether a row is in the list asks here, never the page: a row that is in the list but
 * not drawn yet has its place too. Each part of the list says its own groups as it commits; nothing is worked out
 * until something asks.
 */
import { createContext, useContext, useLayoutEffect } from 'react';
import { listWindowOf } from './listWindow/listWindow';

export interface ListRowsGroup {
  /** The group's `data-section-id`; the quiet band (super/QuietBand.tsx), which has none: `QUIET`. */
  at: string;
  /** Its accessible name; null for the one run of rows without a header. */
  name: string | null;
  /** Its header, a stop of the arrow keys. */
  head: 'band' | 'agent' | null;
  ids: readonly string[];
  /** An "N more" button follows its rows, a stop too. */
  more?: boolean;
}

/** One place the arrow keys stop at: a row (`row`), a group's header or its "N more". */
export interface ListStop {
  key: string;
  group: ListRowsGroup;
  row: string | null;
}

export const QUIET = 'super-quiet';
const atOf = (group: Element) => group.getAttribute('data-section-id') ?? (group.hasAttribute('data-super-quiet') ? QUIET : null);

const HEADS = { band: 'button.ib-band', agent: 'button[data-agent-head]', more: 'button[data-agent-more]' } as const;

/** The list's parts, in the order they are drawn. */
const PARTS = ['drafts', 'list', 'agents', 'bands', 'quiet', 'archived', 'archivedRows'] as const;
export type ListRowsPart = (typeof PARTS)[number];

interface Read {
  groups: readonly ListRowsGroup[];
  order: readonly string[];
  groupOf: ReadonlyMap<string, ListRowsGroup>;
}

export function makeListRows() {
  const parts = new Map<ListRowsPart, () => readonly ListRowsGroup[]>();
  let read: Read | null = null;
  return {
    say(part: ListRowsPart, groups: (() => readonly ListRowsGroup[]) | null): void {
      if (groups) parts.set(part, groups);
      else parts.delete(part);
      read = null;
    },
    read(): Read {
      if (read) return read;
      const groups = PARTS.flatMap((part) => parts.get(part)?.() ?? []);
      const groupOf = new Map<string, ListRowsGroup>();
      for (const group of groups) for (const id of group.ids) if (!groupOf.has(id)) groupOf.set(id, group);
      return (read = { groups, order: [...groupOf.keys()], groupOf });
    },
    /** The title a row shows, by its thread. */
    titleOf: (_id: string): string | null => null,
  };
}
export type ListRowsStore = ReturnType<typeof makeListRows>;

export const ListRowsStoreContext = createContext<ListRowsStore | null>(null);

/** A part of the list says its groups, each time it commits. */
export function useSayListRows(part: ListRowsPart, groups: () => readonly ListRowsGroup[]): void {
  const store = useContext(ListRowsStoreContext);
  useLayoutEffect(() => store?.say(part, groups));
  useLayoutEffect(() => () => store?.say(part, null), [store, part]);
}

/** The same, as a child: it commits before the component that draws the list, whose own effects ask. */
export function SayListRows({ part, groups }: { part: ListRowsPart; groups: () => readonly ListRowsGroup[] }): null {
  useSayListRows(part, groups);
  return null;
}

const stores = new WeakMap<object, ListRowsStore>();
export const holdListRows = (body: Element, store: ListRowsStore): void => void stores.set(body, store);

/** A row of the list on screen, by its thread (one element per row: the wide, three-line or phone row). */
export function rowElement(body: ParentNode, threadId: string): HTMLElement | null {
  // The one on screen: a list draws some rows twice (one hidden), and a row in folded Quiet is not drawn at all.
  return [...body.querySelectorAll<HTMLElement>(`[data-thread-id="${CSS.escape(threadId)}"]`)].find((el) => el.getClientRects().length > 0) ?? null;
}

type Body = ParentNode | null | undefined;

/** A list that says no rows of its own (Reviews') has them all in the page. */
function pageRows(body: ParentNode): Read {
  const groupOf = new Map<string, ListRowsGroup>();
  const groups = new Map<Element | null, ListRowsGroup & { ids: string[] }>();
  for (const el of body.querySelectorAll('[data-thread-id]')) {
    const id = el.getAttribute('data-thread-id')!;
    if (groupOf.has(id)) continue;
    const at = el.closest('[role="group"]');
    const group = groups.get(at) ?? { at: String(groups.size), name: at?.getAttribute('aria-label') ?? null, head: null, ids: [] };
    groups.set(at, group);
    group.ids.push(id);
    groupOf.set(id, group);
  }
  return { groups: [...groups.values()], order: [...groupOf.keys()], groupOf };
}

const NOTHING: Read = { groups: [], order: [], groupOf: new Map() };
const readOf = (body: Body): Read => (body ? (stores.get(body)?.read() ?? pageRows(body)) : NOTHING);

/** The ids of the list's rows, top to bottom, once each. */
export const listRowOrder = (body: Body): readonly string[] => readOf(body).order;
export const inList = (body: Body, id: string): boolean => readOf(body).groupOf.has(id);
/** The name of the group a row is drawn in; null where the rows have no groups, or it is not in the list. */
export const listGroupName = (body: Body, id: string): string | null => readOf(body).groupOf.get(id)?.name ?? null;
export const listRowTitle = (body: Body, id: string): string | null => (body ? stores.get(body)?.titleOf(id) : null) ?? null;

export function listStops(body: Body): ListStop[] {
  return readOf(body).groups.flatMap((group) => [
    ...(group.head ? [{ key: `head ${group.at}`, group, row: null }] : []),
    ...group.ids.map((id) => ({ key: `row ${id}`, group, row: id })),
    ...(group.more ? [{ key: `more ${group.at}`, group, row: null }] : []),
  ]);
}

/** The stop an element of the list is. */
export function stopKeyOf(el: Element | null): string | null {
  const id = el?.getAttribute('data-thread-id');
  if (id) return `row ${id}`;
  const group = el?.closest('.ib-group');
  const at = group && atOf(group);
  return el && at ? `${el.matches(HEADS.more) ? 'more' : 'head'} ${at}` : null;
}

export function stopElement(body: ParentNode, stop: ListStop): HTMLElement | null {
  if (stop.row !== null) return bringRow(body, stop.row);
  const head = stop.key.startsWith('more') ? HEADS.more : HEADS[stop.group.head!];
  return [...body.querySelectorAll('.ib-group')].find((group) => atOf(group) === stop.group.at)?.querySelector<HTMLElement>(head) ?? null;
}

/** The row's element on screen, drawn first when it is not yet. From an event or a timer, never while React commits. */
export function bringRow(body: ParentNode, id: string): HTMLElement | null {
  const drawn = rowElement(body, id);
  if (drawn || !inList(body, id)) return drawn;
  listWindowOf(body)?.bring(id);
  return rowElement(body, id);
}

/** Focus a row of the list, from an effect too: React draws nothing there, so one not drawn yet takes focus in the next task, if focus has not moved since. */
export function focusRow(body: ParentNode, id: string): void {
  const drawn = rowElement(body, id);
  if (drawn) return drawn.focus({ preventScroll: true });
  const had = document.activeElement;
  setTimeout(() => {
    const active = document.activeElement;
    if (!active || active === document.body || active === had) bringRow(body, id)?.focus({ preventScroll: true });
  });
}
