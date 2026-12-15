/**
 * The window's reads and writes of local spaces (packages/server/inbox-spaces-routes.ts), through the window's own
 * client (`apiGet`/`apiPost` with `inboxUrl`). A space lives on the computer that made it: a linked computer's goes
 * through the forward to its device door (`machineOf`, learned from that computer's list rows), as a far thread does.
 * Two parts asking for the same read at once share one request.
 */
import type { Event, PlanState, Recorded } from '@plannotator/shared/inbox/spaces/fold';
import { apiGet, apiPost, InboxApiError } from '../api';
import { inboxUrl, linkedMachineFacts, linkedMachineIds, machineOf, rememberMachine } from '../inboxUrl';
import { newUuid } from '../uuid';

/** A read refused `429 space_busy`: when to ask again (its `Retry-After`; spaceStore.ts reads `afterMs`). */
export class SpaceBusy extends Error {
  constructor(readonly afterMs: number) {
    super('space_busy');
  }
}

export interface SpaceRow {
  id: string;
  title: string;
  kind: string;
  stage: PlanState['stage'];
  seq: number;
  updated_at: string;
  origin_thread_id: string | null;
  /** The linked computer that keeps it; absent: this one. */
  machine?: string;
}

/** One page (`eventsPage`): without `since` the newest and `earlier_events`; with it the first after and `later_events`. */
export interface SpaceRead {
  id: string;
  seq: number;
  state: PlanState;
  events: Recorded[];
  earlier_events?: number;
  later_events?: number;
  origin_thread_id: string | null;
  damaged?: { seq: number; reason: string };
}

const inFlight = new Map<string, Promise<unknown>>();
function shared<T>(url: string): Promise<T> {
  const held = inFlight.get(url) as Promise<T> | undefined;
  if (held) return held;
  let after = 1000;
  const noteBusy = async (response: Response) => {
    if (response.status === 429) after = Math.max(1, Number(response.headers.get('Retry-After')) || 1) * 1000;
    return response;
  };
  const asked = apiGet<T>(url, undefined, noteBusy)
    .catch((cause: unknown) => {
      throw cause instanceof InboxApiError && cause.status === 429 ? new SpaceBusy(after) : cause;
    })
    .finally(() => inFlight.delete(url));
  inFlight.set(url, asked);
  return asked;
}

const spaceUrl = (id: string, rest = '', query?: string) => inboxUrl(`/spaces/${encodeURIComponent(id)}${rest}`, query, machineOf(id));

/** One computer's rows, each named as that computer's; a computer that is away, too old or switched off adds none. */
async function rowsOf(machine: string | null): Promise<SpaceRow[]> {
  const rows = (await shared<{ spaces: SpaceRow[] }>(inboxUrl('/spaces', undefined, machine))).spaces;
  if (!machine) return rows;
  for (const row of rows) rememberMachine([row.id, row.origin_thread_id ?? ''], machine);
  return rows.map((row) => ({ ...row, machine }));
}

/** Keys for writes not yet answered: a resend of the same write (a lost answer) reuses its key, so it lands once. */
const keys = new Map<string, string>();

export const spacesApi = {
  /** This computer's spaces and every linked computer's that is online, newest first; one request per computer. */
  list: async (): Promise<SpaceRow[]> => {
    const far = linkedMachineIds().filter((id) => linkedMachineFacts(id)?.state === 'online');
    const [own, ...others] = await Promise.all([rowsOf(null), ...far.map((id) => rowsOf(id).catch(() => [] as SpaceRow[]))]);
    return [...own!, ...others.flat()].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  },
  /** The spaces a thread links to, asked of the computer that keeps the thread (a link is that computer's own). */
  ofThread: (threadId: string) => {
    const machine = machineOf(threadId);
    return shared<{ spaces: SpaceRow[] }>(inboxUrl('/spaces', `thread_id=${encodeURIComponent(threadId)}`, machine)).then(({ spaces }) => {
      if (machine) for (const row of spaces) rememberMachine([row.id], machine);
      return spaces;
    });
  },
  read: (id: string, page: { since?: number; limit?: number } = {}) =>
    shared<SpaceRead>(spaceUrl(id, '', [page.since !== undefined ? `since=${page.since}` : '', page.limit ? `limit=${page.limit}` : ''].filter(Boolean).join('&') || undefined)),
  post: async (id: string, event: Event) => {
    const write = `${id} ${JSON.stringify(event)}`;
    const key = keys.get(write) ?? newUuid();
    keys.set(write, key);
    const answer = await apiPost<{ seq: number; stage: string; replayed: boolean }>(spaceUrl(id, '/events'), { event, idempotency_key: key });
    keys.delete(write);
    return answer;
  },
};
