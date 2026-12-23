import type { ComponentProps } from 'react';
import { pressPart } from '../lazyParts';
import type { ReferencedFilePane as Pane } from './ReferencedFilePane';

/** A file a message names, in the pane beside the thread (ReferencedFilePane.tsx, with the viewers): loaded after a press. */
export const ReferencedFilePane = pressPart<ComponentProps<typeof Pane>>(() => import('./ReferencedFilePane').then((mod) => ({ default: mod.ReferencedFilePane })));
