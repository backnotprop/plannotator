import type { InboxListRow } from '@plannotator/core/inbox-types';
import type { InboxConversationCounts, InboxConversationFilter } from '@plannotator/core/inbox-conversations';
import { apiGet } from '../api';
import { inboxUrl } from '../inboxUrl';

/** One page of the unified conversation list (`GET /api/inbox/conversations`, shared's inbox/conversations.ts). */
export interface ConversationsPage {
  serverSession: string;
  cursor: number;
  filter: InboxConversationFilter;
  limit: number;
  total: number;
  counts: InboxConversationCounts;
  next_cursor: string | null;
  conversations: InboxListRow[];
}

export interface ConversationsQuery {
  filter: InboxConversationFilter;
  project: string | null;
  agent: string | null;
  limit: number;
  cursor?: string | null;
  /** The merged view: linked machines' threads too. */
  machines?: boolean;
}

/** A page of the unified list: bounded, filtered on the server over every conversation, with the whole set's counters. */
export function readConversations(query: ConversationsQuery, signal?: AbortSignal): Promise<ConversationsPage> {
  const params = new URLSearchParams({ filter: query.filter, limit: String(query.limit) });
  if (query.project) params.set('project', query.project);
  if (query.agent) params.set('agent', query.agent);
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.machines) params.set('machines', '1');
  return apiGet<ConversationsPage>(inboxUrl('/conversations', params.toString()), signal);
}
