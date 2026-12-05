/** Quick Labels persistence via POST /api/inbox/settings (config.json `quickLabels`). */
import type { InboxQuickLabel } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';

export function saveInboxQuickLabels(quickLabels: readonly InboxQuickLabel[] | null): Promise<{ quick_labels: InboxQuickLabel[] | null }> {
  return post<{ quick_labels: InboxQuickLabel[] | null }>(inboxUrl('/settings'), { quick_labels: quickLabels });
}
