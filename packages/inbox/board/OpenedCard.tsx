import { useEffect, useRef, useState } from 'react';
import type { InboxCardHistoryEntry, InboxCardPriority, InboxCardRef, InboxCardWire, InboxListRow, InboxProjectRepo, InboxInitiative } from '@plannotator/core/inbox-types';
import type { ForgeRefCardResult } from '@plannotator/core/forge-ref-card';
import { inboxCardAskBody, inboxAgentName } from '@plannotator/core/inbox-types';
import { InboxHeldError, heldWords, inboxApi, type ComposeSessionsModel, type MachineView } from '../api';
import { findTarget } from '../compose/model';
import { CardPanel } from './CardPanel';
import { messageKey, type BoardMove } from './model';
import { cardApi } from './cardApi';
import { cardHolder, stoppable } from './cardState';
import { GiveList } from './GiveList';
import type { CardStates } from './useCardStates';
import { keptWords, type Gave, type useCardGive } from './useCardGive';
import { newUuid } from '../uuid';
import { farMachine } from './farCards';

/**
 * The opened card with what it reads: its history (read when it opens and
 * after each write) and its links' live state (read once when it opens, and
 * again when a link is added; never before a card is opened).
 */
export function OpenedCard({
  card,
  projectName,
  projectLabel,
  projectRoot,
  sessions,
  phone,
  now,
  rowOf,
  onClose,
  onMove,
  onLane,
  dropAsk,
  giveAsk,
  states,
  gives,
  hereSessions,
  machines,
  home,
  onChanged,
  onOpenThread,
  initiatives,
  onInitiative,
  onPriority,
  machine,
  onHeld,
  failed,
}: {
  card: InboxCardWire;
  projectName: string;
  /** With its computer, when it is on another one. */
  projectLabel: string;
  projectRoot: string | null;
  sessions: ComposeSessionsModel | null;
  /** The linked machine that holds the card (its agents are that machine's), or null for this Inbox's own. */
  machine: MachineView | null;
  /** A write held for that machine while it is asleep: the window's clock toast. */
  onHeld: (cause: InboxHeldError) => void;
  /** A move of it that failed, where the Board's own line is not on screen (a phone). */
  failed: string | null;
  phone: boolean;
  now: number;
  rowOf: (threadId: string) => InboxListRow | null;
  onClose: () => void;
  /** `fromMenu`: a Drop… the card's right-click menu started (its toast). */
  onMove: (move: BoardMove, fromMenu?: boolean) => Promise<void>;
  /** The Move menu: one of the person's Board columns (its state, and the column on this Inbox's own card). */
  onLane: (lane: string) => void;
  /** Drop… from the card's right-click menu (a new number each time): the reason field opens, focused. */
  dropAsk: number;
  /** Give to… on the small card (a new number each time): the list of agents opens. */
  giveAsk: number;
  states: CardStates;
  gives: ReturnType<typeof useCardGive>;
  /** This computer's running agents (`sessions` are the card's own computer's), and every computer an agent can be on. */
  hereSessions: ComposeSessionsModel | null;
  machines: readonly MachineView[];
  home: string | null;
  onChanged: (card?: InboxCardWire) => void;
  onOpenThread: (threadId: string) => void;
  /** Every initiative, deleted ones too (the history names them); the menu offers the live ones. */
  initiatives: readonly InboxInitiative[];
  onInitiative: (initiative: string | null) => void;
  onPriority?: (priority: InboxCardPriority | null) => void;
}) {
  const [history, setHistory] = useState<InboxCardHistoryEntry[] | null>(null);
  // The card's own project's repo (not the window's): its text links `#123` there.
  const [repo, setRepo] = useState<InboxProjectRepo | null>(null);
  const [refs, setRefs] = useState<{ ref: InboxCardRef; result: ForgeRefCardResult }[] | null>(null);
  useEffect(() => {
    let alive = true;
    inboxApi
      .card(card.id)
      .then((answer) => {
        if (!alive) return;
        setHistory(answer.history);
        setRepo(answer.repo ?? null);
      })
      .catch(() => alive && setHistory([]));
    return () => {
      alive = false;
    };
  }, [card.id, card.heard_at, card.priority_at]);
  const refKey = (card.refs ?? []).map((r) => r.url).join(' ') || card.prs.map((p) => p.url).join(' ');
  useEffect(() => {
    let alive = true;
    setRefs(null);
    if (!refKey) {
      setRefs([]);
      return;
    }
    inboxApi
      .cardRefs(card.id)
      .then((answer) => alive && setRefs(answer.refs))
      .catch(() => alive && setRefs([]));
    return () => {
      alive = false;
    };
  }, [card.id, refKey]);
  const agentSession = card.agent?.kind === 'agent' ? card.agent.session : null;
  // "Ask for an update": the card's agent while it is live, in the card's thread.
  const askTarget = sessions ? findTarget(sessions.projects, agentSession) : null;
  // Kept across retries (a lost answer replays the message instead of sending a second one), and fresh after it went.
  const askKey = useRef(newUuid());
  const tellAgent = async (body: string, key: string): Promise<void> => {
    if (!askTarget) throw new Error('Its agent is not running any more.');
    const idempotency = messageKey(key, askTarget.session, body);
    const thread = card.threads.find((id) => rowOf(id)?.project.id === card.project_id) ?? card.threads[0];
    if (thread) {
      const sent = await inboxApi.newMessage(thread, { session: askTarget.session, body, idempotency_key: idempotency });
      // Held for an asleep linked machine: it goes when that machine is back, and the card is not marked sent before.
      if (sent.held) throw new Error(heldWords(machine));
      return;
    }
    const started = await inboxApi.startThread({ to: { host: askTarget.host, session: askTarget.session }, body, idempotency_key: idempotency }, farMachine(card));
    onChanged((await inboxApi.editCard(card.id, { op: 'link', thread_id: started.thread_id })).card);
  };
  const state = states.of(card);
  const agent = states.agents.of(card);
  const from = farMachine(card);
  const takes = gives.places.takes(from);
  const stops = state?.kind === 'working' || state?.kind === 'needs' ? stoppable(agent) : null;
  const waiting = state?.kind === 'waiting' && takes;
  // An agent in the middle of its turn keeps the card, unless the Inbox can stop it: never two on one card.
  const givable = card.column !== 'dropped' && card.column !== 'done' && state?.kind !== 'giving' && (state?.kind !== 'working' || state.resting || stops !== null) && (state?.kind !== 'waiting' || takes);
  const [listOpen, setListOpen] = useState(giveAsk > 0);
  useEffect(() => {
    if (giveAsk > 0) setListOpen(true);
  }, [giveAsk]);
  useEffect(() => {
    if (!givable) setListOpen(false);
  }, [givable]);
  const words = (cause: unknown, otherwise: string) => (cause instanceof Error ? cause.message : otherwise);
  const [stopFailed, setStopFailed] = useState<string | null>(null);
  const [told, setTold] = useState<{ words: string } | null>(null);
  /** Said once: where its agent keeps the card, the line at the foot says why. */
  const gave = (went: Gave) => {
    setStopFailed(went.kept ? went.words : null);
    setTold({ words: went.kept ? '' : went.words });
  };
  /** Stop its agent where the Inbox can, then the move; a stop that fails moves nothing. */
  const stop = async () => {
    setStopFailed(null);
    if (stops) await inboxApi.launchStop(stops, from);
  };
  const onStopFailed = (cause: unknown) => setStopFailed(words(cause, 'Its agent did not stop. Try again.'));
  const project = projectRoot === null ? null : { id: card.project_id, name: projectName, root: projectRoot };
  const holderName = cardHolder(card) ? (card.sent?.session_name ?? (typeof agent === 'object' ? (agent?.label ?? agent?.title ?? null) : null)) : null;

  return (
    <CardPanel
      card={card}
      history={history}
      initiatives={initiatives}
      onInitiative={onInitiative}
      onPriority={onPriority}
      refs={refs}
      projectName={projectLabel}
      repo={repo}
      state={state}
      failed={stopFailed ?? failed}
      holderName={holderName && cardHolder(card) && holderName !== inboxAgentName(cardHolder(card)!) ? holderName : null}
      givable={givable}
      give={{
        open: listOpen,
        onToggle: () => setListOpen((was) => !was),
        list: givable && (
          <GiveList
            open={listOpen}
            words={card}
            from={from}
            project={project}
            places={gives.places}
            machines={machines}
            sessions={hereSessions}
            home={home}
            phone={phone}
            host={typeof document === 'undefined' ? null : document.querySelector<HTMLElement>('.pn-inbox')}
            onClose={() => setListOpen(false)}
            onGive={(to, trust) => {
              setListOpen(false);
              void (stops ? stop() : Promise.resolve()).then(() => gives.give(card, to, trust).then(gave), (cause) => gives.fail(card, to, words(cause, 'Its agent did not stop.')));
            }}
          />
        ),
      }}
      before={waiting ? 'take-back' : stops ? 'stop' : null}
      onTakeBack={
        waiting && card.sent
          ? async () => {
              try {
                onChanged({ ...(await cardApi.unsend(card.id, card.sent!.at)), machine: card.machine });
                return null;
              } catch (cause) {
                onChanged();
                return keptWords(cause, 'It was not taken back. Try again.');
              }
            }
          : null
      }
      onAsk={
        askTarget
          ? async () => {
              try {
                await tellAgent(inboxCardAskBody(card), askKey.current);
                askKey.current = newUuid();
                return null;
              } catch (cause) {
                return words(cause, 'Nothing was sent.');
              }
            }
          : null
      }
      told={told}
      onTryAgain={() => void gives.tryAgain(card).then((went) => (went?.card || went?.kept ? gave(went) : (went && gave(went), setListOpen(true))))}
      onTitle={async (title) => {
        try {
          onChanged((await inboxApi.editCard(card.id, { op: 'edit', title })).card);
          return true;
        } catch (cause) {
          if (!(cause instanceof InboxHeldError)) return false;
          onHeld(cause);
          return true;
        }
      }}
      rowOf={rowOf}
      phone={phone}
      now={now}
      onClose={onClose}
      onColumn={onLane}
      onShip={() => void stop().then(() => onMove({ op: 'move', column: 'done' }), onStopFailed)}
      onRestore={() => onMove({ op: 'restore' })}
      onDrop={(reason, fromMenu) => void stop().then(() => onMove({ op: 'drop', reason }, fromMenu), onStopFailed)}
      dropAsk={dropAsk}
      onNotes={async (notes) => {
        try {
          onChanged((await inboxApi.editCard(card.id, { op: 'edit', notes })).card);
          return true;
        } catch (cause) {
          // Held for an asleep linked machine: kept, and saved there when it is back (the clock toast).
          if (!(cause instanceof InboxHeldError)) return false;
          onHeld(cause);
          return true;
        }
      }}
      onLink={async (ref) => {
        try {
          onChanged((await inboxApi.editCard(card.id, { op: 'link', ref })).card);
          return null;
        } catch (cause) {
          return cause instanceof Error ? cause.message : 'Not linked.';
        }
      }}
      onUnlink={async (url) => {
        try {
          onChanged((await inboxApi.editCard(card.id, { op: 'unlink', url })).card);
          return null;
        } catch (cause) {
          return cause instanceof Error ? cause.message : 'Not removed.';
        }
      }}
      onOpenThread={onOpenThread}
    />
  );
}
