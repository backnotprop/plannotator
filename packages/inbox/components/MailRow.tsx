import { useId } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { inboxAttentionOf, inboxAttentionWords, inboxRowHosts } from '@plannotator/core/inbox-conversations';
import { notePressPointer, pressRow } from '../starPress';
import { agentName } from '../tags';
import { PinMark } from '../parts/RowPin';
import { tintProps } from '../parts/RowTint';
import { HostMark } from '../icons';
import { rowAgentName } from '../scriptAuthor';
import { BadgeWords, RowTime, rowAgent, titleOf } from './rowParts';
import { useRowDragA11y } from './RowMenu';
import { rowHasBadge } from './RowBadge';
import { PickMark } from './PickBar';

/** The participants as a mail list names its senders: the agents on the thread in the order they came, then "You" once you replied. */
export function mailNames(row: InboxListRow): string[] {
  const hosts = inboxRowHosts(row);
  // A thread the person started (an addressee, no agent author yet) still names the agent that answers it.
  const names = hosts.length > 0 ? hosts.map((host) => agentName(host)) : [rowAgentName(row, rowAgent(row))];
  if (row.last_author === 'person') names.push('You');
  return [...new Set(names)];
}

/** Two names and "+N" for the rest, so the line never grows. */
function whoLine(names: readonly string[]): string {
  return names.length <= 2 ? names.join(', ') : `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
}

export interface MailRowProps {
  tint?: Parameters<typeof tintProps>[0];
  row: InboxListRow;
  project: string;
  away: boolean;
  selected: boolean;
  lit: boolean;
  menu: boolean;
  pinned: boolean;
  keys?: string;
  relative: boolean;
  picking: boolean;
  picked: boolean;
  phone: boolean;
  onOpen: () => void;
  onUnstar?: () => void;
}

/**
 * A conversation as a mail client draws it (the Conversations layout): one card, not a table row. The agent's mark
 * as the sender's picture, who is on the thread with the message count after them, the time and an unread dot, the
 * subject with what needs attention beside it, and the latest message under it. Unread is the strong card (dark,
 * bold) and read is quieter, so a reply from an agent stands out at a glance. The button is what the other rows are
 * to the list (the thread's id, the menu, the swipe, the keys), so every row action works as everywhere else.
 */
export function MailRow({ row, project, away, selected, lit, menu, pinned, keys, relative, picking, picked, phone, onOpen, onUnstar, tint }: MailRowProps) {
  const wordsId = useId();
  const dragA11y = useRowDragA11y(rowHasBadge(row) ? wordsId : undefined);
  const names = mailNames(row);
  const author = rowAgent(row);
  const host = author.kind === 'agent' ? (author.host ?? null) : null;
  const attention = inboxAttentionWords(inboxAttentionOf(row));
  const preview = row.latest_preview?.trim() || null;
  const count = row.message_count;
  return (
    <>
      <button
        type="button"
        className={`ib-mail ${phone ? 'ib-mrow' : 'ib-nrow'}${row.unread ? ' ib-u' : ''}${selected ? ' ib-sel' : ''}${picked ? ' ib-picked' : ''}`}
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
        <span className="ib-mail-av" aria-hidden="true">
          <HostMark host={host} big />
        </span>
        <span className="ib-mail-l1">
          <span className="ib-mail-who" dir="auto">
            {row.unread && <span className="ib-sr">Unread. </span>}
            {whoLine(names)}
            {count > 1 && (
              <span className="ib-mail-n" data-conv-count="">
                <span aria-hidden="true">{count}</span>
                <span className="ib-sr"> {count} messages</span>
              </span>
            )}
            <span className="ib-mail-proj" dir="auto">
              {project}
            </span>
          </span>
          <span className="ib-mail-t">
            {pinned && <PinMark threadId={row.thread_id} press={!!onUnstar} />}
            <RowTime row={row} relative={relative} />
            {row.unread && <span className="ib-mail-dot" aria-hidden="true" />}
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
      </button>
      <BadgeWords row={row} id={wordsId} />
    </>
  );
}
