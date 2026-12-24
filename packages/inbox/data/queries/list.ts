import { throughDraftChanges, applyDraftList } from '../apply/draft';
import { inboxListVersionOf } from '@plannotator/core/inbox-list-delta';
import type { QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { inboxApi, type ListModel } from '../../api';
import { listReadOrder } from '../../listRead';
import { sameListModel } from '../../listSame';
import { inboxKeys } from '../keys';
import { firstRowsMayDraw } from '../../firstRows';

export function readList(): Promise<ListModel> {
  return inboxApi.list();
}

export function heldList(client: QueryClient): ListModel | null {
  return client.getQueryData<ListModel>(inboxKeys.list()) ?? null;
}

export function putList(client: QueryClient, list: ListModel): void {
  client.setQueryData<ListModel>(inboxKeys.list(), list, { updatedAt: Date.now() });
}

export interface ListCursor {
  session: string;
  cursor: number;
  /** Which of the window's reads it was (`listReadOrder`). */
  read?: number;
  /** The list's own version (`list_version`). */
  version?: string;
}

/** The cursor a read that was taken leaves. */
export const listCursorOf = (list: ListModel): ListCursor => ({ session: list.serverSession, cursor: list.cursor, read: listReadOrder(list), version: list.list_version });

/** The list held has the record `seq`, so none is read for it. A list without this server's version is read again: its cursor may count something else. */
export const listHasRecord = (held: ListCursor | null, seq: number): boolean => held !== null && inboxListVersionOf(held.version) !== null && held.cursor >= seq;

export function takeListRead(held: ListModel | null, next: ListModel, cursor: ListCursor | null, options: { firstDone: boolean; adopt: boolean; settings: boolean; pressed?: boolean; again?: boolean }): 'older' | 'again' | 'same' | 'new' {
  const newest = held && cursor?.session === held.serverSession ? Math.max(cursor.cursor, held.cursor) : held?.cursor;
  // A pin, a tag or a deletion moves no cursor: of two answers at one cursor, the read that started first is the older.
  const newestRead = Math.max(listReadOrder(held), held && cursor?.session === held.serverSession ? (cursor.read ?? 0) : 0);
  const late = next.cursor === newest && listReadOrder(next) > 0 && listReadOrder(next) < newestRead;
  if (held && next.serverSession === held.serverSession && (next.cursor < newest! || late)) return options.adopt && !options.again ? 'again' : 'older';
  if ((!options.adopt || options.pressed) && held && options.firstDone && sameListModel(held, next, { cursor: options.settings })) return 'same';
  return 'new';
}

/** `given`: a list the event stream brought, taken with no read. `pressed`: a refresh whose press drew the list held already, so a read with nothing new is `same` though it adopts. */
export async function readListTaking(client: QueryClient, held: () => ListModel | null, cursor: () => ListCursor | null, options: { firstDone: boolean; adopt: boolean; settings: boolean; pressed?: boolean; given?: ListModel }): Promise<{ next: ListModel; held: ListModel | null; taken: 'older' | 'same' | 'new' }> {
  for (let again = false; ; again = true) {
    const next = options.given ?? (await throughDraftChanges(client, readList, applyDraftList));
    // The page's first rows come with the settings drawn (firstRows.ts).
    if (!options.firstDone) await firstRowsMayDraw();
    const now = held();
    const taken = takeListRead(now, next, cursor(), { ...options, again });
    if (taken !== 'again') return { next, held: now, taken };
  }
}

export function useListModel(client: QueryClient): ListModel | null {
  const [list, setList] = useState<ListModel | null>(() => heldList(client));
  useEffect(() => {
    setList(heldList(client));
    return client.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' && event.type !== 'removed') return;
      const key = event.query.queryKey;
      if (key.length !== 2 || key[0] !== 'inbox' || key[1] !== 'list') return;
      setList(heldList(client));
    });
  }, [client]);
  return list;
}
