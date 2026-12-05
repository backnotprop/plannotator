import { useEffect, useRef, useState } from 'react';
import {
  fetchReviewImage,
  peekReviewImage,
  peekSettledReviewImage,
  retainReviewImageUrl,
  type ReviewImageData,
  type ReviewImageError,
  type ReviewImageResult,
  type ReviewImageSide,
} from '../../utils/reviewImage';
import type { DiffFileStatus } from '../../types';
import { MAX_REVIEW_IMAGE_PREVIEW_BYTES, oversizedReviewStubBytes, parseLfsPointerDiff } from '@plannotator/core/diff-paths';

export function knownTooLarge(patch: string | undefined, knownBytes?: Partial<Record<ReviewImageSide, number>>): Partial<Record<ReviewImageSide, number>> {
  const sizes = patch ? oversizedReviewStubBytes(patch) : null;
  // A changed Git LFS pointer names its object's size: a side over the limit is known before any read.
  const lfs = patch ? parseLfsPointerDiff(patch) : null;
  const lfsSizes = lfs && lfs.old?.oid !== lfs.new?.oid ? lfs : null;
  const out: Partial<Record<ReviewImageSide, number>> = {};
  for (const side of ['old', 'new'] as const) {
    const bytes = sizes?.[side] ?? lfsSizes?.[side]?.size ?? knownBytes?.[side];
    if (typeof bytes === 'number' && bytes > MAX_REVIEW_IMAGE_PREVIEW_BYTES) out[side] = bytes;
  }
  return out;
}

export type SideState =
  | { state: 'loading' }
  | { state: 'unchanged' }
  | { state: 'ok'; image: ReviewImageData }
  | { state: 'error'; error: ReviewImageError };

export const sidesFor = (status: DiffFileStatus): ReviewImageSide[] =>
  status === 'added' ? ['new'] : status === 'deleted' ? ['old'] : ['old', 'new'];

const settledState = (result: ReviewImageResult): SideState =>
  result.ok ? (result.image ? { state: 'ok', image: result.image } : { state: 'unchanged' }) : { state: 'error', error: result.error };

/** What this side already is in this snapshot, so a card that comes back draws it at once; undefined while unknown. */
function knownState(snapshotId: string, path: string, side: ReviewImageSide): SideState | undefined {
  const cached = peekReviewImage(snapshotId, path, side);
  if (cached) return { state: 'ok', image: cached };
  const settled = peekSettledReviewImage(snapshotId, path, side);
  return settled ? settledState(settled) : undefined;
}

function initialState(snapshotId: string | undefined, path: string, side: ReviewImageSide, tooLarge?: number): SideState {
  if (tooLarge !== undefined) return { state: 'error', error: { status: 413, reason: 'too-large', bytes: tooLarge } };
  return (snapshotId ? knownState(snapshotId, path, side) : undefined) ?? { state: 'loading' };
}

function sameState(a: SideState, b: SideState): boolean {
  if (a.state !== b.state) return false;
  if (a.state === 'ok' && b.state === 'ok') return a.image.url === b.image.url;
  if (a.state === 'error' && b.state === 'error') return a.error.reason === b.error.reason && a.error.status === b.error.status;
  return true;
}

export function useNearViewport(): [React.RefObject<HTMLDivElement | null>, boolean] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (visible || !el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);
  return [ref, visible];
}

export function useImageSides(options: {
  snapshotId?: string;
  filePath: string;
  status: DiffFileStatus;
  visible: boolean;
  patch?: string;
  knownBytes?: Partial<Record<ReviewImageSide, number>>;
  fetchImpl?: typeof fetch;
  /** Changes when a newer sizes answer says a side can now be shown (its Git LFS object arrived): the sides are asked again. */
  showable?: string;
}) {
  const { snapshotId, filePath, status, visible, fetchImpl, showable } = options;
  const tooLarge = knownTooLarge(options.patch, options.knownBytes);
  const [states, setStates] = useState<Record<ReviewImageSide, SideState>>(() => ({
    old: initialState(snapshotId, filePath, 'old', tooLarge.old),
    new: initialState(snapshotId, filePath, 'new', tooLarge.new),
  }));

  const oldUrl = states.old.state === 'ok' ? states.old.image.url : undefined;
  const newUrl = states.new.state === 'ok' ? states.new.image.url : undefined;
  useEffect(() => (oldUrl ? retainReviewImageUrl(oldUrl) : undefined), [oldUrl]);
  useEffect(() => (newUrl ? retainReviewImageUrl(newUrl) : undefined), [newUrl]);

  const sidesKey = sidesFor(status).filter((side) => tooLarge[side] === undefined).join(',');
  useEffect(() => {
    if (!snapshotId || !visible || !sidesKey) return;
    const controller = new AbortController();
    for (const side of sidesKey.split(',') as ReviewImageSide[]) {
      const known = knownState(snapshotId, filePath, side);
      if (known) {
        setStates((prev) => (sameState(prev[side], known) ? prev : { ...prev, [side]: known }));
        continue;
      }
      setStates((prev) => ({ ...prev, [side]: { state: 'loading' } }));
      fetchReviewImage(snapshotId, filePath, side, controller.signal, fetchImpl)
        .then((result) => {
          if (controller.signal.aborted) return;
          const next = settledState(result);
          setStates((prev) => ({ ...prev, [side]: next }));
        })
        .catch((error: unknown) => {
          // An abort (the card left, or a newer snapshot took over) has nobody to tell. Any other
          // rejection (the body failing mid-read) settles as unreachable, so the card never stays loading.
          if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) return;
          setStates((prev) => ({ ...prev, [side]: { state: 'error', error: { status: 0, reason: 'network' } } }));
        });
    }
    return () => controller.abort();
  }, [snapshotId, filePath, sidesKey, visible, fetchImpl, showable]);

  const markDecodeError = (side: ReviewImageSide) =>
    setStates((prev) => ({ ...prev, [side]: { state: 'error', error: { status: 200, reason: 'decode' } } }));

  return { states, markDecodeError };
}
