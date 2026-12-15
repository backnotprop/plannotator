// No imports here: apps/inbox/vite.config.ts loads this file in Node (build/inbox-first-list.ts), which cannot resolve the window's modules.
/**
 * Shared by the window and the packed document's first read. Empty since requests a whole list.
 * same=1 allows a delta to omit unchanged fields, apart=1 separates agents beyond the first 40.
 */
export function listPath(since: string, grid: boolean): string {
  return `/api/inbox/threads?archived=exclude&snoozed=exclude&machines=1${grid ? '&grid=1' : ''}&same=1&apart=1&since=${encodeURIComponent(since)}`;
}

export const EVENTS_CHANNEL = 'plannotator-inbox-events';
export const EARLY_FRAMES_MAX = 5000;

export interface ChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

interface EarlyList {
  path: string;
  load?: string;
  controller: AbortController;
  response: Promise<Response>;
  events?: { channel: ChannelLike; frames: unknown[] };
}

const page = globalThis as typeof globalThis & { __inboxFirstList?: EarlyList };
export const earlyLoad = page.__inboxFirstList?.load;

/** The tab starts listening before the snapshot. Keep the same channel through subscription. */
export function takeEarlyEvents() {
  const first = page.__inboxFirstList;
  const events = first?.events;
  if (first) delete first.events;
  return events;
}

/** Only the first list read may use the response. Leave decoding, progress, retries and cursor handling to get(). */
export function readResponse(path: string, load: string, signal?: AbortSignal): Promise<Response> {
  const first = page.__inboxFirstList;
  if (first && path.startsWith('/api/inbox/threads?')) {
    delete page.__inboxFirstList;
    first.events?.channel.close();
    if (path === first.path && !first.events && !signal?.aborted && !first.controller.signal.aborted) {
      signal?.addEventListener('abort', () => first.controller.abort(), { once: true });
      return first.response;
    }
    first.controller.abort();
  }
  return fetch(path, { headers: { Accept: 'application/json', 'X-Plannotator-Load': load }, cache: 'no-store', signal });
}
