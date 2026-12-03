import type { WholeFileText } from './wholeFileText';

/** One file of the diff a reader shows, and how the review reads it. */
export interface ReviewFileContentsRequest {
  path: string;
  oldPath?: string | null;
  base?: string;
  snapshot?: string;
  /**
   * The file's patch in that diff. A PR review sends no snapshot, so another
   * PR of the stack or another diff scope asks the same URL for other text:
   * only readers of the same patch share a read.
   */
  patch: string;
}

interface PendingRead {
  controller: AbortController;
  result: Promise<WholeFileText | null>;
  readers: number;
}

/** Reads still on their way, by URL and then by patch. A settled read leaves at once. */
const pending = new Map<string, Map<string, PendingRead>>();

function forget(url: string, patch: string, entry: PendingRead): boolean {
  const byPatch = pending.get(url);
  if (byPatch?.get(patch) !== entry) return false;
  byPatch.delete(patch);
  if (byPatch.size === 0) pending.delete(url);
  return true;
}

/**
 * Both sides of one file through `/api/file-content` (#4147). Readers that ask
 * while a read of the same file of the same diff is on its way share it (the
 * semantic diff and the all-files view each read every file it supports). A
 * read that has settled, failed or not, is not kept: a later read asks the
 * server again. A reader that stops waiting lets go; the last one aborts the
 * request. Resolves null when the server has no contents (any non-2xx).
 */
export function loadReviewFileContents(
  { path, oldPath, base, snapshot, patch }: ReviewFileContentsRequest,
  signal: AbortSignal,
): Promise<WholeFileText | null> {
  if (signal.aborted) return Promise.reject(signal.reason);
  const params = new URLSearchParams({ path });
  if (oldPath) params.set('oldPath', oldPath);
  if (base) params.set('base', base);
  if (snapshot) params.set('snapshot', snapshot);
  const url = `/api/file-content?${params}`;
  let entry = pending.get(url)?.get(patch);
  if (!entry) {
    const controller = new AbortController();
    const created: PendingRead = {
      controller,
      readers: 0,
      result: fetch(url, { signal: controller.signal })
        .then((res): Promise<WholeFileText> | null => (res.ok ? res.json() : null))
        .finally(() => { forget(url, patch, created); }),
    };
    let byPatch = pending.get(url);
    if (!byPatch) pending.set(url, (byPatch = new Map()));
    byPatch.set(patch, created);
    entry = created;
  }
  const shared = entry;
  shared.readers++;
  return new Promise<WholeFileText | null>((resolve, reject) => {
    let done = false;
    const finish = () => {
      if (done) return false;
      done = true;
      signal.removeEventListener('abort', abort);
      shared.readers--;
      return true;
    };
    const abort = () => {
      if (!finish()) return;
      if (shared.readers === 0 && forget(url, patch, shared)) shared.controller.abort();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    shared.result.then(
      (contents) => { if (finish()) resolve(contents); },
      (error: unknown) => { if (finish()) reject(error); },
    );
  });
}
