import { ProjectMark, showsProjects, useRowMarks } from '../letterMarks';
import { knownProjectName, useKnownProjects } from '../projectPictures';
import { displayInboxSubject, type InboxCardMark, type InboxCardWire, type InboxListRow } from '@plannotator/core/inbox-types';
import { fullTime } from '../format';
import { AuthorMark, Icon } from '../icons';
import { RowTip } from '../components/RowTip';
import { ProjectTipText, isTextCut } from '../components/Tip';
import { cardStuckWords } from './cardRoute';
import { DeliveryTick } from '../components/DeliveryTick';
import { RefMark, markLabel } from './RefMark';
import { PriorityMark } from './PriorityMark';
import { cardPick, type CardPicks } from './cardPick';
import { useBoardLayout } from './boardColumns';
import {
  cardAge,
  cardLabel,
  cardLine,
  cardOwnerName,
  boardLookOf,
  cardShowsUnread,
  sentTo,
  youLinkLabel,
  youThread,
  waitingLinkLabel,
  waitingThread,
} from './model';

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
  onOpen: (card: InboxCardWire) => void;
  /** The "You: …" line's way in: the thread where the person makes the call (`youThread`). */
  onOpenThread: (card: InboxCardWire, threadId: string) => void;
  /** Select mode (cardPick.tsx): a click picks the card. Absent: the mode is off. */
  picks?: CardPicks | null;
}

export interface CardFacts {
  unread: boolean;
  sent: string | null;
  mark: InboxCardMark | null;
  label: string;
  hasLine: boolean;
}

/** `column`: the person's name for the column the card shows in (its state's name when absent). */
export function cardFacts(card: InboxCardWire, common: CardCommon, project: string | null, column?: string): CardFacts {
  const unread = cardShowsUnread(card, boardLookOf(card, common.visitLook, common.machineLooks), common.handled);
  const line = cardLine(card);
  const sent = sentTo(card);
  const mark = common.markOf(card);
  const label = cardLabel(card, unread, common.now, project, column) + (sent ? `. ${(card.sent && cardStuckWords(card, common.rowOf(card.sent.thread_id))) ?? `Sent to ${sent}`}` : '') + (mark ? `. ${markLabel(mark)}` : '');
  const waiting = line?.you ? null : waitingThread(card, common.rowOf);
  return { unread, sent, mark, label, hasLine: !!sent || !!line?.you || !!waiting };
}

export function CardMeta({ card, mark, now, priority = true }: { card: InboxCardWire; mark: InboxCardMark | null; now: number; priority?: boolean }) {
  const owner = cardOwnerName(card);
  const age = cardAge(card.heard_at, now);
  return (
    <span className="ib-bc-meta">
      {priority && <PriorityMark card={card} />}
      {mark && <RefMark mark={mark} />}
      <BoardProjectMark projectId={card.project_id} />
      <RowTip lazy content={owner === 'You' ? 'Your card' : owner}>
        <span className="ib-bc-who" data-host={card.agent?.kind === 'agent' ? card.agent.host : 'you'}>
          {card.agent ? <AuthorMark author={card.agent} tip={false} /> : <span className="ib-lane-dot ib-bc-yourdot" data-col="backlog" aria-hidden="true" />}
        </span>
      </RowTip>
      <RowTip lazy content={`Last heard ${fullTime(card.heard_at)}`}>
        <span className="ib-bc-age">{age.short.replace(' ago', '')}</span>
      </RowTip>
    </span>
  );
}

export function CardStateLine({ card, rowOf, onOpenThread }: { card: InboxCardWire; rowOf: CardCommon['rowOf']; onOpenThread: CardCommon['onOpenThread'] }) {
  const line = cardLine(card);
  const sent = sentTo(card);
  const words = sent ? (cardStuckWords(card, rowOf(card.sent!.thread_id)) ?? `Sent to ${sent}`) : null;
  const delivery = sent && card.sent ? (rowOf(card.sent.thread_id)?.delivery ?? null) : null;
  const thread = line?.you ? youThread(card, rowOf) : null;
  // "Waiting on you" (columns v2, display only): a card before In review whose linked thread waits on the person.
  const waiting = line?.you ? null : waitingThread(card, rowOf);
  const waitingSubject = waiting ? displayInboxSubject(rowOf(waiting)?.subject) : null;
  return (
    <span className="ib-bc-line" dir="auto">
      {sent ? (
        <span className="ib-bc-sent">
          {delivery ? <DeliveryTick delivery={delivery} /> : <Icon name="clock" size={13} />}
          <RowTip lazy content={words} cut>
            <span className="ib-bc-sentt">{words}</span>
          </RowTip>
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
  );
}

/** A lane card's title is cut (clamped at three lines, or a word cut at the edge): its button overflows. */
const titleCut = (trigger: Element) => isTextCut(trigger.closest('.ib-bc-main'));

export function BoardCard({
  card,
  draggable = false,
  dragging = false,
  onDragStart,
  onDragEnd,
  ...common
}: CardCommon & { card: InboxCardWire; draggable?: boolean; dragging?: boolean; onDragStart?: () => void; onDragEnd?: () => void }) {
  const { phone, openId, menuId, menuKeys, onOpen } = common;
  const cardProject = common.projectOfCard(card);
  const { unread, sent, mark, label, hasLine } = cardFacts(card, common, cardProject?.name ?? null, useBoardLayout().laneOf(card)?.name);
  // "Title row" (approval board-lane-card, r1): a card is its title row, the marks and the age at its right.
  // A second line only when the person owes something ("You: …", "Waiting on you") or a send is pending
  // ("Sent to …"); the agent's last word is left off the lane card and stays in the opened card. Never an empty second line.
  const meta = <CardMeta card={card} mark={mark} now={common.now} />;
  const pick = cardPick(card, common.picks);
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
      data-picked={pick?.row['data-picked']}
      draggable={draggable && !phone && !pick ? true : undefined}
      onMouseDown={pick?.row.onMouseDown}
      onClick={(event) => {
        // Select mode: a click anywhere on the card (its button's too) picks it.
        if (pick) return pick.row.onClick(event);
        // The card's buttons do their own thing; a click anywhere else on it opens the card, as its title does.
        if ((event.target as Element).closest('button, a')) return;
        onOpen(card);
      }}
      onDragStart={(event) => {
        if (!draggable || phone) return;
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', card.title);
        onDragStart?.();
      }}
      onDragEnd={onDragEnd}
    >
      {cardProject && (
        <span className="ib-bc-head">
          <RowTip lazy content={cardProject.root ? <ProjectTipText name={cardProject.name} root={cardProject.root} /> : cardProject.name}>
            <bdi className="ib-bc-proj" data-card-project="">
              {cardProject.name}
            </bdi>
          </RowTip>
          {meta}
        </span>
      )}
      <span className="ib-bc-top">
        {pick?.box}
        <button type="button" className="ib-bc-main" aria-label={label} aria-current={openId === card.id || undefined} aria-keyshortcuts={menuKeys} data-card-open="" {...pick?.main} onClick={pick ? undefined : () => onOpen(card)}>
          {!cardProject && meta}
          {/* The clamp (three lines) is on the button, not on the inline title: measure the button. */}
          <RowTip lazy content={card.title} when={titleCut}>
            <span className="ib-bc-t" dir="auto">
              {card.title}
            </span>
          </RowTip>
        </button>
      </span>
      {hasLine && (
        <span className="ib-bc-bot" inert={pick ? true : undefined}>
          <CardStateLine card={card} rowOf={common.rowOf} onOpenThread={common.onOpenThread} />
        </span>
      )}
    </li>
  );
}

export function BoardProjectMark({ projectId }: { projectId: string }) {
  const { marks } = useRowMarks();
  useKnownProjects();
  const name = knownProjectName(projectId);
  if (!showsProjects(marks.what) || !name) return null;
  return (
    <RowTip lazy content={name}>
      <span className="ib-bc-proj">
        <ProjectMark projectId={projectId} name={name} size={16} solid={marks.style === 'avatar'} />
      </span>
    </RowTip>
  );
}
