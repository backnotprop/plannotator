/**
 * The lightbox's list of a document's images, apart from the lightbox itself:
 * the `Viewer` reads it on every open, and the lightbox (with its zoom stage
 * and comment box) loads as its own chunk the first time an image is opened.
 * `./ImageLightbox` re-exports both names.
 */

/** One image of a document, for the lightbox's stepping (`images`). */
export interface LightboxImage {
  src: string;
  alt: string;
  /** What the viewer calls the image (a picture choice: "B · Quiet hover menu"). Absent: the file name its src names. */
  name?: string;
  /** Drawn instead of the zoom stage (a before and after to compare), told Fit or Actual size. */
  stage?: (zoom: { actual: boolean; onScale: (scale: number) => void }) => import('react').ReactNode;
  /** This image's own control in the header. */
  tools?: import('react').ReactNode;
  /** The heading the image sits under ("Options"), for "2 of 4 · in “Options”" and the peek's rows. */
  section?: string | null;
  /**
   * The image's src AS WRITTEN in the markdown (not the URL the browser
   * loads), its document line and its block: what a comment on part of the
   * image records (#2100). Absent: the image takes no region comments.
   */
  writtenSrc?: string;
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
export function collectDocumentImages(container: ParentNode | null): LightboxImage[] {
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
    const src = img.getAttribute('src');
    if (!src || out.some((i) => i.src === src)) continue;
    const image: LightboxImage = { src, alt: img.getAttribute('alt') ?? '', section };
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
