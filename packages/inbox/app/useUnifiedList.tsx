import { useMemo, useState } from 'react';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import { ConversationBar } from '../parts/ConversationBar';
import { ConversationMore } from '../parts/ConversationMore';
import type { ListView } from '../listView';
import type { Route } from './route';
import { useConversationFilter } from './conversationFilter';
import { conversationSections, useConversations } from './useConversations';

/**
 * The unified conversation list for the window (inbox/conversations.ts). It serves the whole Inbox or one project
 * while the Conversations view is on; a list scoped by agent, tag or machine, and every other view, keep the sections
 * the window reads as before (`fallback`). Returns the props InboxList takes: its sections, and the filter bar and the
 * list's end (Load more, the empty and error states) to draw around the rows.
 */
export function useUnifiedList(view: ListView, route: Route, merged: boolean, tick: number | null, go: (route: Route) => void) {
  const [filter, setFilter] = useConversationFilter();
  const [agent, setAgent] = useState<string | null>(null);
  const on = view === 'unified' && route.page === 'inbox' && !route.agent && !route.tag && !route.machine && !route.reviews;
  const list = useConversations({ on, filter, project: route.project ?? null, agent, machines: merged, tick });
  const sections = useMemo(() => conversationSections(list.rows), [list.rows]);
  const project = route.project ?? null;
  return (fallback: readonly InboxListSection[]) => ({
    sections: on ? sections : fallback,
    // The held list (rows keep their place until Show) is for the grouped lists: here a message moves its row to the top at once.
    ...(on ? { sort: undefined, notice: null, empty: null } : {}),
    unified: on
      ? {
          top: <ConversationBar filter={filter} onFilter={setFilter} counts={list.counts} project={project} onProject={(next) => go({ page: 'inbox', project: next, thread: route.thread })} agent={agent} onAgent={setAgent} />,
          bottom: (
            <ConversationMore
              loaded={list.rows.length}
              total={list.total}
              hasMore={list.hasMore}
              loading={list.loading}
              loadingMore={list.loadingMore}
              error={list.error}
              filtered={filter !== 'all' || project !== null || agent !== null}
              filter={filter}
              onMore={list.loadMore}
              onClear={() => {
                setFilter('all');
                setAgent(null);
                if (project) go({ page: 'inbox', project: null, thread: route.thread });
              }}
            />
          ),
        }
      : undefined,
  });
}
