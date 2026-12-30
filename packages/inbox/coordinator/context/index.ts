import type { ComponentType } from 'react';
import { CoordinatorContext as Context, type CoordinatorContextProps } from './CoordinatorContext';

export type { CoordinatorContextProps };
/** The Context tab's panel; the bar shows the tab while it is set. Typed as it may be absent, as the bar reads it. */
export const CoordinatorContext: ComponentType<CoordinatorContextProps> | null = Context;
