import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { INBOX_ARTIFACTS_PAGE, INBOX_ARTIFACTS_THREADS_MAX, type InboxArtifactRow } from '@plannotator/core/inbox-artifact-pins';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { inboxApi } from '../api';
import { heldEntries } from './useCoordinatorLines';
import { pressPart } from '../lazyParts';

type Read = typeof inboxApi.artifacts;
export type ArtifactRowOpen = (row: InboxArtifactRow) => void;

export interface FirstPage {
  key: InboxArtifactRow[];
  rows: InboxArtifactRow[];
  next: string | null;
  /** Every artifact of the coordinator's chat and threads, Key ones included. */
  count: number;
}

/** The chat first, then its threads, the newest taken first. */
function threadsOf(coordinator: InboxCoordinator): string[] {
  const held = heldEntries(coordinator).map((e) => e.thread_id).reverse();
  return [coordinator.thread_id, ...held.filter((id) => id !== coordinator.thread_id)].slice(0, INBOX_ARTIFACTS_THREADS_MAX);
}

/** An older linked Inbox answers without the threads filter: only this coordinator's rows, each once. */
export function mineOnly(threads: readonly string[]) {
  const mine = new Set(threads);
  const seen = new Set<string>();
  return (rows: readonly InboxArtifactRow[]) => rows.filter((row) => mine.has(row.thread_id) && !seen.has(`${row.machine ?? ''}:${row.key}`) && !!seen.add(`${row.machine ?? ''}:${row.key}`));
}

/**
 * The coordinator's artifacts: the header button's count and the first page of its Artifacts view, one read for both.
 * Read again when the chat gets a message or the coordinator takes or lets go of a thread, and each time the view opens.
 */
export function useCoordinatorArtifacts(coordinator: InboxCoordinator | null, chatAt: string | undefined, read: Read = inboxApi.artifacts) {
  const joined = coordinator ? threadsOf(coordinator).join(',') : '';
  const threads = useMemo(() => (joined ? joined.split(',') : []), [joined]);
  const query = useQuery({
    queryKey: ['coordinator-artifacts-view', coordinator?.id, joined, chatAt ?? ''],
    enabled: !!coordinator,
    staleTime: 30_000,
    gcTime: 10 * 60_000,
    placeholderData: keepPreviousData,
    queryFn: async ({ signal }): Promise<FirstPage> => {
      const [key, all] = await Promise.all([
        read({ view: 'key', threads, archived: true, limit: INBOX_ARTIFACTS_PAGE }, signal),
        read({ view: 'all', threads, archived: true, limit: INBOX_ARTIFACTS_PAGE }, signal),
      ]);
      const keep = mineOnly(threads);
      const keyRows = keep(key.artifacts ?? []);
      const rows = keep(all.artifacts ?? []);
      const honored = (all.artifacts ?? []).every((row) => threads.includes(row.thread_id));
      return { key: keyRows, rows, next: all.next_cursor, count: honored && all.counts ? all.counts.all : keyRows.length + rows.length };
    },
  });
  return { threads, page: query.data ?? null, failed: query.isError && !query.data, refetch: query.refetch };
}

/** The view itself, in its own chunk like the Artifacts wall: warmed once the window settles, drawn on the first press. */
export const CoordinatorArtifacts = pressPart(() => import('./coordinatorArtifactsView'));
