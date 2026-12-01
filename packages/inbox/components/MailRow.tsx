import { useId } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxAttentionOf, inboxAttentionWords, inboxConversationUnread, inboxConversationUpdates, inboxRowHosts } from '@plannotator/core/inbox-conversations';
import { notePressPointer, pressRow } from '../starPress';
import { agentName } from '../tags';
import { Icon } from '../icons';
import { rowAgentName } from '../scriptAuthor';
import { PinMark } from '../parts/RowPin';
import { RowTagName, tintProps } from '../parts/RowTint';
import { RowPullsMark } from '../threadPulls/ThreadPulls';
import { GuideMark, LeadLine, previewOf } from './InboxList';
import { BadgeWords, EndedMark, LineCount, RowTime, SnoozedUntil, rowAgent, titleOf } from './rowParts';
import { useRowDragA11y } from './RowMenu';
import { rowHasBadge } from './RowBadge';
import { PickMark } from './PickBar';

/** The participants as a mail list names its senders: the agents in the order they came, then "You" once you replied. */
export function mailNames(row: InboxListRow): string[] {
  const hosts = inboxRowHosts(row);
  // A thread the person started (an addressee, no agent author yet) still names the agent that answers it.
  const names = hosts.length > 0 ? hosts.map((host) => agentName(host)) : [rowAgentName(row, rowAgent(row))];
  if (row.last_author === 'person') names.push('You');
  // The placeholder for an agent with no name says nothing: leave it out and let the project and the marks speak.
  return [...new Set(names)].filter((name) => name !== 'An agent');
}

/** Two names and "+N" for the rest, so the line never grows. */
function whoLine(names: readonly string[]): string {
  return names.length <= 2 ? names.join(', ') : `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
}

/** Where the conversation stands, in the words the groups use, for the rows that wait on someone: the status pill. */
const STATUS: Partial<Record<InboxListRow['section'], { word: string; tone: 'stop' | 'hold' | 'wait' | 'sent' }>> = {
  stopped: { word: 'Stopped on you', tone: 'stop' },
  holding: { word: 'Holding up work', tone: 'hold' },
  waiting: { word: 'Waiting on you', tone: 'wait' },
  sent: { word: 'Sent', tone: 'sent' },
};

export interface MailRowProps {
  row: InboxListRow;
  project: string;
  away: boolean;
  selected: boolean;
  lit: boolean;
  menu: boolean;
  pinned: boolean;
  keys?: string;
  relative: boolean;
  statusMark: boolean;
  noPulls: boolean;
  picking: boolean;
  picked: boolean;
  phone: boolean;
  tint?: Parameters<typeof tintProps>[0];
  tintName?: string;
  tintAlso?: string;
  onOpen: () => void;
  onUnstar?: () => void;
}

/**
 * A conversation as one card, laid out to carry everything the table row did (the Conversations layout): line 1 is
 * who and where (the agents' marks and session, their names, the project) with the time and an unread dot; line 2 the
 * topic with what needs attention beside it; line 3 the latest message (two lines on a computer, one on a phone);
 * line 4 the facts: how many messages the discussion has and how many are new, where it stands (stopped, holding,
 * waiting, sent), the open questions and action items, the pull request, a guided review, an ended session, a tag.
 * Unread is the strong card (a lighter surface, dark bold text), read is quiet. It is the same button as every other
 * row (the thread id, the menu, the swipe, the keys, the hover actions), so every row action is the existing one.
 */
export function MailRow({ row, project, away, selected, lit, menu, pinned, keys, relative, statusMark, noPulls, picking, picked, phone, tint, tintName, tintAlso, onOpen, onUnstar }: MailRowProps) {
  const wordsId = useId();
  const dragA11y = useRowDragA11y(rowHasBadge(row) ? wordsId : undefined);
  const names = mailNames(row);
  const attention = inboxAttentionWords(inboxAttentionOf(row));
  const preview = previewOf(row);
  const count = row.message_count;
  // Loud only when something asks the person (a question, an action item, a review); a status update is a quiet count.
  const loud = inboxConversationUnread(row);
  const quiet = inboxConversationUpdates(row);
  const fresh = loud ? Math.max(row.unseen - quiet, 0) : 0;
  const status = STATUS[row.section];
  return (
    <>
      <button
        type="button"
        className={`ib-mail ${phone ? 'ib-mrow' : 'ib-nrow'}${loud ? ' ib-u' : ''}${selected ? ' ib-sel' : ''}${picked ? ' ib-picked' : ''}`}
        aria-pressed={picking ? picked : undefined}
        aria-current={selected ? 'true' : undefined}
        onPointerDown={notePressPointer}
        onClick={(event) => pressRow(event, row.thread_id, onOpen, onUnstar)}
        data-thread-id={row.thread_id}
        aria-keyshortcuts={keys}
        data-menu={menu ? '' : undefined}
        data-section={row.section}
        data-away={away ? '' : undefined}
        data-lit={lit ? '' : undefined}
        data-mail=""
        aria-describedby={rowHasBadge(row) ? wordsId : undefined}
        {...dragA11y}
        {...tintProps(tint)}
      >
        {picking && phone && <PickMark on={picked} />}
        <span className="ib-mail-l1">
          <LeadLine row={row} project={project} filtered={false} tip={!phone} />
          <span className="ib-mail-who" dir="auto">
            {loud && <span className="ib-sr">Unread. </span>}
            {whoLine(names)}
          </span>
          <span className="ib-mail-t">
            {pinned && <PinMark threadId={row.thread_id} press={!!onUnstar} />}
            <RowTime row={row} relative={relative} />
            {loud && <span className="ib-mail-dot" aria-hidden="true" />}
          </span>
        </span>
        <span className="ib-mail-subj" dir="auto">
          <span className="ib-mail-st">{titleOf(row)}</span>
          {attention && (
            <span className="ib-conv-attn" data-conv-attention="">
              {attention}
            </span>
          )}
        </span>
        {preview && (
          <span className="ib-mail-pv" dir="auto">
            {preview}
          </span>
        )}
        <span className="ib-mail-facts">
          {count > 0 && (
            <span className="ib-mail-fact ib-mail-disc" data-conv-count="">
              <Icon name="comment" size={13} />
              <span aria-hidden="true">{count}</span>
              <span className="ib-sr">
                {count} {count === 1 ? 'message' : 'messages'}
              </span>
              {fresh > 0 && count > 1 && <span className="ib-mail-new">{fresh} new</span>}
              {quiet > 0 && count > quiet && <span className="ib-mail-upd">{quiet} {quiet === 1 ? 'update' : 'updates'}</span>}
            </span>
          )}
          {status && (
            <span className="ib-mail-status" data-tone={status.tone}>
              {status.word}
            </span>
          )}
          <LineCount row={row} status={statusMark} />
          <RowPullsMark threadId={row.thread_id} summary={noPulls ? undefined : row.pulls} />
          <SnoozedUntil row={row} />
          <GuideMark row={row} />
          <EndedMark row={row} />
          <RowTagName tint={tint} tintName={tintName} tintAlso={tintAlso} />
        </span>
      </button>
      <BadgeWords row={row} id={wordsId} />
    </>
  );
}
