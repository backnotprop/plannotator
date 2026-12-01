import { createContext, useContext, type ReactNode } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxAttentionOf, inboxAttentionWords } from '@plannotator/core/inbox-conversations';

/** The unified conversation list is drawing its rows (InboxList provides it): rows elsewhere draw exactly what they did. */
export const ConversationRowsContext = createContext(false);

/**
 * What the unified list adds beside a row's title, from the row's own facts: the unread dot's words for a screen
 * reader, the conversation's message count (shown from two messages), and the chip for what waits on the person.
 * Unread and attention are independent, so each draws on its own: a read thread with an open question keeps its chip.
 */
export function ConversationMeta({ row }: { row: InboxListRow }) {
  const on = useContext(ConversationRowsContext);
  if (!on) return null;
  const attention = inboxAttentionWords(inboxAttentionOf(row));
  const count = row.message_count;
  if (count <= 1 && !attention && !row.unread) return null;
  return (
    <span className="ib-conv">
      {row.unread && <span className="ib-sr">Unread. </span>}
      {count > 1 && (
        <span className="ib-conv-n" data-conv-count="">
          <span aria-hidden="true">{count}</span>
          <span className="ib-sr">{count} messages</span>
        </span>
      )}
      {attention && (
        <span className="ib-conv-attn" data-conv-attention="">
          {attention}
        </span>
      )}
    </span>
  );
}

/**
 * The flat list's rows as the unified view draws them: the unified rows' context and mark (the unread dot's CSS), with
 * the view's own end of list (Load more, empty and error states) after the rows. Other views draw the group as before.
 */
export function UnifiedGroup({ unified, bottom, children }: { unified: boolean; bottom?: ReactNode; children: ReactNode }) {
  return (
    <ConversationRowsContext.Provider value={unified}>
      <div className="ib-group" data-section-id="list" data-flat-list="" data-unified={unified ? '' : undefined}>
        {children}
      </div>
      {unified && bottom}
    </ConversationRowsContext.Provider>
  );
}
