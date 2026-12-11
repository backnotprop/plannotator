import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';

interface ProgressData {
  available: boolean;
  key: string;
  fingerprints: Record<string, string>;
  viewedFiles: string[];
  suppressedFiles: string[];
}

type ProgressStatus = 'loading' | 'ready' | 'unsupported' | 'error';

type ProgressChange = { path: string; viewed: boolean; fingerprint: string };
type ProgressEdit = { viewed: boolean };

const PROGRESS_TIMEOUT_MS = 5000;
/** The server refuses more than 5000 changes per POST; stay well under it. */
const MAX_CHANGES_PER_REQUEST = 1000;
/** Browsers cap the bodies of ALL keepalive requests a page has in flight at
 * 64 KiB together, and Chromium refuses a request past it before sending it
 * (#4863). Only the flush on page hide uses keepalive, and its requests stay
 * within this share of the cap, leaving room for the page's other keepalive
 * requests (the annotation draft saves on the same events). */
const KEEPALIVE_BUDGET_BYTES = 32 * 1024;

const encoder = new TextEncoder();
/** UTF-8 bytes, which is what the cap counts: a non-ASCII path is longer in
 * bytes than in characters. */
const byteLength = (text: string) => encoder.encode(text).byteLength;

function changesFor(data: ProgressData, edits: Map<string, ProgressEdit>): ProgressChange[] {
  return [...edits].flatMap(([path, { viewed }]) =>
    Object.hasOwn(data.fingerprints, path) ? [{ path, viewed, fingerprint: data.fingerprints[path] }] : []);
}

/** Split changes into request bodies of at most `maxBytes` UTF-8 bytes. A
 * change too large for any such body on its own is left out. */
function bodiesWithin(key: string, changes: ProgressChange[], maxBytes: number) {
  const empty = byteLength(JSON.stringify({ key, changes: [] }));
  const chunks: ProgressChange[][] = [];
  let chunk: ProgressChange[] = [];
  let size = empty;
  for (const change of changes) {
    const bytes = byteLength(JSON.stringify(change));
    if (empty + bytes > maxBytes) continue;
    const added = chunk.length ? bytes + 1 : bytes;
    if (size + added > maxBytes) {
      chunks.push(chunk);
      chunk = [];
      size = empty + bytes;
    } else size += added;
    chunk.push(change);
  }
  if (chunk.length) chunks.push(chunk);
  return chunks.map(chunk => ({ chunk, body: JSON.stringify({ key, changes: chunk }) }));
}

/** Persist explicit mutations, never hydrated state. Requests are serialized so
 * a quick check/uncheck cannot arrive in reverse order. Each captures its own
 * snapshot; neither late loads nor late writes may affect a different review.
 */
export function useReviewProgress({
  snapshotId, contextKey, enabled, setViewedFiles, setSuppressedFiles,
}: {
  snapshotId?: string;
  contextKey: string;
  enabled: boolean;
  setViewedFiles: (files: Set<string>) => void;
  setSuppressedFiles: Dispatch<SetStateAction<Set<string>>>;
}) {
  const snapshot = useMemo(() => ({
    id: enabled ? snapshotId : undefined,
    data: null as ProgressData | null,
    edits: new Map<string, boolean>(),
    pending: new Map<string, { viewed: boolean }>(),
    loading: Promise.resolve(),
    loadVersion: 0,
    status: (enabled && snapshotId ? 'loading' : 'unsupported') as ProgressStatus,
  }), [snapshotId, contextKey, enabled]);
  const active = useRef(snapshot);
  active.current = snapshot;
  const writes = useRef(Promise.resolve());
  const [loaded, setLoaded] = useState<{ snapshot: typeof snapshot; status: ProgressStatus } | null>(null);
  const loadedContext = useRef(contextKey);
  // One toast per failure streak: a success re-arms it, so a later, separate
  // failure is reported again instead of being swallowed for the page lifetime.
  const warned = useRef(false);
  const warn = useCallback(() => {
    if (warned.current) return;
    warned.current = true;
    toast.error('Could not save or restore viewed-file progress');
  }, []);
  const recovered = useCallback(() => { warned.current = false; }, []);

  /** One POST. An edit leaves `pending` only once saved (or refused as
   * invalid), and only if no later edit of the same file replaced it. */
  const post = useCallback(async (
    target: typeof snapshot, chunk: ProgressChange[], edits: Map<string, ProgressEdit>,
    body: string, keepalive: boolean,
  ) => {
    const settle = () => {
      for (const { path } of chunk) {
        if (target.pending.get(path) === edits.get(path)) target.pending.delete(path);
      }
    };
    const response = await fetch(`/api/review-progress?snapshot=${encodeURIComponent(target.id!)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive,
      signal: AbortSignal.timeout(PROGRESS_TIMEOUT_MS),
    });
    if (response.status === 400) {
      // The server rejected the update itself (not a transient failure):
      // retrying the same edits could never succeed, so drop them.
      settle();
      throw new Error('Progress update rejected');
    }
    if (!response.ok) throw new Error('Progress save failed');
    settle();
    recovered();
  }, [recovered]);

  // Saves while the page is open go without keepalive: its 64 KiB cap would
  // refuse a large "mark all viewed" outright, and the page is staying anyway.
  const save = useCallback((target: typeof snapshot, pending: typeof snapshot.pending) => {
    const data = target.data;
    if (!target.id || !data?.available) return;
    const edits = new Map(pending);
    const changes = changesFor(data, edits);
    for (let start = 0; start < changes.length; start += MAX_CHANGES_PER_REQUEST) {
      const chunk = changes.slice(start, start + MAX_CHANGES_PER_REQUEST);
      const body = JSON.stringify({ key: data.key, changes: chunk });
      writes.current = writes.current
        .then(() => post(target, chunk, edits, body, false))
        .catch(warn);
    }
  }, [post, warn]);

  // Bytes of this hook's keepalive bodies still in flight, and the edits they
  // carry, so a second hide event (visibilitychange, then pagehide) neither
  // sends them twice nor pushes the total past the budget.
  const keepaliveBytes = useRef(0);
  const inKeepalive = useRef(new WeakSet<ProgressEdit>());

  /** The page is being hidden and may be closing: the queued saves would be
   * cancelled with it, so send what is still unsaved now, with keepalive,
   * straight away and within the budget. What does not fit is queued as an
   * ordinary save, which completes if the page was only hidden. A keepalive
   * request that fails is sent again without keepalive. */
  const flushOnHide = useCallback(() => {
    const target = active.current;
    const data = target.data;
    if (!target.id || !data?.available || !target.pending.size) return;
    const edits = new Map([...target.pending].filter(([, edit]) => !inKeepalive.current.has(edit)));
    const leftover = new Map(edits);
    for (const { chunk, body } of bodiesWithin(data.key, changesFor(data, edits), KEEPALIVE_BUDGET_BYTES)) {
      const bytes = byteLength(body);
      if (keepaliveBytes.current + bytes > KEEPALIVE_BUDGET_BYTES) break;
      keepaliveBytes.current += bytes;
      const sent = chunk.map(({ path }) => edits.get(path)!);
      for (const { path } of chunk) leftover.delete(path);
      for (const edit of sent) inKeepalive.current.add(edit);
      post(target, chunk, edits, body, true)
        .catch(() => {
          const unsaved = new Map(chunk.flatMap(({ path }) =>
            target.pending.get(path) === edits.get(path) ? [[path, edits.get(path)!] as const] : []));
          save(target, unsaved);
        })
        .finally(() => {
          keepaliveBytes.current -= bytes;
          for (const edit of sent) inKeepalive.current.delete(edit);
        });
    }
    save(target, leftover);
  }, [post, save]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushOnHide();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flushOnHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flushOnHide);
    };
  }, [flushOnHide]);

  const load = useCallback((target: typeof snapshot) => {
    if (!target.id) return;
    const version = ++target.loadVersion;
    target.status = 'loading';
    setLoaded({ snapshot: target, status: 'loading' });
    // Keep current state until a successful load. Failed/unsupported endpoints
    // retain the draft fallback, and a later mutation or flush retries errors.
    target.loading = fetch(`/api/review-progress?snapshot=${encodeURIComponent(target.id)}`, {
      signal: AbortSignal.timeout(PROGRESS_TIMEOUT_MS),
    })
      .then(async response => {
        if (response.status === 404) return { available: false } as ProgressData;
        if (!response.ok) throw new Error('Progress load failed');
        return await response.json() as ProgressData;
      })
      .then(data => {
        if (active.current !== target || target.loadVersion !== version) return;
        target.data = data;
        target.status = data.available ? 'ready' : 'unsupported';
        recovered();
        setLoaded({ snapshot: target, status: target.status });
        if (!data.available) return;
        const viewed = new Set(data.viewedFiles);
        for (const [path, checked] of target.edits) {
          if (checked) viewed.add(path);
          else viewed.delete(path);
        }
        setViewedFiles(viewed);
        const sameContext = loadedContext.current === contextKey;
        loadedContext.current = contextKey;
        setSuppressedFiles(previous => {
          // An explicit "come back to this" survives an in-session refresh,
          // even when changed content invalidates the durable viewed mark.
          const suppressed = new Set(sameContext ? [...previous, ...data.suppressedFiles] : data.suppressedFiles);
          for (const [path, checked] of target.edits) {
            if (checked) suppressed.delete(path);
            else suppressed.add(path);
          }
          return suppressed;
        });
        save(target, target.pending);
      })
      .catch(() => {
        if (active.current !== target || target.loadVersion !== version) return;
        target.status = 'error';
        setLoaded({ snapshot: target, status: 'error' });
        warn();
      });
  }, [contextKey, setViewedFiles, setSuppressedFiles, save, warn, recovered]);

  useEffect(() => {
    load(snapshot);
    return () => { snapshot.loadVersion++; };
  }, [snapshot, load]);

  const persistViewed = useCallback((paths: string[], viewed: boolean) => {
    const target = active.current;
    const edits = new Map(paths.map(path => [path, { viewed }]));
    for (const [path, edit] of edits) {
      target.edits.set(path, viewed);
      target.pending.set(path, edit);
    }
    if (target.status === 'error') load(target);
    else save(target, edits);
  }, [save, load]);

  const flush = useCallback(async () => {
    const target = active.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    try {
      await Promise.race([
        (async () => {
          if (target.status === 'error') load(target);
          await target.loading;
          await writes.current;
          // A failed POST keeps its pending edits for one retry within this
          // flush's budget. Existing writes remain ordered and snapshot-bound.
          if (!expired) save(target, target.pending);
          await writes.current;
        })(),
        new Promise<void>(resolve => {
          // Bound the entire queue, not just each request: several stalled
          // writes must not hold up switching, submitting or closing a review.
          timer = setTimeout(() => {
            expired = true;
            warn();
            resolve();
          }, PROGRESS_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }, [load, save, warn]);

  return {
    status: loaded?.snapshot === snapshot ? loaded.status : snapshot.status,
    persistViewed,
    flush,
  };
}
