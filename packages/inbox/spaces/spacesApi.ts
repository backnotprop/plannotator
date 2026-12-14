/**
 * The window's reads and writes of local spaces (packages/server/inbox-spaces-routes.ts), through the window's own
 * client (`apiGet`/`apiPost` with `inboxUrl`), so a space a linked computer keeps goes where its id lives once the
 * device door serves spaces. Two parts asking for the same read at once share one request.
 */
import type { Event, PlanState, Recorded } from '@plannotator/shared/inbox/spaces/fold';
import { apiGet, apiPost } from '../api';
import { inboxUrl } from '../inboxUrl';

export interface SpaceRow {
  id: string;
  title: string;
  kind: string;
  stage: PlanState['stage'];
  seq: number;
  updated_at: string;
  origin_thread_id: string | null;
}

export interface SpaceRead {
  id: string;
  seq: number;
  state: PlanState;
  events: Recorded[];
  origin_thread_id: string | null;
  damaged?: { seq: number; reason: string };
}

const inFlight = new Map<string, Promise<unknown>>();
function shared<T>(path: string): Promise<T> {
  const held = inFlight.get(path) as Promise<T> | undefined;
  if (held) return held;
  const asked = apiGet<T>(inboxUrl(path)).finally(() => inFlight.delete(path));
  inFlight.set(path, asked);
  return asked;
}

export const spacesApi = {
  list: (threadId?: string) => shared<{ spaces: SpaceRow[] }>(threadId ? `/spaces?thread_id=${encodeURIComponent(threadId)}` : '/spaces').then((answer) => answer.spaces),
  read: (id: string, since = 0) => shared<SpaceRead>(`/spaces/${encodeURIComponent(id)}${since > 0 ? `?since=${since}` : ''}`),
  post: (id: string, event: Event, key: string) => apiPost<{ seq: number; stage: string; replayed: boolean }>(inboxUrl(`/spaces/${encodeURIComponent(id)}/events`), { event, idempotency_key: key }),
};
