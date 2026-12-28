/** A message's buttons as one group with a fixed place for each: the face, Reply, ⋯. */
import type { ReactElement } from 'react';
import { isInboxNote, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';
import { ReactFace } from '../thread/ReactStrip';
import type { MessageActsRef } from './messageActs';
import './headActs.css';

export function ReplyToMessage({ message, live, acts }: { message: InboxMessageWire; live: boolean; acts: MessageActsRef }) {
  if (!live || (message.author.kind !== 'agent' && (isInboxNote(message) || message.ack_of))) return null;
  return (
    <Tip content="Reply">
      <button type="button" className="ib-mut" onPointerDown={() => acts.current.quoteAtPress(message.id)} onClick={() => acts.current.replyToMessage(message)} aria-label="Reply" data-message-reply={message.id} data-tip="Reply">
        <Icon name="reply" size={15} />
      </button>
    </Tip>
  );
}

export function HeadActsGroup({ message, live, face, acts, more }: { message: InboxMessageWire; live: boolean; face: 'plain' | 'skills' | null; acts: MessageActsRef; more: ReactElement }) {
  return (
    <span className="ib-msg-acts">
      {message.author.kind === 'agent' && <ReactFace messageId={message.id} face={face} />}
      <ReplyToMessage message={message} live={live} acts={acts} />
      {more}
    </span>
  );
}
