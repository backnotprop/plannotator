/**
 * The lightbox's list of a document's images, apart from the lightbox itself:
 * the `Viewer` reads it on every open, and the lightbox (with its zoom stage
 * and comment box) loads as its own chunk the first time an image is opened.
 * `./ImageLightbox` re-exports both names.
 */

import type { MutableRefObject, ReactNode } from 'react';
import type { ImageZoomStageHandle, WheelHintGate, ZoomMode } from './ImageZoomStage';
import type { ZoomSize } from './imageZoom';

/** What the lightbox hands an image that draws its own stage: its zoom, and the stage's handle for its keys and swipe. */
export interface LightboxStageProps {
  stageRef: MutableRefObject<ImageZoomStageHandle | null>;
  mode: ZoomMode;
  onModeChange: (mode: ZoomMode) => void;
  onScaleChange: (scale: number) => void;
  onImageLoad: (size: ZoomSize) => void;
  wheelHint: WheelHintGate;
}

/** One of the ⋯ menu's rows, after the viewer's own: a press, or a link that downloads. */
export interface LightboxAction {
  label: string;
  onSelect?: () => void;
  href?: string;
  download?: string;
  attributes?: Record<`data-${string}`, string>;
}

/** A film in the viewer, played over its own timeline (media-viewer/FilmStage.tsx, loaded with the first one). */
export interface LightboxFilm {
  src: string;
  /** Names this version of the film: its frames are kept under it. Absent: `src`. */
  key?: string;
  /** Its length and shape, when the host knows them before the film does. */
  span?: number;
  ratio?: number;
  rate?: number;
  onRate?: (rate: number) => void;
  from?: () => Element | null;
}

/** One image of a document, for the lightbox's stepping (`images`). */
export interface LightboxImage {
  /** What it is, whatever its place in `images` and its `src`: a list that changes while the viewer is open keeps it open. Absent: its `writtenSrc`, else its `src`. */
  id?: string;
  src: string;
  alt: string;
  /** What the viewer calls the image (a picture choice: "B · Quiet hover menu"). Absent: the file name its src names. */
  name?: string;
  /** Draws the zoom stage itself (two pictures to compare), with what the lightbox keeps of it. */
  stage?: (zoom: LightboxStageProps) => ReactNode;
  /** It is a film: `src` is not drawn. */
  film?: LightboxFilm;
  /** The small one on the page it opens from and goes back into. */
  from?: () => Element | null;
  /** Its own size, when the host knows it: the small one stands in, sharp enough or not, until the large one is here. */
  size?: ZoomSize;
  /** Its rows in ⋯. */
  actions?: readonly LightboxAction[];
  /** The host's decision on it (Approve), always in sight. */
  verdict?: ReactNode;
  /** This image's own control in the header. */
  tools?: ReactNode;
  /** The heading the image sits under ("Options"), for "2 of 4 · in “Options”" and the peek's rows. */
  section?: string | null;
  /**
   * The image's src AS WRITTEN in the markdown (not the URL the browser
   * loads), its document line and its block: what a comment on part of the
   * image records (#2100). Absent: the image takes no region comments.
   */
  writtenSrc?: string;
  /** Names the bytes shown. An unsent comment put back on others than it was written on is kept inside them. Absent: not known. */
  version?: string;
  /** What its unsent comment is kept under. Absent: `writtenSrc`. */
  draftScope?: string;
  line?: number | null;
  blockId?: string;
}

/**
 * Every image a rendered document shows, in document order, each with the
 * heading it sits under: what the lightbox steps through (plan review and
 * annotate's light version of the Inbox's one viewer, approval
 * "inbox-image-viewer"). Only images that open the lightbox count
 * (`.cursor-zoom-in`, or `[data-zoomable]`: a question card's picture
 * choices, whose picture picks and whose separate zoom button opens it).
 */
export function collectDocumentImages(container: ParentNode | null, markdownOnly = false): LightboxImage[] {
  if (!container) return [];
  const out: LightboxImage[] = [];
  let section: string | null = null;
  for (const el of container.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6, img')) {
    if (el.tagName !== 'IMG') {
      section = (el.textContent ?? '').trim() || section;
      continue;
    }
    const img = el as HTMLImageElement;
    if (!img.classList.contains('cursor-zoom-in') && !img.hasAttribute('data-zoomable')) continue;
    // Inbox document stepping excludes the question card's separate picture viewer.
    if (markdownOnly && (!img.hasAttribute('data-image-src') || img.closest('[data-question-key], [data-question-picture]'))) continue;
    const src = img.getAttribute('src');
    if (!src || (!markdownOnly && out.some((i) => i.src === src))) continue;
    const image: LightboxImage = { src, alt: img.getAttribute('alt') ?? '', section, from: () => (img.isConnected ? img : null) };
    // A markdown image says how it was written (InlineMarkdown's
    // `data-image-src`) and sits in a block: what region comments need.
    const written = img.getAttribute('data-image-src');
    const blockId = img.closest<HTMLElement>('[data-block-id]')?.dataset.blockId;
    if (written && blockId) {
      image.writtenSrc = written;
      image.blockId = blockId;
    }
    out.push(image);
  }
  return out;
}
