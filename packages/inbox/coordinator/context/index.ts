import type { ComponentType } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../../shared/inbox/coordinator-types';

export interface CoordinatorContextProps {
  coordinator: InboxCoordinator;
  thread: InboxThread;
  visible: boolean;
  phone: boolean;
}

/** The Context tab's panel. Until it is set, the bar has no Context tab. */
export const CoordinatorContext: ComponentType<CoordinatorContextProps> | null = null;
