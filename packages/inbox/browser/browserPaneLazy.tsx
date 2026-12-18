import type { ComponentProps } from 'react';
import { pressPart } from '../lazyParts';
import type { BrowserPane as Pane } from './BrowserPane';

/** The thread's browser beside it (BrowserPane.tsx): loaded after a press. */
export const BrowserPane = pressPart<ComponentProps<typeof Pane>>(() => import('./BrowserPane').then((mod) => ({ default: mod.BrowserPane })));
