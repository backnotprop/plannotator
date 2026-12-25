import { useEffect, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { THREAD_HIDDEN_MS } from './client';
import { probedInboxQueryClient } from './heldProbe';
import { trimThreads } from './queries/threadKeep';

/** A tab nobody looks at gives up most of its kept threads: after a while, or as the browser freezes it. */
export function trimThreadsWhileHidden(client: QueryClient, doc: Document = document): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const low = () => trimThreads(client, true);
  const moved = () => {
    stop();
    if (doc.visibilityState === 'hidden') timer = setTimeout(low, THREAD_HIDDEN_MS);
  };
  moved();
  doc.addEventListener('visibilitychange', moved);
  doc.addEventListener('freeze', low);
  return () => {
    stop();
    doc.removeEventListener('visibilitychange', moved);
    doc.removeEventListener('freeze', low);
  };
}

/** The window's one cache, its kept threads given up while nobody looks. */
export function useInboxQueryClient(): QueryClient {
  const [client] = useState(probedInboxQueryClient);
  useEffect(() => trimThreadsWhileHidden(client), [client]);
  return client;
}
