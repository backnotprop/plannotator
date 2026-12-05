import React, { useEffect, useLayoutEffect, useState } from 'react';
import type { DiffFileStatus } from '../types';
import { readReviewImageBlob, type ReviewImageData, type ReviewImageSide } from '../utils/reviewImage';
import { ALL_FILES_IMAGE_MAX_HEIGHT, LABELS_OVER_MIN_HEIGHT, LABELS_OVER_MIN_WIDTH, SIDE_BY_SIDE_GAP, SIDE_BY_SIDE_MIN_WIDTH, sideBySideColumns, sideBySidePaneWidth, stageLayout, type Size } from './image-diff/geometry';
import { useImageDiffSettings } from './image-diff/imageDiffSettings';
import { sidesFor, useImageSides, useNearViewport } from './image-diff/useImageSides';
import { SinglePane, StackedStage, StageLabelRow, type StageImage } from './image-diff/ImageStage';
import { peekImageSizes, useRevivedImageSides } from './image-diff/imageSizes';
import { failingImageSide, IMAGE_LOADING_BOX_HEIGHT, imageViewportHeight, lfsShowsPointerDiff, scrollbarThickness } from './image-diff/previewHeight';
import { IMAGE_ERROR_ROW_CLASS, IMAGE_META_ROW_CLASS, imageMetaRowHeight, ONION_SLIDER_CLASS, SIZES_DIFFER_CLASS } from './image-diff/metaRow';
import { computeDifferences, differencesSupported, type DifferenceMask } from './image-diff/differences';
import { describeImageError, imageCaption, sizeChange } from './image-diff/imageWords';
import { parseLfsPointerDiff } from '@plannotator/core/diff-paths';


export interface ImageDiffPreviewProps {
  filePath: string;
  status: DiffFileStatus;
  snapshotId?: string;
  variant: 'single' | 'all-files';
  compact?: boolean;
  fallback: React.ReactNode;
  tooLargeFallback?: React.ReactNode;
  onHeightChange?: () => void;
  patch?: string;
  lfsSupported?: boolean;
  onPreviewChange?: (shown: boolean) => void;
  /**
   * Where the image reads go: absent, code review's own `/api/review-image`. A host with its own routes (the Inbox)
   * passes a fetch that sends `/api/review-image?path=…&side=…&snapshot=…` there; `snapshotId` must then be its own.
   */
  fetchImpl?: typeof fetch;
}


function useWidth(ref: React.RefObject<HTMLDivElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setWidth(el.clientWidth);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function useAccentColor(): string {
  const [color, setColor] = useState('rgb(59 130 246)');
  useEffect(() => {
    const value = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
    if (value) setColor(value);
  }, []);
  return color;
}

export const ImageDiffPreview: React.FC<ImageDiffPreviewProps> = ({
  filePath,
  status,
  snapshotId,
  variant,
  compact = false,
  fallback,
  tooLargeFallback,
  onHeightChange,
  patch,
  lfsSupported = false,
  onPreviewChange,
  fetchImpl,
}) => {
  const lfs = lfsSupported && patch ? parseLfsPointerDiff(patch) : null;
  const lfsUnchanged = !!lfs?.old && lfs.old.oid === lfs.new?.oid;
  const sides = sidesFor(status);
  const [rootRef, visible] = useNearViewport();
  // A side a newer sizes answer can now show (a Git LFS object fetched, then the page refreshed): read again.
  const revived = useRevivedImageSides(snapshotId, filePath);
  const knownEntry = peekImageSizes(snapshotId)?.[filePath];
  // No Git LFS side can be shown (the sizes answer or the pointers say so): the pointer diff from the start.
  const allFailing = !!lfs && lfsShowsPointerDiff(knownEntry, status, patch);
  const { states, markDecodeError } = useImageSides({
    snapshotId,
    filePath,
    status,
    visible: visible && !lfsUnchanged && !allFailing,
    patch,
    knownBytes: { old: knownEntry?.old?.bytes, new: knownEntry?.new?.bytes },
    ...(fetchImpl ? { fetchImpl } : {}),
    revived,
  });
  const [natural, setNatural] = useState<Partial<Record<ReviewImageSide, Size>>>({});
  const settings = useImageDiffSettings();
  const [position, setPosition] = useState(0.5);
  const [opacity, setOpacity] = useState(0.5);
  const [scroll, setScroll] = useState<{ left: number; top: number } | null>(null);
  const [mask, setMask] = useState<DifferenceMask | null>(null);
  const accent = useAccentColor();
  const contentRef = React.useRef<HTMLDivElement>(null);
  const width = useWidth(contentRef);

  const loaded = sides.flatMap((side) => (states[side].state === 'ok' ? [{ side, image: (states[side] as { image: ReviewImageData }).image }] : []));
  const errors = sides.flatMap((side) => (states[side].state === 'error' ? [{ side, error: (states[side] as { error: { reason: string; status: number } }).error }] : []));
  const before = loaded.find((s) => s.side === 'old')?.image;
  const after = loaded.find((s) => s.side === 'new')?.image;
  const known = peekImageSizes(snapshotId)?.[filePath];
  const knownSize = (side: ReviewImageSide): Size | null => {
    const entry = known?.[side];
    return entry?.width && entry?.height ? { width: entry.width, height: entry.height } : null;
  };
  const sizeOf = (side: ReviewImageSide, image?: ReviewImageData): Size | null =>
    image?.width && image?.height ? { width: image.width, height: image.height } : natural[side] ?? knownSize(side);
  const bytesOf = (side: ReviewImageSide, image?: ReviewImageData): number | undefined => image?.bytes ?? known?.[side]?.bytes;
  const beforeSize = sizeOf('old', before);
  const afterSize = sizeOf('new', after);
  const beforeBytes = bytesOf('old', before);
  const afterBytes = bytesOf('new', after);
  // The sizes answer (or, for Git LFS, the pointers) says so before either side loads, so the card is one picture from its first frame.
  const unchanged = lfsUnchanged || (sides.length === 2 && (
    before && after
      ? before.digest === after.digest
      : (known?.new?.same === true && !!known.old) || sides.every((side) => states[side].state === 'unchanged')
  ));
  const comparable = sides.length === 2 && !unchanged && !!beforeSize && !!afterSize && states.old.state !== 'error' && states.new.state !== 'error';
  const mode = comparable ? settings.mode : 'side';
  const maxHeight = variant === 'all-files' ? ALL_FILES_IMAGE_MAX_HEIGHT : 640;
  const narrow = width > 0 && width < SIDE_BY_SIDE_MIN_WIDTH;
  const canvasNatural = { width: Math.max(beforeSize?.width ?? 0, afterSize?.width ?? 0), height: Math.max(beforeSize?.height ?? 0, afterSize?.height ?? 0) };
  const columnsFit = comparable && sideBySideColumns(canvasNatural, width);
  const twoColumns = columnsFit && mode === 'side';
  const paneWidth = sideBySidePaneWidth(width, columnsFit);
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  const sized = comparable || !!(beforeSize ?? afterSize);
  const layout = sized && width > 0
    ? stageLayout({
        old: unchanged ? null : beforeSize,
        new: afterSize ?? (unchanged ? beforeSize : null),
        available: { width: paneWidth, height: maxHeight },
        zoom: settings.zoom,
        dpr,
      })
    : null;
  const dimensionsDiffer = comparable && !!beforeSize && !!afterSize && (beforeSize.width !== afterSize.width || beforeSize.height !== afterSize.height);

  const wantDifferences = comparable && settings.differences && differencesSupported() && !!beforeSize && !!afterSize;
  const diffKey = `${snapshotId ?? ''}|${filePath}|${before?.digest ?? ''}|${after?.digest ?? ''}`;
  useEffect(() => {
    if (!wantDifferences || !before || !after || !beforeSize || !afterSize) {
      setMask(null);
      return;
    }
    let live = true;
    // A host's own route (the Inbox): its page policy refuses `fetch` of the sides' `blob:` URLs, so read them there.
    const read = (side: ReviewImageSide) => (fetchImpl && snapshotId ? { read: () => readReviewImageBlob(snapshotId, filePath, side, fetchImpl) } : {});
    computeDifferences(diffKey, { url: before.url, size: beforeSize, ...read('old') }, { url: after.url, size: afterSize, ...read('new') }).then((result) => {
      if (live) setMask(result);
    });
    return () => {
      live = false;
    };
  }, [wantDifferences, diffKey]);

  let shown: 'preview' | 'fallback' | 'too-large' = snapshotId && !allFailing ? 'preview' : 'fallback';
  if (shown === 'preview' && errors.length === sides.length) {
    if (lfs || errors.every((e) => e.error.reason === 'not-image')) shown = 'fallback';
    else if (tooLargeFallback && errors.every((e) => e.error.reason === 'too-large' && !(e.error as { width?: number }).width)) shown = 'too-large';
  }
  // Reported only once settled (a side shown, or the fallback), so a card that
  // remounts while loading never hides a pointer diff it already gave back.
  const previewSettled = shown !== 'preview' || lfsUnchanged || loaded.length > 0 || sides.some((side) => states[side].state === 'unchanged');
  useEffect(() => {
    if (previewSettled) onPreviewChange?.(shown === 'preview');
  }, [shown, previewSettled, onPreviewChange]);

  const heightChangeRef = React.useRef(onHeightChange);
  heightChangeRef.current = onHeightChange;
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || !heightChangeRef.current) return;
    let last = -1;
    const report = () => {
      const next = el.getBoundingClientRect().height;
      if (next !== last) {
        last = next;
        heightChangeRef.current?.();
      }
    };
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [rootRef, shown]);

  const stageImage = (side: ReviewImageSide, image: ReviewImageData, label: string): StageImage => ({
    url: image.url,
    alt: `${label}: ${filePath}`,
    size: (side === 'old' ? layout?.old : layout?.new) ?? layout?.stage ?? { width: 0, height: 0 },
    onNatural: image.width && image.height ? undefined : (size) => setNatural((prev) => (prev[side]?.width === size.width && prev[side]?.height === size.height ? prev : { ...prev, [side]: size })),
    onError: () => markDecodeError(side),
  });

  if (shown === 'fallback') return <>{fallback}</>;
  if (shown === 'too-large') return <>{tooLargeFallback}</>;

  const sideLabel = (side: ReviewImageSide) => (unchanged ? 'Image' : status === 'added' ? 'Added' : status === 'deleted' ? 'Deleted' : side === 'old' ? 'Before' : 'After');
  const reserve = layout ? undefined : { height: Math.min(maxHeight, IMAGE_LOADING_BOX_HEIGHT) };
  // Placeholders take exactly the room the loaded picture (or its error line) will.
  const scrollbar = scrollbarThickness();
  const boxHeight = (columnWidth: number) => (layout ? imageViewportHeight(layout.stage, columnWidth, maxHeight, scrollbar) : 0);

  const pane = (side: ReviewImageSide) => {
    const state = states[side];
    const image = state.state === 'ok' ? state.image : undefined;
    const label = sideLabel(side);
    return (
      <figure key={side} className="m-0 min-w-0" data-image-side={side}>
        {lfsUnchanged || state.state === 'unchanged' ? null : image && layout ? (
          <SinglePane
            image={stageImage(side, image, label)}
            side={side}
            layout={layout}
            box={(side === 'old' ? layout.old : layout.new) ?? layout.stage}
            maxHeight={maxHeight}
            mask={side === 'new' ? mask : null}
            maskColor={accent}
            label={label}
            labelAbove={labelsAboveImage}
            onScrollPosition={twoColumns ? (left, top) => setScroll({ left, top }) : undefined}
            scrollTo={twoColumns ? scroll : null}
          />
        ) : image ? (
          <img
            src={image.url}
            alt={`${label}: ${filePath}`}
            draggable={false}
            data-image-layer={side}
            className="block max-h-40 max-w-full"
            onLoad={(event) => {
              const el = event.currentTarget;
              setNatural((prev) => (prev[side] ? prev : { ...prev, [side]: { width: el.naturalWidth || 300, height: el.naturalHeight || 150 } }));
            }}
            onError={() => markDecodeError(side)}
          />
        ) : state.state === 'loading' && failingImageSide(known, side, patch) ? (
          // The reason line's own box, so it is exactly as tall as the reason that replaces it.
          <p className={`${IMAGE_ERROR_ROW_CLASS} animate-pulse rounded-sm bg-muted/50 motion-reduce:animate-none`} aria-label="Loading image" data-image-reserved="">
            <span className="invisible">{label}</span>
          </p>
        ) : layout && state.state === 'loading' ? (
          <>
          {labelsAboveImage && <StageLabelRow left={label} />}
          <div
            className="animate-pulse rounded-sm bg-muted/50 motion-reduce:animate-none"
            style={{ width: ((side === 'old' ? layout.old : layout.new) ?? layout.stage).width, height: boxHeight(twoColumns ? paneWidth : width), marginLeft: layout.offsetX }}
            aria-label="Loading image"
            data-image-reserved=""
          />
          </>
        ) : state.state === 'error' ? (
          <p className={`${IMAGE_ERROR_ROW_CLASS} text-muted-foreground`} data-image-error={state.error.reason}>
            {label}: {describeImageError(state.error)}
          </p>
        ) : (
          <div className="animate-pulse rounded-sm bg-muted/50 motion-reduce:animate-none" style={reserve ?? { height: Math.min(maxHeight, IMAGE_LOADING_BOX_HEIGHT) }} aria-label="Loading image" />
        )}
        {/* One line: its pieces are unbreakable and nothing between them is a break opportunity. */}
        <figcaption className="mt-1 text-xs leading-5 text-muted-foreground tabular-nums" data-image-unchanged={unchanged ? '' : undefined}>
          <span className="whitespace-nowrap">{bytesOf(side, image) !== undefined ? imageCaption(null, sizeOf(side, image), bytesOf(side, image)!) : label}</span>
          {side === 'new' && comparable && beforeBytes !== undefined && afterBytes !== undefined && (
            <span data-image-delta="" className="ml-1 whitespace-nowrap">{sizeChange(beforeSize, afterSize, beforeBytes, afterBytes)}</span>
          )}
          {unchanged && <span className="ml-1 whitespace-nowrap">· contents unchanged</span>}
          {image && side === 'new' && differencesText && <span className="ml-1 whitespace-nowrap">· {differencesText}</span>}
        </figcaption>
      </figure>
    );
  };

  const labelsAboveImage = narrow || !layout || layout.stage.width < LABELS_OVER_MIN_WIDTH || Math.min(layout.stage.height, maxHeight) < LABELS_OVER_MIN_HEIGHT;
  const differencesText = mask && comparable
    ? `${((mask.changed / mask.total) * 100).toFixed(mask.changed / mask.total < 0.01 ? 2 : 1)}% of pixels differ`
    : null;
  const stackedMode = comparable && (mode === 'swipe' || mode === 'onion') && !!layout;
  const stacked = stackedMode && before && after;
  // All files: the info row wraps as anywhere, and keeps from the first frame
  // the lines it will take (the "% of pixels differ" item comes later), so the
  // card's height is known before it is drawn. Same layout as the hint's.
  const metaMinHeight = variant === 'all-files' && stackedMode && beforeBytes !== undefined && afterBytes !== undefined
    ? imageMetaRowHeight(
        {
          mode: mode as 'swipe' | 'onion',
          before: imageCaption(null, beforeSize, beforeBytes),
          after: imageCaption(null, afterSize, afterBytes),
          delta: sizeChange(beforeSize, afterSize, beforeBytes, afterBytes),
          sizesDiffer: dimensionsDiffer,
          differences: wantDifferences,
        },
        width,
      )
    : undefined;
  const metaStyle = metaMinHeight ? { minHeight: metaMinHeight } : undefined;

  return (
    <div ref={rootRef} data-image-diff-preview="" data-image-diff-mode={comparable ? mode : 'single'} className="relative border-b border-border px-4 py-3">
      <div ref={contentRef} className="min-w-0">
        {stackedMode && !stacked ? (
          <>
            {mode === 'swipe' && labelsAboveImage && <StageLabelRow left="Before" right="After" width={layout!.stage.width} />}
            <div
              className="animate-pulse rounded-sm bg-muted/50 motion-reduce:animate-none"
              style={{ width: layout!.stage.width, height: boxHeight(width) }}
              aria-label="Loading image"
              data-image-reserved=""
            />
            <div className={IMAGE_META_ROW_CLASS} style={metaStyle}>
              <span className="whitespace-nowrap">Before {beforeBytes !== undefined ? imageCaption(null, beforeSize, beforeBytes) : ''}</span>
            </div>
          </>
        ) : stacked ? (
          <>
            <StackedStage
              mode={mode as 'swipe' | 'onion'}
              before={stageImage('old', before!, 'Before')}
              after={stageImage('new', after!, 'After')}
              layout={layout!}
              maxHeight={maxHeight}
              position={position}
              onPosition={setPosition}
              opacity={opacity}
              mask={mask}
              maskColor={accent}
              labelsAbove={labelsAboveImage}
            />
            <div className={IMAGE_META_ROW_CLASS} style={metaStyle} data-image-meta="">
              <span className="whitespace-nowrap">Before {imageCaption(null, beforeSize, before!.bytes)}</span>
              {mode === 'onion' ? (
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={Math.round(opacity * 100)}
                  onChange={(event) => setOpacity(Number(event.target.value) / 100)}
                  aria-label="After opacity"
                  data-onion-opacity=""
                  className={ONION_SLIDER_CLASS}
                />
              ) : (
                <span aria-hidden="true">→</span>
              )}
              <span className="whitespace-nowrap">After {imageCaption(null, afterSize, after!.bytes)}</span>
              <span data-image-delta="" className="whitespace-nowrap">{sizeChange(beforeSize, afterSize, before!.bytes, after!.bytes)}</span>
              {dimensionsDiffer && (
                <span data-image-sizes-differ="" title="Both images are aligned top left at one scale; neither is stretched" className={SIZES_DIFFER_CLASS}>
                  sizes differ
                </span>
              )}
              {differencesText && <span className="whitespace-nowrap">· {differencesText}</span>}
            </div>
          </>
        ) : (
          <div
            className="grid"
            style={{ gridTemplateColumns: twoColumns ? `${paneWidth}px ${paneWidth}px` : 'minmax(0, 1fr)', columnGap: SIDE_BY_SIDE_GAP, rowGap: 12 }}
          >
            {(unchanged ? (['new'] as ReviewImageSide[]) : sides).map(pane)}
          </div>
        )}
      </div>
    </div>
  );
};
