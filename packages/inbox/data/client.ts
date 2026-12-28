import { QueryClient, QueryClientContext } from '@tanstack/react-query';
import { useContext } from 'react';
import { inboxKeys } from './keys';

/** Read threads the window keeps to draw at once: at most this many, this long, and this much text (data/queries/threadKeep.ts `trimThreads`). */
export const THREAD_KEEP = 30;
export const THREAD_KEEP_MS = 12 * 60 * 60_000;
export const THREAD_KEEP_BYTES = 20_000_000;
export const THREAD_KEEP_BYTES_PHONE = 8_000_000;
/** What is left of them in a tab hidden for `THREAD_HIDDEN_MS`, or when the page's memory runs low. */
export const THREAD_KEEP_LOW = 4;
export const THREAD_KEEP_BYTES_LOW = 2_000_000;
export const THREAD_HIDDEN_MS = 10 * 60_000;
const QUERY_KEEP_MS = 5 * 60_000;

export function createInboxQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: Infinity,
        gcTime: QUERY_KEEP_MS,
        retry: false,
        networkMode: 'always',
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        refetchOnMount: false,
      },
      mutations: { retry: 0, networkMode: 'always' },
    },
  });
  client.setQueryDefaults(inboxKeys.list(), { gcTime: Infinity, structuralSharing: false });
  // Their age is `trimThreads`'s, which also lets go of what the next read would start from.
  client.setQueryDefaults(inboxKeys.threads(), { gcTime: Infinity });
  // A pending reply stays on screen until it lands or fails, however long that takes (a computer asleep overnight).
  client.setQueryDefaults(inboxKeys.sendDraws(), { gcTime: Infinity, structuralSharing: false });
  return client;
}

let alone: QueryClient | null = null;

export function useInboxQueryClient(): QueryClient {
  return useContext(QueryClientContext) ?? (alone ??= createInboxQueryClient());
}

/** A test's thread keeps nothing from the test before it: these share thread ids, and a pending reply outlives its pane. */
export function resetLoneInboxQueryClientForTests(): void {
  alone?.clear();
  alone = null;
}

/** `useInboxQueryClient`, or none when the caller has its own data (`off`): then no client is made or read. */
export function useInboxQueryClientUnless(off: boolean): QueryClient | null {
  const context = useContext(QueryClientContext);
  return off ? null : (context ?? (alone ??= createInboxQueryClient()));
}
