import { parseLfsPointerDiff } from '@plannotator/core/diff-paths';
import type { DiffFileStatus } from '../../types';
import type { ReviewImageSide } from '../../utils/reviewImage';
import {
  ALL_FILES_IMAGE_MAX_HEIGHT,
  LABELS_OVER_MIN_HEIGHT,
  LABELS_OVER_MIN_WIDTH,
  SIDE_BY_SIDE_MIN_WIDTH,
  sideBySideColumns,
  sideBySidePaneWidth,
  stageLayout,
  type ImageZoom,
  type Size,
} from './geometry';
import type { ImageDiffMode } from './imageDiffSettings';
import type { ImageSizes } from './imageSizes';
import { imageCaption, sizeChange } from './imageWords';
import { IMAGE_META_LINE_HEIGHT, imageErrorRowHeight, imageMetaRowHeight } from './metaRow';
import { knownTooLarge, sidesFor } from './useImageSides';

export const IMAGE_PREVIEW_PADDING = 25;
export const IMAGE_CAPTION_HEIGHT = 24;
export const IMAGE_LABEL_ROW_HEIGHT = 24;
export const IMAGE_ROW_GAP = 12;
/** A side's loading box while its picture's size is not known. */
export const IMAGE_LOADING_BOX_HEIGHT = 160;

/** A Git LFS pointer change whose two pointers name the same object ("contents unchanged", nothing to read). */
export function isLfsUnchangedPatch(patch: string): boolean {
  const lfs = parseLfsPointerDiff(patch);
  return !!lfs?.old && lfs.old.oid === lfs.new?.oid;
}

/**
 * A Git LFS side that cannot be shown: the sizes answer says it has no verified
 * object in the local cache (its image read fails the same check), or it is
 * over the preview limit (the pointer or the sizes answer says so).
 */
function lfsSideFails(sizes: ImageSizes[string] | undefined, side: ReviewImageSide, patch: string): boolean {
  return sizes?.[side]?.unavailable === true || knownTooLarge(patch, { [side]: sizes?.[side]?.bytes })[side] !== undefined;
}

/**
 * A changed Git LFS image none of whose sides can be shown: ImageDiffPreview
 * shows the pointer diff instead of a preview, so the card is laid out (and
 * measured) as a code card.
 */
export function lfsShowsPointerDiff(sizes: ImageSizes[string] | undefined, status: DiffFileStatus, patch: string | undefined): boolean {
  const lfs = patch ? parseLfsPointerDiff(patch) : null;
  if (!patch || !lfs || (lfs.old && lfs.old.oid === lfs.new?.oid)) return false;
  return sidesFor(status).every((side) => lfsSideFails(sizes, side, patch));
}

let scrollbarCache: number | null = null;

/** How much height a horizontal scrollbar takes here: 0 with overlay scrollbars (macOS trackpad), about 15 with classic ones. */
export function scrollbarThickness(): number {
  if (scrollbarCache != null) return scrollbarCache;
  if (typeof document === 'undefined' || !document.body) return 0;
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;top:-9999px;width:100px;height:100px;overflow:scroll;visibility:hidden';
  document.body.appendChild(probe);
  scrollbarCache = Math.max(0, probe.offsetHeight - probe.clientHeight);
  probe.remove();
  return scrollbarCache;
}

/**
 * The drawn height of a picture's box: capped at `maxHeight` (it then scrolls
 * inside), and a horizontal scrollbar under it when it is wider than its column
 * (Actual size) but not capped.
 */
export function imageViewportHeight(stage: Size, columnWidth: number, maxHeight: number, scrollbar: number): number {
  if (stage.height > maxHeight) return maxHeight;
  return stage.height + (stage.width > columnWidth ? scrollbar : 0);
}

/**
 * A side the sizes answer already says cannot be shown: over the preview
 * limit, not readable at all (the sizes route read nothing for it), or a Git
 * LFS side with no verified object here.
 */
export function failingImageSide(entry: ImageSizes[string] | undefined, side: ReviewImageSide, patch?: string): boolean {
  if (!entry) return false;
  if (entry[side]?.unavailable === true) return true;
  if (knownTooLarge(patch, { [side]: entry[side]?.bytes })[side] !== undefined) return true;
  return entry[side] == null;
}

/**
 * The height an image card's preview takes while the sizes answer has not come
 * yet: one column of loading boxes, each with its caption line, and the reason
 * line of a side the patch already says is over the limit. Undefined when every
 * side is over the limit (the card is the oversized notice instead).
 */
export function imageLoadingHeight(status: DiffFileStatus, patch?: string): number | undefined {
  const sides = sidesFor(status);
  const tooLarge = knownTooLarge(patch);
  const over = sides.filter((side) => tooLarge[side] !== undefined).length;
  if (over === sides.length) return undefined;
  const errorRow = imageErrorRowHeight() + IMAGE_CAPTION_HEIGHT;
  const loading = IMAGE_LOADING_BOX_HEIGHT + IMAGE_CAPTION_HEIGHT;
  return IMAGE_PREVIEW_PADDING + over * errorRow + (sides.length - over) * loading + (sides.length - 1) * IMAGE_ROW_GAP;
}

/**
 * The height an image card's preview takes once drawn, from the sizes alone,
 * at content width `width`. Undefined when the sizes cannot say.
 * Must match ImageDiffPreview row for row.
 */
export function imagePreviewHeight(options: {
  sizes: ImageSizes[string] | undefined;
  status: DiffFileStatus;
  patch?: string;
  width: number;
  mode: ImageDiffMode;
  zoom: ImageZoom;
  dpr: number;
  scrollbar?: number;
  /** Show differences is on (and this browser can): Swipe / Onion keep room for "% of pixels differ". */
  differences?: boolean;
  /** The server previews Git LFS images (`lfsImagePreviewAvailable`). */
  lfs?: boolean;
  /** The sizes answer for this snapshot is still to come: a card it has not sized yet draws its loading boxes. */
  pending?: boolean;
}): number | undefined {
  const { sizes, status, width } = options;
  const scrollbar = options.scrollbar ?? 0;
  if (width <= 0) return undefined;
  // Both pointers name one object: no picture is read, the card is its one caption line.
  if (options.lfs && options.patch && isLfsUnchangedPatch(options.patch)) return IMAGE_PREVIEW_PADDING + IMAGE_CAPTION_HEIGHT;
  // No Git LFS side can be shown (no object here, or over the limit): the card shows the pointer diff instead.
  if (options.lfs && lfsShowsPointerDiff(sizes, status, options.patch)) return undefined;
  if (!sizes) return options.pending ? imageLoadingHeight(status, options.patch) : undefined;
  const sideSize = (side: ReviewImageSide): Size | null => {
    const entry = sizes[side];
    return entry?.width && entry.height ? { width: entry.width, height: entry.height } : null;
  };
  const sides = sidesFor(status);
  // A Git LFS side the answer left out is still read by the card: not failing, its size unknown.
  const lfsPatch = options.lfs && options.patch && parseLfsPointerDiff(options.patch) ? options.patch : undefined;
  const failing = sides.filter((side) => (lfsPatch ? lfsSideFails(sizes, side, lfsPatch) : failingImageSide(sizes, side, options.patch)));
  const showing = sides.filter((side) => !failing.includes(side));
  // A side that will load but whose size is unknown: nothing to say.
  if (showing.some((side) => sideSize(side) == null)) return undefined;
  const errorRow = imageErrorRowHeight() + IMAGE_CAPTION_HEIGHT;
  if (showing.length === 0) return IMAGE_PREVIEW_PADDING + sides.length * errorRow + (sides.length - 1) * IMAGE_ROW_GAP;
  // "Contents unchanged": one picture, as ImageDiffPreview draws it.
  const unchanged = sides.length === 2 && failing.length === 0 && sizes.new?.same === true;
  const pictured = unchanged ? (['new'] as ReviewImageSide[]) : showing;
  const before = pictured.includes('old') ? sideSize('old') : null;
  const after = pictured.includes('new') ? sideSize('new') : null;
  const comparable = pictured.length === 2;
  const mode = comparable ? options.mode : 'side';
  const canvas = { width: Math.max(before?.width ?? 0, after?.width ?? 0), height: Math.max(before?.height ?? 0, after?.height ?? 0) };
  const columnsFit = comparable && sideBySideColumns(canvas, width);
  const column = sideBySidePaneWidth(width, columnsFit);
  const layout = stageLayout({
    old: before,
    new: after,
    available: { width: column, height: ALL_FILES_IMAGE_MAX_HEIGHT },
    zoom: options.zoom,
    dpr: options.dpr,
  });
  const box = Math.min(layout.stage.height, ALL_FILES_IMAGE_MAX_HEIGHT);
  const labelsAbove = width < SIDE_BY_SIDE_MIN_WIDTH || layout.stage.width < LABELS_OVER_MIN_WIDTH || box < LABELS_OVER_MIN_HEIGHT;
  const labels = labelsAbove ? IMAGE_LABEL_ROW_HEIGHT : 0;
  const drawn = imageViewportHeight(layout.stage, mode === 'side' ? column : width, ALL_FILES_IMAGE_MAX_HEIGHT, scrollbar);
  if (mode === 'swipe' || mode === 'onion') {
    // The info row wraps: its height at this width, laid out as ImageDiffPreview draws it.
    const row = imageMetaRowHeight(
      {
        mode,
        before: imageCaption(null, before, sizes.old!.bytes),
        after: imageCaption(null, after, sizes.new!.bytes),
        delta: sizeChange(before, after, sizes.old!.bytes, sizes.new!.bytes),
        sizesDiffer: !!before && !!after && (before.width !== after.width || before.height !== after.height),
        differences: options.differences === true,
      },
      width,
    );
    const meta = IMAGE_CAPTION_HEIGHT - IMAGE_META_LINE_HEIGHT + row;
    return IMAGE_PREVIEW_PADDING + (mode === 'swipe' ? labels : 0) + drawn + meta;
  }
  const figure = labels + drawn + IMAGE_CAPTION_HEIGHT;
  const figures = columnsFit ? 1 : pictured.length;
  const rows = figures + failing.length;
  return IMAGE_PREVIEW_PADDING + figures * figure + failing.length * errorRow + (rows - 1) * IMAGE_ROW_GAP;
}
