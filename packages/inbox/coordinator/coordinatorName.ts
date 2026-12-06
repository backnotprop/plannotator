/**
 * A coordinator's name, wherever it shows (the presence, the header, the sidebar entry, its page, its folded row in the
 * Inbox list): the person's, else the chat's thread name, else its subject; blank ones skipped. `chat`: the chat's
 * thread or its list row (none: '' until read). Its own small file, so the list's row (in the window's main bundle)
 * never loads the presence.
 */
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';

export const coordinatorName = (coordinator: InboxCoordinator, chat: { thread_name?: string | null; subject?: string | null } | null | undefined): string =>
  coordinator.name?.trim() || chat?.thread_name?.trim() || chat?.subject?.trim() || '';
