import { useEffect, useMemo, useRef, useState } from 'react';
import type { InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { BulkWrites } from '../bulkWrites';
import { ConversationBar } from '../parts/ConversationBar';
import { ConversationMore } from '../parts/ConversationMore';
import type { ListView } from '../listView';
import type { Route } from './route';
import { useConversationFilter } from './conversationFilter';
import { readRow, readRows } from '../data/safeRead';
import { inboxConversationAt } from '@plannotator/core/inbox-conversations';
import { conversationSections, useConversations } from './useConversations';

const activityOf = (row: InboxListRow): string => inboxConversationAt(row);

/**
 * The unified conversation list for the window (inbox/conversations.ts). It serves the whole Inbox or one project
 * while the Conversations view is on; a list scoped by agent, tag or machine, and every other view, keep the sections
 * the window reads as before (`fallback`). Returns the props InboxList takes: its sections (narrowed by the funnel's
 * picks), and the filter bar and the list's end (Load more, the empty and error states) to draw around the rows. While it is on, Mark read (a row's, the
 * picks' and the list menu's) never closes a question (`safeRead.ts`), and the open thread's row stays in a filtered
 * list until the thread is closed, so reading it does not take it from under the person.
 */
export function useUnifiedList(view: ListView, route: Route, merged: boolean, tick: number | null, go: (route: Route) => void) {
  const [filter, setFilter] = useConversationFilter();
  const [agent, setAgent] = useState<string | null>(null);
  const on = view === 'unified' && route.page === 'inbox' && !route.agent && !route.tag && !route.machine && !route.reviews;
  const project = route.project ?? null;
  // An agent picked in the bar belongs to the list it was picked in: another project starts without it.
  useEffect(() => setAgent(null), [project]);
  const list = useConversations({ on, filter, project, agent, machines: merged, tick });
  const open = route.page === 'inbox' ? (route.thread ?? null) : null;
  const key = `${filter}|${project ?? ''}|${agent ?? ''}`;
  const known = useRef<{ key: string; rows: Map<string, InboxListRow> }>({ key, rows: new Map() });
  if (known.current.key !== key) known.current = { key, rows: new Map() };
  for (const row of list.rows) known.current.rows.set(row.thread_id, row);
  const rows = useMemo(() => {
    const kept = open && filter !== 'all' && !list.rows.some((row) => row.thread_id === open) ? known.current.rows.get(open) : undefined;
    return kept ? [...list.rows, kept] : list.rows;
  }, [list.rows, open, filter]);
  const sections = useMemo(() => conversationSections(rows), [rows]);
  // The list is placed by when each thread last needed or involved the person (a status update does not move a row): a new
  // signature of those times sorts it whole again.
  const order = useRef({ signature: '', epoch: 0 });
  const signature = rows.map((row) => `${row.thread_id}@${inboxConversationAt(row)}`).join('|');
  if (order.current.signature !== signature) order.current = { signature, epoch: order.current.epoch + 1 };
  const sort = { epoch: order.current.epoch, keep: null, by: activityOf };
  return (fallback: readonly InboxListSection[], markRead?: (row: InboxListRow) => void, bulk?: BulkWrites, filterShown?: (sections: readonly InboxListSection[]) => readonly InboxListSection[]) => ({
    // The funnel's picks (the window's own filter: project, days, agent, tag, PR, not seen) narrow the rows loaded so far, as
    // they always did; the bar's filters are read on the server over every conversation. The end of the list loads on while
    // the picks leave room.
    sections: on ? (filterShown ? filterShown(sections) : sections) : fallback,
    // The held list (rows keep their place until Show) is for the grouped lists: here a message moves its row to the top at once.
    ...(on
      ? {
          sort,
          notice: null,
          empty: null,
          ...(markRead ? { onMarkRead: (row: InboxListRow) => void readRow(row, markRead) } : {}),
          ...(bulk ? { bulk: { ...bulk, markRead: (picked: readonly InboxListRow[]) => readRows(picked, bulk.markRead), markAllRead: (picked: readonly InboxListRow[]) => readRows(picked, bulk.markAllRead) } as BulkWrites } : {}),
        }
      : {}),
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
              onRetry={list.refresh}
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
