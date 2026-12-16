import { useQuery } from '@tanstack/react-query';
import { isInboxId } from '@plannotator/core/inbox-types';
import { apiGet } from '../api';
import { useInboxQueryClient } from '../data/client';
import { inboxUrl, rememberLocal, rememberMachine } from '../inboxUrl';

/** Shared by bare addresses and links in a message. Resolve just the owner, never open or mark a thread here. */
export function useMessageLink(id: string | null) {
  return useQuery({
    queryKey: ['inbox', 'message-link', id],
    enabled: !!id,
    queryFn: async ({ signal }) => {
      if (!isInboxId('msg', id)) return null;
      const { thread_id, machine } = await apiGet<{ thread_id: string | null; machine: string | null }>(
        // This Inbox, which also asks its linked machines (`machines=1`): the owner is not known yet.
        inboxUrl(`/messages/${encodeURIComponent(id)}/thread`, 'machines=1'), signal,
      );
      if (!isInboxId('msg', thread_id)) return null;
      if (machine) rememberMachine([id, thread_id], machine);
      else rememberLocal([id, thread_id]);
      return thread_id;
    },
    staleTime: 30_000,
    refetchOnMount: true,
    refetchOnReconnect: true,
  }, useInboxQueryClient());
}
