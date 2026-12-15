import type { InboxDraft } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';

export type WelcomeValue = Omit<NonNullable<InboxDraft['coordinator_welcome']>, 'folded'>;

export function welcomeOf(c: InboxCoordinator): WelcomeValue {
  return { workers: c.settings?.workers, cloud: c.settings?.cloud, instructions: c.instructions?.text };
}

// An open promotion may have edits when the person sends their first goal instead of pressing Begin.
export const pendingWelcome = new Map<string, () => Promise<void>>();
