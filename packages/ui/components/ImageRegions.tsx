import React, { useMemo } from 'react';
import { imageRegionFileName, imageRegionNumbers, imageRegionSize, isImagePin, parseImageRegion, type ImageRegion } from '@plannotator/core/image-region';
import type { Annotation } from '../types';
import type { NaturalBox, StageRect, ZoomSize, ZoomViewport } from './imageZoom';
import { aroundPin, naturalBoxToStage } from './imageZoom';
import { round } from './media-viewer/chrome';
import { PlaceNote, SentDot } from './media-viewer/PlaceNote';
import { CommentPinIcon } from './CommentPinIcon';
import { getImageSrc } from './ImageThumbnail';

/**
 * The URL a markdown image's src (as written) loads from, the way the
 * document renders it: http(s), data: and blob: as written, anything else
 * through the host's image route relative to `baseDir`. For the crop
 * thumbnails of region cards in the document's annotations panel.
 */
export function loadableImageSrc(src: string, baseDir?: string): string {
  return /^(https?:\/\/|data:|blob:)/i.test(src) ? src : getImageSrc(src, baseDir);
}

/**
 * The pieces of image region comments (#2100, approval
 * "image-region-comments", variant C): the Comment tool, the boxes and pins
 * drawn over the image in the viewer, the crop thumbnail and the card body
 * the annotations panel shows. The lightbox (`ImageLightbox`) composes them.
 */

/** The validated region of an annotation, or null (a malformed region is no region). */
export function regionOf(annotation: Pick<Annotation, 'imageRegion'>): ImageRegion | null {
  return annotation.imageRegion == null ? null : parseImageRegion(annotation.imageRegion);
}

export { imageRegionNumbers };

const ICON = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };

export const ChatIcon: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg {...ICON} width={size} height={size}>
    <path d="M7.5 8.25h9m-9 3H12M3 20.25V6a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 6v9a2.25 2.25 0 0 1-2.25 2.25H7.5L3 20.25Z" />
  </svg>
);

/**
 * A crop of the image showing the region, as a CSS background (no canvas, no
 * second request: the browser reuses the image it already loaded). The crop
 * keeps the region's shape within `maxWidth` × `maxHeight`; a pin's shows the
 * image around it, its spot dotted.
 */
export const RegionThumb: React.FC<{
  src: string;
  region: ImageRegion;
  maxWidth?: number;
  maxHeight?: number;
}> = ({ src, region, maxWidth = 76, maxHeight = 48 }) => {
  const { naturalWidth, naturalHeight } = region;
  const pin = isImagePin(region.box);
  const box = pin ? aroundPin(region.box, { width: naturalWidth, height: naturalHeight }) : region.box;
  const s = Math.min(maxWidth / box.w, maxHeight / box.h);
  const width = Math.max(4, Math.round(box.w * s));
  const height = Math.max(4, Math.round(box.h * s));
  return (
    <div
      aria-hidden="true"
      data-region-thumb=""
      className={`${pin ? 'relative ' : ''}flex-none rounded-[5px] bg-white bg-no-repeat ring-1 ring-border/80`}
      style={{
        width,
        height,
        backgroundImage: `url(${JSON.stringify(src)})`,
        backgroundSize: `${naturalWidth * s}px ${naturalHeight * s}px`,
        backgroundPosition: `${-box.x * s}px ${-box.y * s}px`,
      }}
    >
      {pin && (
        <span
          className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-2 ring-background"
          style={{ left: (region.box.x - box.x + 0.5) * s, top: (region.box.y - box.y + 0.5) * s }}
        />
      )}
    </div>
  );
};

/** The number badge of a region (the same number the box on the image carries). */
export const RegionNumber: React.FC<{ n: number; className?: string }> = ({ n, className = '' }) => (
  <span
    aria-hidden="true"
    className={`inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9.5px] font-bold tabular-nums bg-primary text-primary-foreground ${className}`}
  >
    {n}
  </span>
);

/**
 * What a region card shows in place of a quote: the crop, the file, the
 * box's size in the image's own pixels and the image's line.
 */
export const RegionCardInfo: React.FC<{ region: ImageRegion; thumbSrc?: string | null }> = ({ region, thumbSrc }) => (
  <div className="mb-1.5 flex items-center gap-2.5" data-region-card-info="">
    {thumbSrc && <RegionThumb src={thumbSrc} region={region} />}
    <div className="min-w-0 font-mono text-[10.5px] leading-normal text-muted-foreground">
      <div className="truncate">{imageRegionFileName(region.src)}</div>
      <div className="truncate">
        {imageRegionSize(region)}
        {region.sourceLine !== null && <> · line {region.sourceLine}</>}
      </div>
    </div>
  </div>
);

/** One region drawn on the image. */
export interface RegionBoxItem {
  id: string;
  n: number;
  box: NaturalBox;
  /** Its comment, for the note over its pin. */
  text?: string;
  /** When it was sent: a small dot, its area drawn only when pointed at or picked. */
  sent?: string;
}

const boxStyle = (rect: StageRect, eased: boolean): React.CSSProperties => ({
  position: 'absolute',
  left: rect.left,
  top: rect.top,
  width: rect.width,
  height: rect.height,
  transition: eased ? 'left 180ms cubic-bezier(0.2, 0, 0, 1), top 180ms cubic-bezier(0.2, 0, 0, 1), width 180ms cubic-bezier(0.2, 0, 0, 1), height 180ms cubic-bezier(0.2, 0, 0, 1), opacity 150ms' : 'opacity 150ms',
});

/** The pin's size on the stage, the same at every zoom. */
const PIN = 28;

/**
 * Where a pin's marker stands: its square corner on the spot, its body up and
 * to the right, so the spot itself stays in sight; turned the other way where
 * the stage ends.
 */
function pinPlace(view: ZoomViewport, box: NaturalBox, stage: ZoomSize, eased: boolean): React.CSSProperties {
  const x = view.x + (box.x + 0.5) * view.scale;
  const y = view.y + (box.y + 0.5) * view.scale;
  const flipX = x + PIN + 2 > stage.width;
  const flipY = y - PIN - 2 < 0;
  const square = flipY ? (flipX ? 1 : 0) : flipX ? 2 : 3;
  return {
    position: 'absolute',
    left: flipX ? x - PIN : x,
    top: flipY ? y : y - PIN,
    width: PIN,
    height: PIN,
    borderRadius: [0, 1, 2, 3].map((corner) => (corner === square ? '0px' : `${PIN / 2}px`)).join(' '),
    transition: eased ? 'left 180ms cubic-bezier(0.2, 0, 0, 1), top 180ms cubic-bezier(0.2, 0, 0, 1)' : undefined,
  };
}

/**
 * The boxes and pins over the image, in stage pixels (so a stroke and a badge keep
 * their size at every zoom): the saved regions (numbered, the comment
 * colour), the selected one (ringed, the rest and the image dimmed), the box
 * being drawn (dashed, with its size in the image's own pixels) and the box
 * waiting for its comment (solid, numbered). A pin is a small numbered marker;
 * picking one dims nothing.
 */
export const RegionBoxLayer: React.FC<{
  view: ZoomViewport | null;
  stage: ZoomSize | null;
  eased: boolean;
  regions: readonly RegionBoxItem[];
  selectedId: string | null;
  /** The box being drawn now. */
  draft: NaturalBox | null;
  /** The box waiting for its comment, and its number. */
  pending: { box: NaturalBox; n: number } | null;
  /** Saved boxes take a click (a drag that starts on one moves the image: the stage's); with the Comment tool on, a press draws through them (a pin's marker always takes one). */
  interactive: boolean;
  onPick: (id: string) => void;
  /** The pending box's element, the comment box's anchor. */
  pendingRef?: React.Ref<HTMLDivElement>;
}> = ({ view, stage, eased, regions, selectedId, draft, pending, interactive, onPick, pendingRef }) => {
  if (!view || !stage) return null;
  const anySelected = selectedId !== null && regions.some((r) => r.id === selectedId && !isImagePin(r.box));
  const badge = 'absolute -left-3 -top-3 flex h-[22px] min-w-[22px] items-center justify-center rounded-full px-1 text-[11.5px] font-bold tabular-nums text-primary-foreground bg-primary shadow-[0_0_0_2px_white,0_2px_6px_-2px_rgb(0_0_0/0.4)]';
  const marker = 'flex items-center justify-center text-[11.5px] font-bold leading-none tabular-nums text-primary-foreground border-2 border-white bg-primary shadow-md';
  return (
    <div className="pointer-events-none absolute inset-0" data-region-layer="">
      {regions.map((r) => {
        const selected = r.id === selectedId;
        if (r.sent !== undefined) {
          const pin = isImagePin(r.box);
          const rect = naturalBoxToStage(view, r.box);
          const x = pin ? rect.left + rect.width / 2 : rect.left;
          const y = pin ? rect.top + rect.height / 2 : rect.top;
          return (
            <div
              key={r.id}
              data-region-box={r.id}
              data-region-sent=""
              data-region-selected={selected ? '' : undefined}
              aria-hidden="true"
              onPointerDown={interactive ? undefined : (e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); onPick(r.id); }}
              className={`group/pin absolute left-0 top-0 -ml-2 -mt-2 size-4 cursor-pointer hover:z-[3] ${interactive ? "pointer-events-auto [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-2 [@media(pointer:coarse)]:before:content-['']" : ''} ${selected ? 'z-[1]' : ''}`}
              style={{ transform: `translate(${x}px, ${y}px)`, transition: eased ? 'transform 180ms cubic-bezier(0.2, 0, 0, 1)' : undefined }}
            >
              {!pin && <span className={`pointer-events-none absolute left-2 top-2 rounded-[3px] border-2 border-white/85 shadow-[0_0_0_1px_rgb(0_0_0/0.35)] transition-opacity duration-150 ${selected ? '' : 'opacity-0 group-hover/pin:opacity-100'}`} style={{ width: rect.width, height: rect.height }} />}
              <SentDot selected={selected} />
              {interactive && <PlaceNote text={r.text} sent={r.sent} left={x > stage.width - 280} below={y < 130} />}
            </div>
          );
        }
        if (isImagePin(r.box)) {
          return (
            <div
              key={r.id}
              data-region-box={r.id}
              data-region-pin=""
              data-region-selected={selected ? '' : undefined}
              aria-hidden="true"
              onPointerDown={interactive ? undefined : (e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); onPick(r.id); }}
              className={`group/pin pointer-events-auto cursor-pointer hover:z-[3] ${marker} ${selected ? 'z-[1] outline-2 outline-offset-1 outline-primary' : ''} ${interactive ? "[@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-[11px] [@media(pointer:coarse)]:before:content-['']" : ''}`}
              style={pinPlace(view, r.box, stage, eased)}
            >
              {r.n}
              {interactive && <PlaceNote text={r.text} left={view.x + r.box.x * view.scale > stage.width - 280} below={view.y + r.box.y * view.scale < 150} />}
            </div>
          );
        }
        const rect = naturalBoxToStage(view, r.box);
        return (
          <div
            key={r.id}
            data-region-box={r.id}
            data-region-selected={selected ? '' : undefined}
            aria-hidden="true"
            onClick={interactive ? (e) => { e.stopPropagation(); onPick(r.id); } : undefined}
            className={
              selected
                ? 'group/pin rounded-[3px] border-[3px] border-primary shadow-[0_0_0_9999px_rgb(15_20_30/0.3),0_0_0_6px_color-mix(in_oklch,var(--primary)_30%,transparent)]'
                : `group/pin rounded-[3px] border-2 border-primary bg-primary/10 ${anySelected ? 'opacity-35' : ''}`
            }
            style={{ ...boxStyle(rect, eased), pointerEvents: interactive ? 'auto' : 'none', cursor: interactive ? 'pointer' : undefined }}
          >
            <span className={badge}>
              {r.n}
              {interactive && <PlaceNote text={r.text} left={rect.left > stage.width - 280} below={rect.top < 130} />}
            </span>
          </div>
        );
      })}
      {pending && isImagePin(pending.box) && (
        <div ref={pendingRef} data-region-pending="" data-region-pin="" aria-hidden="true" className={`z-[2] ${marker}`} style={pinPlace(view, pending.box, stage, eased)}>
          {pending.n}
        </div>
      )}
      {pending && !isImagePin(pending.box) && (() => {
        const rect = naturalBoxToStage(view, pending.box);
        return (
          <div ref={pendingRef} data-region-pending="" aria-hidden="true" className="rounded-[3px] border-2 border-primary bg-primary/[0.07]" style={boxStyle(rect, eased)}>
            <span className={badge}>{pending.n}</span>
          </div>
        );
      })()}
      {draft && (() => {
        const rect = naturalBoxToStage(view, draft);
        const below = rect.top + rect.height + 30 <= stage.height;
        return (
          <>
            <div data-region-draft="" aria-hidden="true" className="rounded-[3px] border-2 border-dashed border-primary bg-primary/[0.07]" style={boxStyle(rect, false)} />
            <div
              data-region-size=""
              aria-hidden="true"
              className="absolute whitespace-nowrap rounded-[5px] bg-[rgb(28_32_42/0.88)] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-white"
              style={{
                left: Math.max(4, rect.left + rect.width - 2),
                top: below ? rect.top + rect.height + 8 : Math.max(4, rect.top - 26),
                transform: 'translateX(-100%)',
              }}
            >
              {draft.w} × {draft.h}
            </div>
          </>
        );
      })()}
    </div>
  );
};

/**
 * The Comment tool and, once the image has comments, their count, which opens
 * the drawer.
 */
export const ImageCommentTools: React.FC<{
  on: boolean;
  onToggle: () => void;
  /** False on a read-only document: only the count shows. */
  canDraw: boolean;
  count: number;
  /** Those already sent, muted beside it. */
  sent?: number;
  /** Another image of the viewer has comments: the count stays, as the way to all of them. */
  elsewhere: boolean;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  drawerId: string;
  phone: boolean;
  countRef?: React.Ref<HTMLButtonElement>;
}> = ({ on, onToggle, canDraw, count, sent = 0, elsewhere, drawerOpen, onToggleDrawer, drawerId, phone, countRef }) => {
  const showCount = count > 0 || sent > 0 || elsewhere || drawerOpen;
  if (!canDraw && !showCount) return null;
  const size = phone ? 18 : 15;
  const parts = (
    <>
      {showCount && (
        <button
          ref={countRef}
          type="button"
          data-region-count=""
          aria-expanded={drawerOpen}
          aria-controls={drawerId}
          aria-label={`${count} ${count === 1 ? 'comment' : 'comments'}${sent > 0 ? `, ${sent} sent` : ''}`}
          onClick={onToggleDrawer}
          className={`${round(drawerOpen)} px-3.5`}
        >
          <ChatIcon size={size} />
          {(count > 0 || sent === 0) && count}
          {sent > 0 && <span className="opacity-55">{count > 0 ? `· ${sent}` : sent}</span>}
        </button>
      )}
      {canDraw && (
        <button type="button" data-region-tool="" aria-pressed={on} onClick={onToggle} className={`${round(on)} px-4`}>
          <CommentPinIcon size={size} />
          Comment
        </button>
      )}
    </>
  );
  return (
    <div data-region-strip="" className="flex flex-none items-center gap-2" onPointerDown={(e) => e.stopPropagation()}>
      {parts}
    </div>
  );
};

/** The annotations among `all` that are region comments on the image `src` (as written). */
export function useImageRegionAnnotations(all: readonly Annotation[], src: string | null | undefined): Annotation[] {
  return useMemo(() => {
    if (!src) return [];
    return all.filter((ann) => regionOf(ann)?.src === src).sort((a, b) => a.createdA - b.createdA);
  }, [all, src]);
}

/**
 * The document line an image is written on: its block's first line plus the
 * line breaks before `](src` in the block's text (a paragraph, a list item, a
 * table, a quote's own markdown). The block's first line when the reference
 * cannot be found; null when the block has no line.
 */
export function imageSourceLine(block: { content: string; startLine?: number }, src: string): number | null {
  if (typeof block.startLine !== 'number' || block.startLine < 1) return null;
  let at = imageReferenceIndex(block.content, src);
  if (at < 0) at = block.content.indexOf(src);
  if (at < 0) return block.startLine;
  return block.startLine + (block.content.slice(0, at).match(/\n/g)?.length ?? 0);
}

/**
 * Where the markdown image reference to `src` starts in `text` (`](src)`,
 * `](src "title")`, `](<src>)`), or -1. The src must be the whole reference:
 * `a.png` never matches `](data.png)` or `](a.png.bak)`.
 */
export function imageReferenceIndex(text: string, src: string): number {
  if (!src) return -1;
  for (const opener of [`](${src}`, `](<${src}>`]) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(opener, from);
      if (at < 0) break;
      const next = text.charAt(at + opener.length);
      if (next === ')' || /\s/.test(next)) return at;
      from = at + 1;
    }
  }
  return -1;
}
