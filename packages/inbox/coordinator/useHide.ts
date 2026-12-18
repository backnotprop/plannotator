import { useCallback } from 'react';
import type { InboxCoordinatorHidden } from '../../shared/inbox/coordinator-types';
import { composerToast } from '../compose/openComposer';
import { errorToast } from '../toastError';
import { coordinatorWrites } from './coordinatorStore';

/** Hide or Unhide a thread or goal of this coordinator; a refusal puts the row back and says why. */
export function useHide(coordinator: string) {
  return useCallback((kind: InboxCoordinatorHidden['kind'], id: string, hidden: boolean) => {
    coordinatorWrites.hide(coordinator, { kind, id }, hidden)
      .catch((cause) => composerToast(errorToast(cause, 'That did not work; try again.'), 7000));
  }, [coordinator]);
}
