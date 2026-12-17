/**
 * The thread a chip or card names (threadRefs/ThreadRef.tsx), from what the window already holds: the list (its
 * sections and the snoozed, a linked computer's rows included), else a read of the thread the window keeps (one opened
 * earlier, an archived one too) and the Archived group. Mounting a message never starts a thread read.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { displayInboxSubject, type InboxListRow } from '@plannotator/core/inbox-types';
import type { ListModel } from '../api';
import { deletedHere } from '../data/deletedHere';
import { archivedRowOf } from '../data/queries/archived';
import { useInboxQueryClient } from '../data/client';
import { useListModel } from '../data/queries/list';
import { heldThread } from '../data/queries/thread';
import { titleOf, slotSession } from '../components/rowParts';
import { linkedMachineFacts, machineOf, onLinkedMachines, linkedMachinesRev, selfMachineId } from '../inboxUrl';
import { shownMarkKey, useRexMarkOf } from '../agents/rexMark';
import { inboxAgentsFlat, inboxAgentsNow, onInboxAgentsSet } from '../agentsList';
import { agentWorksHere } from './state';

export type ThreadRefFound =
  | { status: 'looking' }
  | { status: 'unlisted' }
  | {
      status: 'found';
      /** The thread's list row, when the window has one (no row from an Inbox too old to send it with a read). */
      row: InboxListRow | null;
      /** As the list names it (`titleOf`). */
      name: string;
      project: string | null;
      /** The linked computer that holds it, by name; null for this one. */
      machine: string | null;
      /** The row's agent shows the Rex mark "working", or works and moved in this thread last (`agentWorksHere`). */
      agentWorking: boolean;
    };

const rowsOf = new WeakMap<ListModel, Map<string, InboxListRow>>();

/** Every row the list holds, by thread id (once per list read, however many chips read it). */
export function listRows(list: ListModel): Map<string, InboxListRow> {
  let rows = rowsOf.get(list);
  if (rows) return rows;
  rows = new Map();
  for (const section of list.sections) for (const row of section.threads) if (!rows.has(row.thread_id)) rows.set(row.thread_id, row);
  for (const extra of [list.snoozed, list.pins, list.coordinator_rows]) {
    for (const row of extra ?? []) if (!rows.has(row.thread_id)) rows.set(row.thread_id, row);
  }
  rowsOf.set(list, rows);
  return rows;
}

type Read = { row: InboxListRow | null; name: string; project: string | null };

const nameOf = (thread: { thread_name: string | null; subject: string | null }) => (thread.thread_name?.trim() ? thread.thread_name : (displayInboxSubject(thread.subject) ?? 'Untitled thread'));

function machineName(row: InboxListRow | null, id: string): string | null {
  const machine = row?.machine || machineOf(id);
  if (!machine || machine === selfMachineId()) return null;
  return linkedMachineFacts(machine)?.name ?? null;
}

export function useThreadRef(id: string): ThreadRefFound {
  const client = useInboxQueryClient();
  const list = useListModel(client);
  useSyncExternalStore(onLinkedMachines, linkedMachinesRev, linkedMachinesRev);
  const row = list && listRows(list).get(id);
  // The person can expand Archived or open another tab while the message stays mounted.
  // Listen to those cached answers without keeping the queries alive or starting any.
  const subscribe = useCallback((changed: () => void) => {
    if (row) return () => {};
    return client.getQueryCache().subscribe(({ type, query }) => {
      if (type !== 'updated' && type !== 'removed') return;
      const [scope, kind, key] = query.queryKey;
      if (scope === 'inbox' && (kind === 'archived' || (kind === 'thread' && key === id))) changed();
    });
  }, [client, row, id]);
  const snapshot = () => row ?? archivedRowOf(client, id) ?? heldThread(client, id);
  const cached = useSyncExternalStore(subscribe, snapshot, snapshot);
  const listed = cached && 'thread_id' in cached ? cached : null;
  const held = cached && 'thread' in cached ? cached : null;
  const found: Read | null = listed
    ? { row: listed, name: titleOf(listed), project: listed.project.name }
    : held?.thread.thread_id === id && !deletedHere(held.thread)
      ? { row: held.row ?? null, name: held.row ? titleOf(held.row) : nameOf(held.thread), project: held.thread.project?.name ?? null }
      : null;
  const mark = useRexMarkOf(found?.row ? slotSession(found.row) : null);
  // The agents the window last read, heard without asking for them (agents read on their own schedule).
  const groups = useSyncExternalStore(onInboxAgentsSet, inboxAgentsNow, inboxAgentsNow);
  const agents = useMemo(() => inboxAgentsFlat(groups), [groups]);
  const agentWorking = (!!mark && shownMarkKey(mark) === 'working') || (!!found?.row && !!list && agentWorksHere(found.row, listRows(list).values(), agents, slotSession));
  if (found) return { status: 'found', row: found.row, name: found.name, project: found.project, machine: machineName(found.row, id), agentWorking };
  return { status: list ? 'unlisted' : 'looking' };
}
