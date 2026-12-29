import type { ComponentProps } from 'react';
import { lazyPart } from '../lazyParts';
import { whenIdle } from '../fileStage';
import type { GridPage } from './GridPage';

/** Grid's page, its own chunk: fetched once the window is idle while the sidebar shows Grid's row (its switch on). */
export const GridPart = lazyPart<ComponentProps<typeof GridPage>>(() => import('./GridPage').then((mod) => ({ default: mod.GridPage })));
export const warmGrid = (): (() => void) => (GridPart.isLoaded() ? () => {} : whenIdle(() => void GridPart.preload().catch(() => {})));
