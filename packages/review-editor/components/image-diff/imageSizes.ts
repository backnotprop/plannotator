import { useEffect, useState, useSyncExternalStore } from 'react';
import { forgetSettledReviewImageFailure } from '../../utils/reviewImage';

export interface ImageSideSize {
  bytes: number;
  width?: number;
  height?: number;
  /** On the `new` side: its bytes are the `old` side's (the card shows one picture, "contents unchanged"). */
  same?: true;
  /** A Git LFS side with no verified object in the local cache: it cannot be shown. */
  unavailable?: boolean;
}

export type ImageSizes = Record<string, Partial<Record<'old' | 'new', ImageSideSize>>>;

export const IMAGE_SIZES_WAIT_MS = 400;

const loaded = new Map<string, ImageSizes>();
const inflight = new Map<string, Promise<ImageSizes>>();
/** Snapshots whose inline answer left some sizes to the route (Git LFS reads ran late). */
const partial = new Set<string>();
const listeners = new Set<() => void>();
/** Per path of the current snapshot: how many times a newer answer said a side it could not show can now be shown. */
const revived = new Map<string, number>();

function store(snapshotId: string, sizes: ImageSizes, partialAnswer: boolean): void {
  // A side this snapshot's earlier answer could not show and this one can (its Git LFS
  // object was fetched, then the page refreshed): the failure its card read kept is stale.
  const previous = loaded.get(snapshotId);
  if (!previous) revived.clear();
  else {
    for (const [path, entry] of Object.entries(sizes)) {
      for (const side of ['old', 'new'] as const) {
        if (!previous[path]?.[side]?.unavailable || !entry[side] || entry[side].unavailable) continue;
        forgetSettledReviewImageFailure(snapshotId, path, side);
        revived.set(path, (revived.get(path) ?? 0) + 1);
      }
    }
  }
  loaded.clear();
  partial.clear();
  loaded.set(snapshotId, sizes);
  if (partialAnswer) partial.add(snapshotId);
  for (const listener of [...listeners]) listener();
}

export function peekImageSizes(snapshotId: string | undefined): ImageSizes | undefined {
  return snapshotId ? loaded.get(snapshotId) : undefined;
}

/**
 * The sizes that came with the diff. `partialAnswer`: the server sent what it
 * had read within its budget; the rest follows from the sizes route.
 */
export function primeImageSizes(snapshotId: string | undefined, sizes: ImageSizes | undefined, partialAnswer?: boolean): void {
  if (!snapshotId) return;
  // A refresh of a snapshot already answered (after `git lfs pull` the patch stays the same):
  // what the earlier answer said of a picture holds until a real answer for it arrives, and
  // no mounted hook asks again for the same snapshot, so the route is asked here.
  const earlier = partialAnswer ? loaded.get(snapshotId) : undefined;
  const refresh = partialAnswer && (earlier !== undefined || inflight.has(snapshotId));
  // A route reply can predate this diff, even when the snapshot ID stays the same.
  inflight.clear();
  if (sizes) store(snapshotId, { ...earlier, ...sizes }, partialAnswer === true);
  if (refresh) {
    partial.add(snapshotId);
    void loadImageSizes(snapshotId);
  }
}

export function loadImageSizes(snapshotId: string): Promise<ImageSizes> {
  const done = loaded.get(snapshotId);
  if (done && !partial.has(snapshotId)) return Promise.resolve(done);
  const running = inflight.get(snapshotId);
  if (running) return running;
  const task = fetch(`/api/review-image-sizes?snapshot=${encodeURIComponent(snapshotId)}`)
    .then((response) => (response.ok ? response.json() : { sizes: {} }))
    .then((body: { sizes?: ImageSizes }) => body.sizes ?? {})
    .catch(() => ({}) as ImageSizes)
    .then((answer): ImageSizes => {
      if (inflight.get(snapshotId) !== task) return loaded.get(snapshotId) ?? {};
      inflight.delete(snapshotId);
      // The route answers for every image; a failed one keeps what the diff already brought.
      const sizes = { ...loaded.get(snapshotId), ...answer };
      store(snapshotId, sizes, false);
      return sizes;
    });
  inflight.set(snapshotId, task);
  return task;
}

export function resetImageSizesForTests(): void {
  loaded.clear();
  inflight.clear();
  partial.clear();
  revived.clear();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The current sizes for `snapshotId`; re-renders when a later answer (the sizes route) replaces them. */
export function useImageSizes(snapshotId: string | undefined): ImageSizes | undefined {
  return useSyncExternalStore(subscribe, () => peekImageSizes(snapshotId), () => peekImageSizes(snapshotId));
}

/**
 * Changes only when a newer answer for this snapshot says a side of `path` it
 * could not show can now be shown (its Git LFS object was fetched, then the
 * page refreshed), so the card reads that side again. An ordinary answer
 * arriving re-renders no card.
 */
export function useRevivedImageSides(snapshotId: string | undefined, path: string): number {
  const read = () => (snapshotId && loaded.has(snapshotId) ? revived.get(path) ?? 0 : 0);
  return useSyncExternalStore(subscribe, read, read);
}

const settled = (snapshotId: string) => loaded.has(snapshotId) && !partial.has(snapshotId);

/** The sizes for this snapshot are still to come (none yet, or the diff brought only some). */
export function imageSizesPending(snapshotId: string | undefined): boolean {
  return !!snapshotId && !settled(snapshotId);
}

export function useImageSizesReady(snapshotId: string | undefined, needed: boolean): boolean {
  const [ready, setReady] = useState(() => !needed || !snapshotId || settled(snapshotId));
  useEffect(() => {
    if (!needed || !snapshotId || settled(snapshotId)) {
      setReady(true);
      return;
    }
    setReady(false);
    let live = true;
    const timer = setTimeout(() => live && setReady(true), IMAGE_SIZES_WAIT_MS);
    loadImageSizes(snapshotId).then(() => {
      if (live) setReady(true);
    });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [snapshotId, needed]);
  return ready;
}
