import type { PointerEvent } from 'react';
import { type InboxMessageWire } from '@plannotator/core/inbox-types';
import { AttachmentsCount } from '../components/AttachmentTiles';
import { MessageMenu, type CopyMenuHost } from '../components/CopyMenus';
import { SessionEndedMark } from '../components/ReplyRoute';
import { Tip } from '../components/Tip';
import { AuthorMark, Icon } from '../icons';
import { CoordinatorNoteMark } from '../coordinator/CoordinatorStillFace';
import type { AuthorMenu } from '../thread/authorNames';
import { nameOfSession, useSharedAuthorName } from '../thread/authorNameContext';
import { startedName } from '../thread/startedWith';
import { labelledAuthorName } from './AuthorName';
import { authorMenuName } from './AuthorNameMenu';
import { OwnStartTile, useOwnStartName } from './ownStartMark';
import { SuperMessageMark } from '../super/rowLook';
import { ReactFace } from '../thread/ReactStrip';
import { HeadActsGroup, ReplyToMessage } from './HeadActsGroup';
import type { MessageActsRef } from './messageActs';
import './quietTop.css';
import './headRow.css';

export type MessageHeadData = {
  message: InboxMessageWire;
  coordinatorReply?: boolean;
  phone: boolean;
  /** A phone's head, outside the coordinator's chat: no Reply arrow beside the name, it is ⋯'s first item. */
  menuReply?: boolean;
  /** The buttons are one group before the time (headActs.css): a computer, outside the coordinator's chat. */
  groupedActs?: boolean;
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
  /** The thread's own folder: the head says "in <folder>" only for another one. */
  home: string;
  toLabel: string;
  /** The person's message to the thread's one agent, untagged, its session not ended: "to <agent>" goes unsaid. */
  soloTo: boolean;
  ended: boolean;
  tagNames: string | null;
  fileCount: number;
  filesOpen: boolean;
  changed: number;
  /** The count above the files stands close under the head (parts/filesNear.ts): a narrow head leaves its own out when nothing else is on that line. */
  filesNear?: boolean;
  live: boolean;
  /** The reaction face in the head's buttons (thread/ReactStrip.tsx): `plain` offers every emoji, `skills` only skill ones; null, none (off a phone its place is still kept on an agent's message; the person's has none). */
  face: 'plain' | 'skills' | null;
  /** The person's own message draws no reply arrow: a pane with the agent's face beside its title. */
  bare?: boolean;
  acts: MessageActsRef;
  copy: { readonly current: CopyMenuHost };
};

/**
 * A message's mark, open or folded: an agent's its face; a coordinator's (its stored `coordinator_note`, never its
 * words) the coordinator's face; the person's the reply arrow, or with `bare` an empty box that keeps the names' column.
 * Always still (the owner, 2026-12-17): a past message does not work, so no status mark and no motion; what its agent
 * is doing shows only on the face beside the title (thread/TitleFace.tsx), or a coordinator chat's top face.
 */
export function HeadMark({ message, bare }: { message: InboxMessageWire; bare?: boolean }) {
  const own = useOwnStartName(message.author.kind === 'agent' ? message.author.session : null);
  if (own) return <OwnStartTile name={own} session={message.author.kind === 'agent' ? message.author.session : null} />;
  if (message.author.kind === 'agent') {
    const mark = <AuthorMark author={message.author} big />;
    // A super thread's event: its source's logo (super/rowLook.tsx), never by the host's name alone.
    return message.super_event ? <SuperMessageMark event={message.super_event} otherwise={mark} /> : mark;
  }
  // The person's assistant passing their words on, or the agent that made this coordinator for them: its own mark, as its own messages show it.
  if (message.coordinator_note?.kind === 'assistant' || message.coordinator_note?.kind === 'made') return <AuthorMark author={{ kind: 'agent', host: message.coordinator_note.host, session: message.coordinator_note.coordinator, name: message.coordinator_note.name }} big />;
  if (message.coordinator_note) return <CoordinatorNoteMark note={message.coordinator_note} />;
  if (bare) return <span className="ib-mk ib-big" data-mark-bare="" aria-hidden="true" />;
  return (
    <span className="ib-mk ib-big">
      <Icon name="reply" />
    </span>
  );
}

/** The agents a reply started, each by its name in the thread. */
function StartedNames({ started }: { started: NonNullable<InboxMessageWire['started']> }) {
  const nameOf = useSharedAuthorName();
  return <span data-started-names="">{` · started ${started.map((s) => nameOfSession(nameOf, s.host, s.session) ?? startedName(s.label)).join(', ')}`}</span>;
}

export function drawMessageHead(d: MessageHeadData) {
  const { message, one, isNew, revealed, time, name, named, kind, authorLabel, acts } = d;
  const isAgent = message.author.kind === 'agent';
  const hide = one ? undefined : true;
  const quietIn = d.folder === d.home;
  const quietTo = isAgent ? !d.ended : d.soloTo && d.tagNames === null && !message.started && !message.nudge && message.board_request !== true;
  const countLeads = quietIn && quietTo;
  const countRepeats = countLeads && d.filesNear === true && !d.filesOpen && d.changed === 0;
  const toggle = () => acts.current.toggleMessage(message.id);
  // Reply is in ⋯: words selected in the message are read at the press, before the tap clears them.
  const quoteAtMore = (event: PointerEvent) => {
    if ((event.target as Element).closest('[data-message-more]')) acts.current.quoteAtPress(message.id);
  };
  const count =
    d.fileCount > 0 ? (
      <AttachmentsCount
        messageId={message.id}
        count={d.fileCount}
        changed={d.changed}
        open={d.filesOpen}
        controls={`ib-hatts-${message.id}`}
        onToggle={() => acts.current.setHeaderOpen(message.id, !d.filesOpen)}
        onKeyDown={(event) => acts.current.closeHeaderOnEscape(message.id)(event)}
      />
    ) : null;
  return (
    <MessageMenu
      phone={d.phone}
      newest={d.copy}
      message={message}
      takeBackOf={() => acts.current.takeBackOf(message)}
      live={d.live}
      head={(more) => (
        <div className="ib-fline ib-is-open" data-open-head="" data-revealed={revealed ? '' : undefined} onPointerDown={d.menuReply ? quoteAtMore : undefined}>
          {!d.coordinatorReply && (
            <>
              {!one && (
                <button type="button" className="ib-fl-hit" data-fold-head="" aria-expanded={true} aria-label={`${d.nameSaid}, ${time}${isNew ? ', new' : ''}. Fold this message`} onClick={toggle} />
              )}
              {/* The icon takes a mouse for its agent's tooltip alone: a press on it folds (thread/MessageReactHost.tsx). */}
              <span className="ib-a11y-skip">
                <HeadMark message={message} bare={d.bare} />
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
                <span className="ib-fl-in" aria-hidden={hide} data-quiet={quietIn ? '' : undefined}>
                  in <bdi>{d.folder}</bdi>{' '}
                </span>
                <span className="ib-fl-to" aria-hidden={hide} data-quiet={quietTo ? '' : undefined}>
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
                    {message.started && <StartedNames started={message.started} />}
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
                {count && <span className="ib-fl-files" data-count-leads={countLeads ? '' : undefined} data-count-repeats={countRepeats ? '' : undefined}>{count}</span>}
              </span>
              <span className="ib-fl-chips" />
            </>
          )}
          <span className="ib-fl-tm">
            {d.groupedActs && <HeadActsGroup message={message} live={d.live} face={d.face} acts={acts} more={more} />}
            <Tip content={d.fullWhen}>
              <span data-full-when="">{time}</span>
            </Tip>
            {!d.groupedActs && (
              <>
                {!d.menuReply && <ReplyToMessage message={message} live={d.live} acts={acts} />}
                {!d.phone && isAgent && <ReactFace messageId={message.id} face={d.face} />}
                {more}
              </>
            )}
          </span>
        </div>
      )}
    />
  );
}
