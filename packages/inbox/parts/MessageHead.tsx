import { isInboxNote, type InboxMessageWire } from '@plannotator/core/inbox-types';
import type { ReactNode } from 'react';
import { AttachmentsCount } from '../components/AttachmentTiles';
import { MessageMenu, type CopyMenuHost } from '../components/CopyMenus';
import { SessionEndedMark } from '../components/ReplyRoute';
import { Tip } from '../components/Tip';
import { AuthorMark, Icon } from '../icons';
import { CoordinatorNoteMark } from '../coordinator/CoordinatorStillFace';
import { useStatusOnTop } from '../coordinator/statusOnTop';
import type { AuthorMenu } from '../thread/authorNames';
import { labelledAuthorName } from './AuthorName';
import { authorMenuName } from './AuthorNameMenu';
import { OwnStartTile, useOwnStartName } from './ownStartMark';
import { SuperMessageMark } from '../super/rowLook';
import { ReactFace } from '../thread/ReactStrip';
import type { MessageActsRef } from './messageActs';

export type MessageHeadData = {
  message: InboxMessageWire;
  coordinatorReply?: boolean;
  phone: boolean;
  one: boolean;
  isNew: boolean;
  revealed: boolean;
  time: string;
  fullWhen: string;
  name: string;
  nameSaid: string;
  nameTip: string;
  named: string | null;
  kind: string | null;
  /** The quiet part after the name: the session's label, else the model it ran on (thread/speaker.ts `speakerWords`). */
  authorLabel: string | null;
  /** The name as the agent's menu (parts/AuthorNameMenu.tsx), or null: plain text. */
  nameMenu: AuthorMenu | null;
  folder: string;
  toLabel: string;
  ended: boolean;
  tagNames: string | null;
  fileCount: number;
  filesOpen: boolean;
  changed: number;
  live: boolean;
  /** The reaction face in the head's buttons (thread/ReactStrip.tsx): `plain` offers every emoji, `skills` only skill ones; null, none (off a phone its place is still kept on an agent's message; the person's has none). */
  face: 'plain' | 'skills' | null;
  /** No face on this head: the thread's title carries its one agent's (thread/soleFace.ts). */
  faceOff?: boolean;
  acts: MessageActsRef;
  copy: { readonly current: CopyMenuHost };
};

/**
 * A message's mark, open or folded: an agent's its face; a coordinator's (its stored `coordinator_note`, never its
 * words) the coordinator's face; the person's the reply arrow. In a coordinator's chat its agent's status mark is on
 * the chat's top face instead (coordinator/statusOnTop.ts).
 */
export function HeadMark({ message, off }: { message: InboxMessageWire; off?: boolean }) {
  const onTop = useStatusOnTop(message.author.kind === 'agent' ? message.author.session : null);
  const own = useOwnStartName(message.author.kind === 'agent' ? message.author.session : null);
  // Its box kept empty (inbox.css `[data-face-off]`): the name stays where it was, and a later face moves nothing.
  if (off) return <span className="ib-mk ib-big" data-face-off="" aria-hidden="true" />;
  if (own) return <OwnStartTile name={own} />;
  if (message.author.kind === 'agent') {
    const mark = <AuthorMark author={message.author} big noStatus={onTop} />;
    // A super thread's event: its source's logo (super/rowLook.tsx), never by the host's name alone.
    return message.super_event ? <SuperMessageMark event={message.super_event} otherwise={mark} /> : mark;
  }
  // The person's assistant passing their words on: its own mark, as its own messages show it.
  if (message.coordinator_note?.kind === 'assistant') return <AuthorMark author={{ kind: 'agent', host: message.coordinator_note.host, session: message.coordinator_note.coordinator, name: message.coordinator_note.name }} big noStatus />;
  if (message.coordinator_note) return <CoordinatorNoteMark note={message.coordinator_note} />;
  return (
    <span className="ib-mk ib-big">
      <Icon name="reply" />
    </span>
  );
}

export function drawMessageHead(d: MessageHeadData) {
  const { message, one, isNew, revealed, time, name, named, kind, authorLabel, acts } = d;
  const isAgent = message.author.kind === 'agent';
  const hide = one ? undefined : true;
  const toggle = () => acts.current.toggleMessage(message.id);
  // Design scratch (message-align, 2026-12-16): `data-align` on <html> picks a drawn version; none draws today's.
  const align = typeof localStorage === 'undefined' ? '' : (localStorage.getItem('pn-align-scratch') ?? '');
  if (align && typeof document !== 'undefined') document.documentElement.dataset.align = align;
  const count =
    d.fileCount > 0 ? (
      <AttachmentsCount
        messageId={message.id}
        short={!!align}
        count={d.fileCount}
        changed={d.changed}
        open={d.filesOpen}
        controls={`ib-hatts-${message.id}`}
        onToggle={() => acts.current.setHeaderOpen(message.id, !d.filesOpen)}
        onKeyDown={(event) => acts.current.closeHeaderOnEscape(message.id)(event)}
      />
    ) : null;
  const buttons = (more: ReactNode) => {
    const inner = (
    <>
      {d.live && (isAgent || (!isInboxNote(message) && !message.ack_of)) && (
        <Tip content="Reply">
          <button
            type="button"
            className="ib-mut"
            onPointerDown={() => acts.current.quoteAtPress(message.id)}
            onClick={() => acts.current.replyToMessage(message)}
            aria-label="Reply"
            data-message-reply={message.id}
          >
            <Icon name="reply" size={15} />
          </button>
        </Tip>
      )}
      {!d.phone && isAgent && <ReactFace messageId={message.id} face={d.face} />}
      {more}
    </>
    );
    return align ? <span className="ib-fl-acts">{inner}</span> : inner;
  };
  return (
    <MessageMenu
      phone={d.phone}
      newest={d.copy}
      message={message}
      takeBackOf={() => acts.current.takeBackOf(message)}
      live={d.live}
      head={(more) => (
        <div className="ib-fline ib-is-open" data-open-head="" data-revealed={revealed ? '' : undefined}>
          {!d.coordinatorReply && (
            <>
              {!one && (
                <button type="button" className="ib-fl-hit" data-fold-head="" aria-expanded={true} aria-label={`${d.nameSaid}, ${time}${isNew ? ', new' : ''}. Fold this message`} onClick={toggle} />
              )}
              {/* Only its icon's hover target takes the pointer here (inbox.css): a press on it folds, as the row's does. */}
              <span className="ib-a11y-skip" onClick={one ? undefined : toggle}>
                <HeadMark message={message} off={d.faceOff} />
              </span>
              <Tip content={authorLabel || named ? d.nameTip : one ? name : null} cut={!authorLabel && !named}>
                {d.nameMenu ? (
                  authorMenuName({ menu: d.nameMenu, name, named: !!named, quiet: authorLabel, said: d.nameSaid, phone: d.phone, acts })
                ) : authorLabel ? (
                  labelledAuthorName({ agent: name, label: authorLabel, open: true, hidden: hide, onFold: one ? undefined : toggle })
                ) : (
                  <span className="ib-fl-nm ib-who" aria-hidden={hide} data-session-name={named ? '' : undefined} onClick={named && !one ? toggle : undefined}>
                    <bdi>{name}</bdi>
                    {named && !hide && <span className="ib-sr">, {kind}</span>}
                  </span>
                )}
              </Tip>
              <span className="ib-fl-meta">
                <span className="ib-fl-in" aria-hidden={hide}>
                  in <bdi>{d.folder}</bdi>{' '}
                </span>
                <span className="ib-fl-to" aria-hidden={hide}>
                  <span className="ib-to-sep">·</span>{' '}
                  <span className="ib-to">
                    to {d.toLabel}
                    {d.ended && <SessionEndedMark />}
                    {d.tagNames !== null && (
                      <span data-tagged-names="">
                        {' · tagged '}
                        {d.tagNames}
                      </span>
                    )}
                    {!isAgent && message.nudge && (
                      // Nudge pressed on Grid's stale line (approval "inbox-agent-grid", round 4), or on the list's picks.
                      <span className="ib-m-nudge" data-grid-nudge-mark="">
                        <span className="ib-to-sep">·</span> {message.nudge.from === 'list' ? 'Nudge' : 'Nudge from Grid'}
                      </span>
                    )}
                    {!isAgent && message.board_request === true && (
                      <span className="ib-m-board" data-board-request="">
                        <span className="ib-to-sep">·</span>
                        <Icon name="board" />
                        <span aria-hidden="true">Board</span>
                        <span className="ib-sr">Board tracking asked</span>
                      </span>
                    )}
                  </span>
                </span>
                {count && !align && <span className="ib-fl-files">{count}</span>}
              </span>
              {(align === 'a' || align === 'c') && buttons(more)}
              <span className="ib-fl-chips">{align ? count : null}</span>
            </>
          )}
          <span className="ib-fl-tm">
            {isNew && <span className="ib-newtag">New</span>}
            <Tip content={d.fullWhen}>
              <span data-full-when="">{time}</span>
            </Tip>
            {!align && buttons(more)}
          </span>
          {align === 'b' && buttons(more)}
        </div>
      )}
    />
  );
}
