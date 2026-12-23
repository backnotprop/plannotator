import { ProjectMark, showsProjects, useRowMarks } from '../letterMarks';
import { knownProjectName, useKnownProjects } from '../projectPictures';
import { inboxAgentName, type InboxCardMark, type InboxCardWire, type InboxListRow } from '@plannotator/core/inbox-types';
import { fullTime } from '../format';
import { AuthorMark, Icon } from '../icons';
import { RowTip } from '../components/RowTip';
import { ProjectTipText, isTextCut } from '../components/Tip';
import { AGENT_ENDED, agentHasIt, cardHolder, endedWithWord, spokenState, stateWords, type CardState } from './cardState';
import { RefMark, markLabel } from './RefMark';
import { PriorityMark } from './PriorityMark';
import { cardPick, type CardPicks } from './cardPick';
import { useBoardLayout } from './boardColumns';
import {
  cardAge,
  cardLabel,
  boardLookOf,
  cardShowsUnread,
  needsLinkLabel,
  youThread,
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
  /** The card's project for its head row. */
  projectOfCard: (card: InboxCardWire) => { name: string; root: string } | null;
  onOpen: (card: InboxCardWire) => void;
  /** How the card stands with its agent (cardState.ts). */
  stateOf: (card: InboxCardWire) => CardState | null;
  /** The card opens with its list of agents open. */
  onGive: (card: InboxCardWire) => void;
  onTryAgain: (card: InboxCardWire) => void;
  /** The "Needs you: …" line's way in: the thread where the person makes the call (`youThread`). */
  onOpenThread: (card: InboxCardWire, threadId: string) => void;
  /** Select mode (cardPick.tsx): a click picks the card. Absent: the mode is off. */
  picks?: CardPicks | null;
}

export interface CardFacts {
  unread: boolean;
  state: CardState | null;
  mark: InboxCardMark | null;
  label: string;
}

/** `column`: the person's name for the column the card shows in (its state's name when absent). */
export function cardFacts(card: InboxCardWire, common: CardCommon, project: string | null, column?: string): CardFacts {
  const unread = cardShowsUnread(card, boardLookOf(card, common.visitLook, common.machineLooks), common.handled);
  const state = common.stateOf(card);
  const mark = common.markOf(card);
  const label = cardLabel(card, unread, common.now, project, state && spokenState(state, card.said), column) + (mark ? `. ${markLabel(mark)}` : '');
  return { unread, state, mark, label };
}

export function CardMeta({ card, state, mark, now, priority = true }: { card: InboxCardWire; state: CardState | null; mark: InboxCardMark | null; now: number; priority?: boolean }) {
  const agent = agentHasIt(state, card.column) ? cardHolder(card) : null;
  const age = cardAge(card.heard_at, now);
  return (
    <span className="ib-bc-meta">
      {priority && <PriorityMark card={card} />}
      {mark && <RefMark mark={mark} />}
      <BoardProjectMark projectId={card.project_id} />
      {agent && (
        <RowTip lazy content={inboxAgentName(agent)}>
          <span className="ib-bc-who" data-host={agent.host}>
            <AuthorMark author={agent} tip={false} />
          </span>
        </RowTip>
      )}
      <RowTip lazy content={`Last heard ${fullTime(card.heard_at)}`}>
        <span className="ib-bc-age">{age.short.replace(' ago', '')}</span>
      </RowTip>
    </span>
  );
}

const STATE_ICON = { giving: 'clock', waiting: 'clock', unsent: 'warn', stopped: 'stop' } as const;

/** The sign before a state's words: a dot while an agent works on it, else what it waits for. */
export function StateSign({ state }: { state: CardState }) {
  if (state.kind === 'needs') return null;
  if (state.kind === 'working' || state.kind === 'none' || state.kind === 'ended') return <span className="ib-cst-dot" data-dot={state.kind === 'none' ? 'none' : state.kind === 'working' && state.atWork ? 'working' : 'resting'} aria-hidden="true" />;
  return <Icon name={STATE_ICON[state.kind]} size={13} className={state.kind === 'unsent' ? 'ib-cst-warn' : undefined} />;
}

export function CardStateLine({ card, state, common }: { card: InboxCardWire; state: CardState; common: CardCommon }) {
  if (state.kind === 'needs') {
    const thread = state.thread ?? youThread(card, common.rowOf);
    const words = (
      <>
        <b className="ib-bc-youw">Needs you:</b> {state.text}
      </>
    );
    return (
      <span className="ib-bc-line ib-cst-needs" dir="auto" data-card-state="needs">
        {thread ? (
          <button type="button" className="ib-cst-ask" data-card-needs={thread} aria-label={needsLinkLabel(state.text)} onClick={() => common.onOpenThread(card, thread)}>
            {words}
          </button>
        ) : (
          words
        )}
      </span>
    );
  }
  const words = stateWords(state, card.said);
  const ended = endedWithWord(state, card.said);
  return (
    <span className="ib-bc-line ib-cst" dir="auto" data-card-state={state.kind}>
      {ended ? (
        <RowTip lazy content={AGENT_ENDED}>
          <span className="ib-cst-sign" role="img" aria-label={AGENT_ENDED}>
            <StateSign state={state} />
          </span>
        </RowTip>
      ) : (
        <StateSign state={state} />
      )}
      <RowTip lazy content={words} cut>
        <span className="ib-cst-t">{words}</span>
      </RowTip>
      {(state.kind === 'stopped' || state.kind === 'none' || (state.kind === 'ended' && !ended)) && (
        <button type="button" className="ib-cst-do" data-card-give-to="" aria-label={`Give “${card.title}” to an agent`} onClick={() => common.onGive(card)}>
          Give to…
        </button>
      )}
      {state.kind === 'unsent' && (
        <button type="button" className="ib-cst-do" data-card-try-again="" aria-label={`Try again to send “${card.title}”`} onClick={() => common.onTryAgain(card)}>
          Try again
        </button>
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
  const { unread, state, mark, label } = cardFacts(card, common, cardProject?.name ?? null, useBoardLayout().laneOf(card)?.name);
  const meta = <CardMeta card={card} state={state} mark={mark} now={common.now} />;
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
      {state && (
        <span className="ib-bc-bot" inert={pick ? true : undefined}>
          <CardStateLine card={card} state={state} common={common} />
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
