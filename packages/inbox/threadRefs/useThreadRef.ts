/**
 * The thread a chip or card names (threadRefs/ThreadRef.tsx), from what the window already holds: the list (its
 * sections and the snoozed, a linked computer's rows included), else a read of the thread the window keeps (one opened
 * earlier, an archived one too). Only a thread in neither is read, once per thread (the query is keyed by its id, so
 * any number of links to it share one read), and only after the list has arrived, so a window that just opened
 * starts no reads of its own. A chip follows the list: a rename, an answer or an archive draws it again.
 */
import { useMemo, useRef, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { displayInboxSubject, type InboxListRow } from '@plannotator/core/inbox-types';
import type { ListModel } from '../api';
import { InboxApiError } from '../apiError';
import { useInboxQueryClient } from '../data/client';
import { useListModel } from '../data/queries/list';
import { heldThread, readThread } from '../data/queries/thread';
import { titleOf, slotSession } from '../components/rowParts';
import { linkedMachineFacts, machineOf, onLinkedMachines, linkedMachinesRev, selfMachineId } from '../inboxUrl';
import { shownMarkKey, useRexMarkOf } from '../agents/rexMark';
import { inboxAgentsFlat, inboxAgentsNow, onInboxAgentsSet } from '../agentsList';
import { agentWorksHere } from './state';

/** How long the one read of a thread the window holds nothing of may take. */
const READ_MS = 4000;

export type ThreadRefFound =
  | { status: 'looking' }
  | { status: 'missing' }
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
function listRows(list: ListModel): Map<string, InboxListRow> {
  let rows = rowsOf.get(list);
  if (rows) return rows;
  rows = new Map();
  for (const section of list.sections) for (const row of section.threads) if (!rows.has(row.thread_id)) rows.set(row.thread_id, row);
  for (const row of list.snoozed ?? []) if (!rows.has(row.thread_id)) rows.set(row.thread_id, row);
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
  const listed = list ? (listRows(list).get(id) ?? null) : null;
  const held = listed ? undefined : heldThread(client, id);
  const known: Read | null = listed
    ? { row: listed, name: titleOf(listed), project: listed.project.name }
    : held
      ? { row: held.row ?? null, name: held.row ? titleOf(held.row) : nameOf(held.thread), project: held.thread.project?.name ?? null }
      : null;
  const read = useQuery<Read | null>(
    {
      queryKey: ['inbox', 'thread-ref', id],
      queryFn: async () => {
        let model;
        try {
          model = await readThread(id, READ_MS);
        } catch (error) {
          // No such thread here: an answer, kept, so the next link to it reads nothing. Anything else may pass.
          if (error instanceof InboxApiError && error.status === 404) return null;
          throw error;
        }
        if (model.thread?.thread_id !== id) return null;
        return { row: model.row ?? null, name: model.row ? titleOf(model.row) : nameOf(model.thread), project: model.thread.project?.name ?? null };
      },
      enabled: !known && list !== null,
      staleTime: Infinity,
      retry: false,
      // A read that failed is not asked again by every chip that mounts after it.
      retryOnMount: false,
    },
    client,
  );
  // A thread that leaves the list (archived, say) is read again; until that read answers, the chip keeps what it last
  // showed, so it does not go grey and change width twice (nor when that read fails: offline is no news of the thread).
  const last = useRef<{ id: string; read: Read } | null>(null);
  const found = known ?? read.data ?? (read.data === undefined && last.current?.id === id ? last.current.read : null);
  if (found) last.current = { id, read: found };
  const mark = useRexMarkOf(found?.row ? slotSession(found.row) : null);
  // The agents the window last read, heard without asking for them (agents read on their own schedule).
  const groups = useSyncExternalStore(onInboxAgentsSet, inboxAgentsNow, inboxAgentsNow);
  const agents = useMemo(() => inboxAgentsFlat(groups), [groups]);
  const agentWorking = (!!mark && shownMarkKey(mark) === 'working') || (!!found?.row && !!list && agentWorksHere(found.row, listRows(list).values(), agents, slotSession));
  return useMemo<ThreadRefFound>(() => {
    if (found) return { status: 'found', row: found.row, name: found.name, project: found.project, machine: machineName(found.row, id), agentWorking };
    // Not found (a 404, or a read of another thread). A read that failed otherwise (offline, slow) stays neutral: the
    // agent's words in a grey chip, never "not found" for a thread that may well be there.
    if (read.data === null) return { status: 'missing' };
    return { status: 'looking' };
  }, [found, read.data, id, agentWorking]);
}
