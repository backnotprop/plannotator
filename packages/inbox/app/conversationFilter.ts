import { useCallback, useState } from 'react';
import { INBOX_CONVERSATION_FILTERS, type InboxConversationFilter } from '@plannotator/core/inbox-conversations';
import { storage } from '@plannotator/ui/utils/storage';

/** The unified list's quick filter, kept per browser as the list's view is (listView.ts); All removes it. */
export const CONVERSATION_FILTER_COOKIE = 'plannotator-inbox-conversation-filter';

export function readConversationFilter(): InboxConversationFilter {
  try {
    const kept = storage.getItem(CONVERSATION_FILTER_COOKIE);
    return (INBOX_CONVERSATION_FILTERS as readonly (string | null)[]).includes(kept) && kept !== 'all' ? (kept as InboxConversationFilter) : 'all';
  } catch {
    return 'all';
  }
}

/** The quick filter and its setter. */
export function useConversationFilter(): [InboxConversationFilter, (filter: InboxConversationFilter) => void] {
  const [filter, setFilterState] = useState<InboxConversationFilter>(readConversationFilter);
  const setFilter = useCallback((next: InboxConversationFilter) => {
    setFilterState(next);
    try {
      if (next === 'all') storage.removeItem(CONVERSATION_FILTER_COOKIE);
      else storage.setItem(CONVERSATION_FILTER_COOKIE, next);
    } catch {
      // A page with no cookies: the choice holds until it reloads.
    }
  }, []);
  return [filter, setFilter];
}
