import type { InboxListRow } from '@plannotator/core/inbox-types';

/** A row for a picture of the list that is not one of the person's. */
export function sampleRow(over: Partial<InboxListRow> & Pick<InboxListRow, 'thread_id' | 'subject' | 'section' | 'last_at'>): InboxListRow {
  return {
    project_id: 'prj_sample',
    author: { kind: 'agent', host: 'claude-code', session: 'ses_sample', name: null },
    created_at: over.last_at,
    last_author: 'agent',
    message_count: 3,
    resolved_at: null,
    questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null },
    waiting_on_person: true,
    project: { id: 'prj_sample', name: 'storefront' },
    thread_name: null,
    unread: false,
    answered_not_sent: false,
    waiting_since: null,
    unseen: 0,
    sent: null,
    guide: false,
    ...over,
  };
}
