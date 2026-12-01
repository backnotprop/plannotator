import { useId, type ReactNode } from 'react';
import { ProjectMark, showsProjects, useRowMarks } from '../letterMarks';
import { knownProjectName, useKnownProjects } from '../projectPictures';
import { INBOX_CARD_COLUMN_LABELS, displayInboxSubject, type InboxCardColumn, type InboxCardMark, type InboxCardWire, type InboxListRow, type InboxProjectRepo } from '@plannotator/core/inbox-types';
import { formatCount, fullTime, whenTime } from '../format';
import { AuthorMark, Icon } from '../icons';
import { ProjectTipText, Tip, isTextCut } from '../components/Tip';
import { DeliveryTick } from '../components/DeliveryTick';
import { OnceButton } from './OnceButton';
import { PickMark } from '../components/PickBar';
import { useBoardSelection } from './select/useBoardSelect';
import { dragGhost } from './select/dragGhost';
import { RefMark, RefMarkIcon, markLabel } from './RefMark';
import { cardTicket, titleWithoutNumber } from './cardTicket';
import type { CardRows } from './cardRows';
import { cardAge, cardLabel, cardLine, cardOwnerName, boardLookOf, cardShowsUnread, sentTo, youLinkLabel, youThread, waitingLinkLabel, waitingThread } from './model';


export interface CardCommon {
  visitLook: number | null;
  /** Each linked machine's look (`boardLookOf`). */
  machineLooks: Readonly<Record<string, number | null>>;
  handled: ReadonlySet<string>;
  now: number;
  phone: boolean;
  openId: string | null;
  /** The card whose right-click menu is open: its hover look and a muted fill. */
  menuId: string | null;
  /** `aria-keyshortcuts` for the card's right-click menu (Shift+F10, the thread rows' key). */
  menuKeys: string | undefined;
  rowOf: (threadId: string) => InboxListRow | null;
  /** The card's lane mark (its linked PR or issue), null when it links neither. */
  markOf: (card: InboxCardWire) => InboxCardMark | null;
  /** The card's project for its head row, or null while the Board shows one project's cards. */
  projectOfCard: (card: InboxCardWire) => { name: string; root: string } | null;
  /** The card's project's repository (for its ticket's link), or null when not known. */
  repoOf: (card: InboxCardWire) => InboxProjectRepo | null;
  /** The card's tag name, or null; and which optional rows every card makes room for (cardRows.ts). */
  tagOf: (card: InboxCardWire) => string | null;
  rows: CardRows;
  onOpen: (card: InboxCardWire) => void;
  /** The "You: …" line's way in: the thread where the person makes the call (`youThread`). */
  onOpenThread: (card: InboxCardWire, threadId: string) => void;
}

/** What an empty column says: the built-in column's own line for a built-in id, a plain line for the person's own. */
export function laneEmpty(lane: { id: string; kind: InboxCardColumn }): string {
  return LANE_EMPTY[lane.id as InboxCardColumn] && lane.id === lane.kind ? (LANE_EMPTY[lane.kind] ?? '') : 'No cards here yet. Drag one in, or move it from its menu.';
}

const LANE_EMPTY: Partial<Record<InboxCardColumn, string>> = {
  backlog: 'No ideas here. A card here is not sent to any agent.',
  todo: 'Nothing asked and waiting to start.',
  in_progress: 'No agent is working on anything.',
  in_review: 'Nothing waits on your review.',
  done: 'Nothing done in the last 7 days.',
};

/** A lane card's title is cut (clamped at three lines, or a word cut at the edge): its button overflows. */
const titleCut = (trigger: Element) => isTextCut(trigger.closest('.ib-bc-main'));

export function BoardCard({
  card,
  visitLook,
  machineLooks,
  handled,
  now,
  phone,
  openId,
  menuId,
  menuKeys,
  rowOf,
  markOf,
  projectOfCard,
  repoOf,
  tagOf,
  rows,
  onOpen,
  onOpenThread,
  draggable = false,
  dragging = false,
  onDragStart,
  onDragEnd,
  columnIds = [],
}: CardCommon & { card: InboxCardWire; draggable?: boolean; dragging?: boolean; onDragStart?: () => void; onDragEnd?: () => void; columnIds?: readonly string[] }) {
  // Select mode: a press toggles the card (the checkbox shows), nothing else on it acts, and a selected card drags with the others.
  const select = useBoardSelection();
  const selecting = select?.on === true;
  const selected = selecting && select.isSelected(card.id);
  const unread = cardShowsUnread(card, boardLookOf(card, visitLook, machineLooks), handled);
  const line = cardLine(card);
  const sent = sentTo(card);
  const delivery = sent && card.sent ? (rowOf(card.sent.thread_id)?.delivery ?? null) : null;
  const age = cardAge(card.heard_at, now);
  const mark = markOf(card);
  const cardProject = projectOfCard(card);
  const label = cardLabel(card, unread, now, cardProject?.name ?? null) + (sent ? `. Sent to ${sent}` : '') + (mark ? `. ${markLabel(mark)}` : '');
  const thread = line?.you ? youThread(card, rowOf) : null;
  // "Waiting on you" (columns v2, display only): a card before In review whose linked thread waits on the person.
  const waiting = line?.you ? null : waitingThread(card, rowOf);
  const waitingSubject = waiting ? displayInboxSubject(rowOf(waiting)?.subject) : null;
  // "Title row" (approval board-lane-card, r1): a card is its title row, the marks and the age at its right.
  // A second line only when the person owes something ("You: …", "Waiting on you") or a send is pending
  // ("Sent to …"); the agent's last word is left off the lane card and stays in the opened card. Never an empty second line.
  const oneLine = !sent && !line?.you && !waiting;
  const owner = cardOwnerName(card);
  const ticket = cardTicket(card, repoOf(card));
  const ticketState = ticket?.ref && mark && mark.url === ticket.ref.url ? mark.state : 'unknown';
  // The card's top row: its ticket (a link to the issue or pull request), the project's name when the Board spans projects,
  // and at the right the marks and, in Select mode, the checkbox. The row has the same height whatever it holds.
  // The ticket carries the link's state (the mark's own attributes) when it is the link the card's mark reads.
  const markAttrs = ticket?.ref && mark && mark.url === ticket.ref.url ? { 'data-card-mark': mark.state, 'data-card-mark-kind': mark.kind } : {};
  // The leading slot: the state icon of the ticket's link; in Select mode the checkbox stands in its place, same size and spot.
  const lead = selecting ? <PickMark on={selected} /> : ticket ? <RefMarkIcon kind={ticket.kind} state={ticketState} size={16} /> : null;
  const ticketNode = !ticket ? null : ticket.url ? (
    <Tip content={`Open ${ticket.label} in the browser`}>
      <a className="ib-bc-ticket" href={ticket.url} target="_blank" rel="noopener noreferrer" data-card-ticket={ticket.label} aria-label={`Open ${ticket.label} in a new tab`} draggable={false} {...markAttrs}>
        {ticket.label}
      </a>
    </Tip>
  ) : (
    <span className="ib-bc-ticket" data-card-ticket={ticket.label} {...markAttrs}>
      {ticket.label}
    </span>
  );
  const shownTitle = ticket?.stripTitle ? titleWithoutNumber(card.title) : card.title;
  const row1 = (
    <span className="ib-bc-row1">
      {lead && <span className="ib-bc-lead">{lead}</span>}
      {ticketNode}
      {cardProject && (
        <Tip content={cardProject.root ? <ProjectTipText name={cardProject.name} root={cardProject.root} /> : cardProject.name}>
          <bdi className="ib-bc-proj" data-card-project="">
            {cardProject.name}
          </bdi>
        </Tip>
      )}
      <span className="ib-bc-meta">
        {mark && !(ticket?.ref && ticket.ref.url === mark.url) && <RefMark mark={mark} />}
        <BoardProjectMark projectId={card.project_id} />
      </span>
    </span>
  );
  const tag = tagOf(card);
  // The card's foot: who has the card (the agent's mark and name, or you) on the left, when it was last heard on the right.
  const foot = (
    <span className="ib-bc-foot" data-card-foot="">
      <span className="ib-bc-owner" data-host={card.agent?.kind === 'agent' ? card.agent.host : 'you'}>
        <span className="ib-bc-who" data-host={card.agent?.kind === 'agent' ? card.agent.host : 'you'}>
          {card.agent ? <AuthorMark author={card.agent} /> : <span className="ib-lane-dot ib-bc-yourdot" data-col="backlog" aria-hidden="true" />}
        </span>
        <span className="ib-bc-ownern" dir="auto">
          {owner}
        </span>
      </span>
      <Tip content={`Last heard ${fullTime(card.heard_at)}`}>
        <span className="ib-bc-age">
          <span className="ib-bc-upd">Updated </span>
          {age.short}
        </span>
      </Tip>
    </span>
  );
  return (
    <li
      className="ib-bcard"
      data-card-id={card.id}
      data-column={card.column}
      data-unread={unread ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-open={openId === card.id ? '' : undefined}
      data-menu={menuId === card.id ? '' : undefined}
      data-sent={sent ? '' : undefined}
      data-selecting={selecting ? '' : undefined}
      data-selected={selected ? '' : undefined}
      draggable={draggable && !phone ? true : undefined}
      onClickCapture={(event) => {
        if (!selecting) return;
        event.preventDefault();
        event.stopPropagation();
        select.press(card, event.shiftKey, columnIds);
      }}
      onClick={(event) => {
        // The card's buttons do their own thing; a click anywhere else on it opens the card, as its title does.
        if ((event.target as Element).closest('button, a')) return;
        onOpen(card);
      }}
      onDragStart={(event) => {
        if (!draggable || phone) return;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', card.title);
        if (selected && select.count > 1) dragGhost(event, select.count);
        onDragStart?.();
      }}
      onDragEnd={onDragEnd}
    >
      {row1}
      <span className="ib-bc-top">
        <button type="button" className="ib-bc-main" aria-label={label} aria-current={openId === card.id || undefined} aria-pressed={selecting ? selected : undefined} aria-keyshortcuts={menuKeys} data-card-open="" onClick={() => onOpen(card)}>
          {/* The clamp (two lines) is on the button, not on the inline title: measure the button. */}
          <Tip content={card.title} when={titleCut}>
            <span className="ib-bc-t" dir="auto">
              {shownTitle}
            </span>
          </Tip>
        </button>
      </span>
      {rows.tag && (
        <span className="ib-bc-tagrow">
          {tag && (
            <span className="ib-bc-tag" data-card-tag="" dir="auto">
              <Icon name="hash" size={12} />
              <span>{tag}</span>
            </span>
          )}
        </span>
      )}
      {!oneLine && (
        <span className="ib-bc-bot">
          <span className="ib-bc-line" dir="auto">
            {sent ? (
              <span className="ib-bc-sent">
                {delivery ? <DeliveryTick delivery={delivery} /> : <Icon name="clock" size={13} />}
                <span className="ib-bc-sentt">Sent to {sent}</span>
              </span>
            ) : waiting ? (
              <button type="button" className="ib-bc-youlink" data-card-waiting={waiting} aria-label={waitingLinkLabel(waitingSubject)} onClick={() => onOpenThread(card, waiting)}>
                <b className="ib-bc-youw">Waiting on you:</b> <span className="ib-bc-yout">{waitingSubject ?? 'a question'}</span>
                <Icon name="arrowUpRight" size={12} />
              </button>
            ) : line?.you && thread ? (
              <button type="button" className="ib-bc-youlink" data-card-you-link={thread} aria-label={youLinkLabel(line.text)} onClick={() => onOpenThread(card, thread)}>
                <b className="ib-bc-youw">You:</b> <span className="ib-bc-yout">{line.text}</span>
                <Icon name="arrowUpRight" size={12} />
              </button>
            ) : (
              // No thread to go to: plain words (a click on them opens the card, as anywhere on it), no second tab stop.
              <>
                <b className="ib-bc-youw">You:</b> {line?.text}
              </>
            )}
          </span>
        </span>
      )}
      {/* Columns draw every card the same height: a card with no second line keeps the room for one (CSS, .ib-blanes). */}
      {oneLine && rows.line && <span className="ib-bc-gap" aria-hidden="true" />}
      {foot}
    </li>
  );
}

function BoardProjectMark({ projectId }: { projectId: string }) {
  const { marks } = useRowMarks();
  useKnownProjects();
  const name = knownProjectName(projectId);
  if (!showsProjects(marks.what) || !name) return null;
  return (
    <Tip content={name}>
      <span className="ib-bc-proj">
        <ProjectMark projectId={projectId} name={name} size={16} solid={marks.style === 'avatar'} />
      </span>
    </Tip>
  );
}

export function DroppedList({ cards, onRestore, inProject = null }: { cards: readonly InboxCardWire[]; onRestore: (card: InboxCardWire) => unknown; inProject?: ReactNode }) {
  const id = useId();
  return (
    <section className="ib-blist" aria-labelledby={id} data-dropped-list="">
      <h2 id={id} className="ib-blist-h" tabIndex={-1}>
        Cancelled <span className="ib-lane-n">{formatCount(cards.length)}</span>
      </h2>
      {cards.length > 0 ? (
        <ul className="ib-drops">
          {cards.map((card) => {
            const by = card.dropped?.by.kind === 'agent' ? cardOwnerName({ ...card, agent: card.dropped.by }) : 'you';
            return (
              <li key={card.id} className="ib-drop" data-dropped-row={card.id}>
                <span className="ib-drop-t">
                  <span className="ib-drop-title" dir="auto">
                    {card.title}
                  </span>
                  <span className="ib-drop-meta" dir="auto">
                    {card.dropped ? `Cancelled ${whenTime(card.dropped.at)} by ${by}` : 'Cancelled'}
                    {card.dropped?.reason ? `: ${card.dropped.reason}` : ''}
                  </span>
                </span>
                <OnceButton className="ib-btn ib-sm" data-card-restore={card.id} onClick={() => onRestore(card)} aria-label={`Restore “${card.title}” to ${INBOX_CARD_COLUMN_LABELS[card.aside_from ?? 'backlog']}`}>
                  Restore
                </OnceButton>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="ib-lane-empty">{inProject ? <>Nothing cancelled in {inProject}.</> : 'Nothing cancelled. A cancelled card is kept here and can be restored.'}</p>
      )}
    </section>
  );
}
