/**
 * The Viewer's parts that a first read of a document does not draw, each
 * loaded as its own chunk on first use (see `./lazyPart`): the comment box
 * (on the first selection or comment), the image lightbox (on the first image
 * opened), the vim overlay (when vim mode is on) and the "Open in" button (a
 * document with a file on this computer). A document opened from a share
 * link paints without them.
 */
import { lazy } from 'react';
import { lazyPart } from './lazyPart';

export const CommentPopover = lazyPart(lazy(async () => ({ default: (await import('./CommentPopover')).CommentPopover })));
export const ImageLightbox = lazyPart(lazy(async () => ({ default: (await import('./ImageLightbox')).ImageLightbox })));
export const VimModeOverlay = lazyPart(lazy(async () => ({ default: (await import('./VimModeOverlay')).VimModeOverlay })));
export const OpenInAppButton = lazyPart(
  lazy(async () => ({ default: (await import('./OpenInAppButton')).OpenInAppButton })),
  (notice) => notice,
);
