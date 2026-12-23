/**
 * The Inbox window's builds point the Viewer's imports of its press-only parts (the comment box, the image lightbox, the
 * vim overlay, the full-screen table, the selection toolbars, the attach-images button) at packages/inbox/viewerParts.tsx, with the share portal's plugin
 * (apps/portal/lazyImports.ts). Every other app keeps them in the Viewer. A build in which one was never redirected
 * fails, so a moved import cannot put them back in the window's first script unnoticed.
 */
import type { Plugin } from 'vite';
import { lazyPartsPlugin, type LazyImport } from '../apps/portal/lazyImports';

const VIEWER = 'packages/ui/components/Viewer.tsx';
const TWIN = 'packages/inbox/viewerParts.tsx';

export const INBOX_VIEWER_PARTS: readonly LazyImport[] = [
  { importer: VIEWER, target: 'packages/ui/components/CommentPopover.tsx', twin: TWIN, chunk: 'CommentPopover' },
  { importer: VIEWER, target: 'packages/ui/components/ImageLightbox.tsx', twin: TWIN, chunk: 'ImageLightbox' },
  { importer: VIEWER, target: 'packages/ui/components/VimModeOverlay.tsx', twin: TWIN, chunk: 'VimModeOverlay' },
  { importer: VIEWER, target: 'packages/ui/components/blocks/TablePopout.tsx', twin: TWIN, chunk: 'TablePopout' },
  { importer: VIEWER, target: 'packages/ui/components/AnnotationToolbar.tsx', twin: TWIN, chunk: 'AnnotationToolbar' },
  { importer: VIEWER, target: 'packages/ui/components/TouchSelectionToolbar.tsx', twin: TWIN, chunk: 'TouchSelectionToolbar' },
  { importer: VIEWER, target: 'packages/ui/components/AttachmentsButton.tsx', twin: TWIN, chunk: 'AttachmentsButton' },
];

export function inboxViewerParts(repoRoot: string): Plugin {
  return lazyPartsPlugin(repoRoot, INBOX_VIEWER_PARTS);
}
