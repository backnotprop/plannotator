import type { ComponentProps } from 'react';
import { lazyPart, warmLater } from '../lazyParts';
import type { AttachmentPane } from './AttachmentPane';

/**
 * The file pane (AttachmentPane.tsx, with the HTML viewer and the comment tools): its own chunk, warmed once the list
 * is drawn. Until it is in, the thread shows the pane it shows while a file loads (FilePanePending).
 */
export const AttachmentPanePart = lazyPart<ComponentProps<typeof AttachmentPane>>(() => import('./AttachmentPane').then((mod) => ({ default: mod.AttachmentPane })));
warmLater(AttachmentPanePart.preload);
