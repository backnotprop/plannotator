import { useEffect, useState, useSyncExternalStore } from 'react';

export interface ImageSideSize {
  bytes: number;
  width?: number;
  height?: number;
  /** On the `new` side: its bytes are the `old` side's (the card shows one picture, "contents unchanged"). */
  same?: true;
}

export type ImageSizes = Record<string, Partial<Record<'old' | 'new', ImageSideSize>>>;

export const IMAGE_SIZES_WAIT_MS = 400;

const loaded = new Map<string, ImageSizes>();
const inflight = new Map<string, Promise<ImageSizes>>();
const listeners = new Set<() => void>();

function store(snapshotId: string, sizes: ImageSizes): void {
  loaded.clear();
  loaded.set(snapshotId, sizes);
  for (const listener of [...listeners]) listener();
}

export function peekImageSizes(snapshotId: string | undefined): ImageSizes | undefined {
  return snapshotId ? loaded.get(snapshotId) : undefined;
}

export function primeImageSizes(snapshotId: string | undefined, sizes: ImageSizes | undefined): void {
  if (!snapshotId || !sizes) return;
  inflight.delete(snapshotId);
  store(snapshotId, sizes);
}

export function loadImageSizes(snapshotId: string): Promise<ImageSizes> {
  const done = loaded.get(snapshotId);
  if (done) return Promise.resolve(done);
  const running = inflight.get(snapshotId);
  if (running) return running;
  const task = fetch(`/api/review-image-sizes?snapshot=${encodeURIComponent(snapshotId)}`)
    .then((response) => (response.ok ? response.json() : { sizes: {} }))
    .then((body: { sizes?: ImageSizes }) => body.sizes ?? {})
    .catch(() => ({}) as ImageSizes)
    .then((sizes) => {
      inflight.delete(snapshotId);
      store(snapshotId, sizes);
      return sizes;
    });
  inflight.set(snapshotId, task);
  return task;
}

export function resetImageSizesForTests(): void {
  loaded.clear();
  inflight.clear();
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

export function useImageSizesReady(snapshotId: string | undefined, needed: boolean): boolean {
  const [ready, setReady] = useState(() => !needed || !snapshotId || loaded.has(snapshotId));
  useEffect(() => {
    if (!needed || !snapshotId || loaded.has(snapshotId)) {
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
