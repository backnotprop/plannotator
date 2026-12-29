/**
 * The Viewer's parts that open on a press (the comment box, the image lightbox, the vim overlay, the full-screen table,
 * the selection toolbars, the attach-images button),
 * for the Inbox window: its builds point the Viewer's imports of them here (build/inbox-viewer-parts.ts), so the
 * window's first script goes without them. Each is warmed once the list is drawn and from then on draws at once; one
 * pressed before that loads as the share portal's does (ui's viewerLazyParts.tsx, whose comment box keeps the keys
 * typed meanwhile).
 */
import { lazy, useEffect, useState, type ComponentType } from 'react';
import * as Later from '@plannotator/ui/components/viewerLazyParts';
import { lazyPart } from '@plannotator/ui/components/lazyPart';
import { useAskAgain } from './askAgain';
import { warmLater } from './lazyParts';
import { useStuckReload } from './stuckPart';

export { collectDocumentImages, hasCommentDraft } from '@plannotator/ui/components/viewerLazyParts';

/** `comesBack`: one that could not arrive is asked for again and drawn once it is in, as a file's view is (lazyParts.tsx Recover). */
function warmed<P extends object>(load: () => Promise<unknown>, Pending: ComponentType<P>, comesBack = false): ComponentType<P> {
  let Ready: ComponentType<P> | null = null;
  let asking: Promise<unknown> | null = null;
  // Asked once warming starts, and again at each open while it is not in (a load that failed on a dropped line).
  const warm = () =>
    (asking ??= load().then(
      (part) => {
        Ready = part as ComponentType<P>;
      },
      (cause: unknown) => {
        asking = null;
        throw cause;
      },
    ));
  warmLater(warm);
  return function Part(props: P) {
    // Each one keeps the way it was first drawn: one open while its chunk arrives never remounts and loses its text.
    const [Drawn, setDrawn] = useState<ComponentType<P>>(() => Ready ?? Pending);
    const [failed, setFailed] = useState(false);
    useEffect(() => {
      if (!Ready) void warm().catch(() => setFailed(comesBack));
    }, []);
    useAskAgain(failed ? 'part' : null, useStuckReload(warm), () => {
      setFailed(false);
      setDrawn(() => Ready!);
    });
    return <Drawn {...props} />;
  };
}

export const CommentPopover = warmed(() => import('@plannotator/ui/components/CommentPopover').then((mod) => mod.CommentPopover), Later.CommentPopover);
export const ImageLightbox = warmed(() => import('@plannotator/ui/components/ImageLightbox').then((mod) => mod.ImageLightbox), Later.ImageLightbox, true);
export const VimModeOverlay = warmed(() => import('@plannotator/ui/components/VimModeOverlay').then((mod) => mod.VimModeOverlay), Later.VimModeOverlay);
export const TablePopout = warmed(() => import('@plannotator/ui/components/blocks/TablePopout').then((mod) => mod.TablePopout), Later.TablePopout);

// Pressed before it is warm: the share portal's way (ui's lazyPart), from the same import.
const annotationToolbar = () => import('@plannotator/ui/components/AnnotationToolbar').then((mod) => mod.AnnotationToolbar);
const touchSelectionToolbar = () => import('@plannotator/ui/components/TouchSelectionToolbar').then((mod) => mod.TouchSelectionToolbar);
const attachmentsButton = () => import('@plannotator/ui/components/AttachmentsButton').then((mod) => mod.AttachmentsButton);
export const AnnotationToolbar = warmed(annotationToolbar, lazyPart(lazy(async () => ({ default: await annotationToolbar() }))));
export const TouchSelectionToolbar = warmed(touchSelectionToolbar, lazyPart(lazy(async () => ({ default: await touchSelectionToolbar() }))));
export const AttachmentsButton = warmed(attachmentsButton, lazyPart(lazy(async () => ({ default: await attachmentsButton() }))));
