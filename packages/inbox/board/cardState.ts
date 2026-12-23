import { INBOX_CARD_LIVE_COLUMNS, inboxAgentName, inboxCardHolder as cardHolder, inboxLaunchStops, isInboxCardPersonColumn, isInboxCardSentWaiting, type InboxAgent, type InboxAgentsGroup, type InboxCardColumn, type InboxCardWire, type InboxListRow } from '@plannotator/core/inbox-types';
import type { Give } from './gives';
import { waitingThread } from './model';

export { cardHolder };

type RowOf = (threadId: string) => InboxListRow | null | undefined;

/**
 * How a card stands with its agent: the one line under a small card's title and at the top of the opened card.
 *
 * - `giving`: on its way to one. `unsent`: it never got there, so the card is in its column again.
 * - `waiting`: given, not picked up. `needs`: the person's turn. `ended`: its agent went before it was done.
 * - `stopped`: its session was stopped (`you`: by the person); a reply starts it again.
 * - `working`: an agent has it; `atWork` while its list says it works now, `resting` once its turn is known to be over
 *   (or its computer sleeps, or the list has it no more and nobody knows whether it ended): neither for a session that reports no turns. `none`: In progress, no agent.
 */
export type CardState =
  | { kind: 'giving' }
  | { kind: 'unsent'; why: string | null }
  | { kind: 'waiting' }
  | { kind: 'needs'; text: string; thread: string | null }
  | { kind: 'working'; atWork: boolean; resting: boolean }
  | { kind: 'ended'; at: string | null }
  | { kind: 'stopped'; name: string; you: boolean }
  | { kind: 'none' };

/** A give another window started and never finished shows as not sent after this long. */
const GIVE_LOST_MS = 30_000;

/** When the next such give shows as not sent, or null while there is none. */
export function nextLostGive(cards: readonly InboxCardWire[], now: number): number | null {
  const due = cards.flatMap((card) => (card.route ? [Date.parse(card.route.at) + GIVE_LOST_MS] : [])).filter((at) => at > now);
  return due.length ? Math.min(...due) : null;
}

export interface CardAgents {
  /**
   * Its agent as the agents list has it, `ended` when its computer knows it ended, `unheard` when the list has it no
   * more and nobody knows, or null while the list says nothing.
   */
  of: (card: InboxCardWire) => InboxAgent | 'ended' | 'unheard' | null;
  /** When an ended one was last seen, when the list still has it. */
  endedAt: (card: InboxCardWire) => string | null;
}

/** `self`: this computer's id in the merged list. A session past a list's cap is not known to have ended. */
export function cardAgents(groups: readonly InboxAgentsGroup[] | null, self: string | null): CardAgents {
  const machines = new Map<string, { by: Map<string, InboxAgent>; ended: Set<string>; whole: boolean }>();
  for (const group of groups ?? []) {
    const by = new Map<string, InboxAgent>();
    for (const agent of [...group.agents, ...(group.past_cap ?? [])]) {
      for (const id of [...(agent.continues ?? []), ...(agent.launch ? [`launch:${agent.launch.id}`, agent.launch.thread_id] : []), agent.session]) if (!by.has(id) || id === agent.session) by.set(id, agent);
    }
    machines.set(group.machine && group.machine !== self ? group.machine : '', { by, ended: new Set(group.cards_ended), whole: group.agents.length >= group.total || group.agents.some((agent) => agent.state === 'ended') });
  }
  const find = (card: InboxCardWire) => {
    const list = machines.get(card.machine ?? '');
    const session = card.agent?.kind === 'agent' ? card.agent.session : null;
    return list && session ? (list.by.get(session) ?? (card.sent ? list.by.get(card.sent.thread_id) : undefined)) : undefined;
  };
  return {
    endedAt: (card) => find(card)?.last_seen_at ?? null,
    of: (card) => {
      const list = machines.get(card.machine ?? '');
      if (!list || card.agent?.kind !== 'agent') return null;
      const found = find(card);
      if (found && found.state !== 'ended') return found;
      if (found?.launch || list.ended.has(card.agent.session ?? '')) return 'ended';
      return found || list.whole ? 'unheard' : null;
    },
  };
}

/** Whether its agent has it: the card's own Inbox says (`picked_up`); an older one's does not, so its thread's row does. */
function pickedUp(card: InboxCardWire, rowOf: RowOf): boolean {
  if (!card.sent) return true;
  if (card.picked_up !== undefined) return card.picked_up;
  const row = rowOf(card.sent.thread_id);
  return !isInboxCardSentWaiting(card) || !!card.said || !!card.you || row?.delivery?.state === 'delivered' || !!row?.delivery?.may_have_gone || row?.run === 'working';
}

export function cardState(card: InboxCardWire, facts: { rowOf: RowOf; agents: CardAgents; give: Give | undefined; now: number; asleep: boolean; resting: (session: string, agent: InboxAgent) => boolean }): CardState | null {
  const { give, rowOf } = facts;
  if (give) return give.why === null ? { kind: 'giving' } : { kind: 'unsent', why: give.why };
  if (card.route) return facts.now - Date.parse(card.route.at) < GIVE_LOST_MS ? { kind: 'giving' } : { kind: 'unsent', why: null };
  if (card.unsent) return { kind: 'unsent', why: card.unsent.why };
  if (!INBOX_CARD_LIVE_COLUMNS.includes(card.column)) return null;
  if (isInboxCardPersonColumn(card.column)) return card.you ? { kind: 'needs', text: card.you, thread: null } : null;
  const asks = waitingThread(card, rowOf);
  if (asks) return { kind: 'needs', text: rowOf(asks)?.latest_preview || rowOf(asks)?.subject || 'a question', thread: asks };
  if (card.column !== 'in_progress' && !card.sent) return null;
  if (!cardHolder(card)) return { kind: 'none' };
  const known = facts.agents.of(card);
  if (!pickedUp(card, rowOf)) return { kind: 'waiting' };
  if (known === 'ended' && !facts.asleep) return card.column === 'in_progress' ? { kind: 'ended', at: facts.agents.endedAt(card) } : null;
  const agent = typeof known === 'object' ? known : null;
  if (agent?.launch?.stopped) return card.column === 'in_progress' ? { kind: 'stopped', name: inboxAgentName(card.agent!), you: agent.launch.stopped === 'you' } : null;
  const session = card.agent?.kind === 'agent' ? card.agent.session : null;
  const resting = known === 'unheard' || (agent?.state === 'idle' && (!!agent.launch || (session !== null && facts.resting(session, agent))));
  return { kind: 'working', atWork: !facts.asleep && agent?.state === 'working', resting: facts.asleep || resting };
}

/**
 * Whether an agent the list calls idle is known to be between turns: this computer's by its own sessions, a linked
 * one's by its list, which marks one that reports no turns. An Inbox from before that mark (it came before `agent-read`)
 * calls both idle, so nothing is known.
 */
export function agentRests(card: InboxCardWire, agent: InboxAgent, session: string, idle: ReadonlySet<string>, marksOf: (machine: string) => readonly string[]): boolean {
  if (!card.machine) return idle.has(session);
  return agent.live && !agent.turns_unknown && marksOf(card.machine).includes('agent-read');
}

/** Nobody works on it any more, though it was not done. */
export const hasStopped = (state: CardState | null): state is Extract<CardState, { kind: 'ended' | 'stopped' }> => state?.kind === 'ended' || state?.kind === 'stopped';

/** In progress puts first the cards that wait on the person, then the ones someone stopped, then those with no agent. */
export const stateRank = (state: CardState | null): number => (state?.kind === 'needs' || state?.kind === 'unsent' ? 0 : state?.kind === 'stopped' ? 1 : state?.kind === 'none' ? 2 : 3);

export const agentHasIt = (state: CardState | null, column: InboxCardColumn): boolean =>
  column === 'in_review' || column === 'done' || state?.kind === 'waiting' || state?.kind === 'needs' || state?.kind === 'working' || state?.kind === 'ended';

/** Its launch, when the Inbox can stop it. */
export function stoppable(agent: ReturnType<CardAgents['of']>): string | null {
  const launch = typeof agent === 'object' ? agent?.launch : null;
  return launch && inboxLaunchStops(launch.started === true, launch.run ?? null, !!launch.rex, launch.t3 === true || launch.orca === true, launch.turn_error === true) ? launch.id : null;
}

export const AGENT_ENDED = 'Its agent ended';

/** Its agent ended after a last word: the word stays the card's line, and its dot says the rest. */
export const endedWithWord = (state: CardState, said: string | null): boolean => state.kind === 'ended' && !!said;

/** The state in words, for a card's line. */
export function stateWords(state: CardState, said: string | null): string {
  switch (state.kind) {
    case 'giving':
      return 'Sending…';
    case 'unsent':
      return 'Could not be sent';
    case 'waiting':
      return 'Not picked up yet';
    case 'needs':
      return `Needs you: ${state.text}`;
    case 'working':
      return said ?? 'Picked up';
    case 'ended':
      return said ?? AGENT_ENDED;
    case 'stopped':
      return state.you ? `You stopped ${state.name}` : `${state.name} stopped`;
    case 'none':
      return 'No agent';
  }
}

/** The same for a card's spoken name. */
export const spokenState = (state: CardState, said: string | null): string => (endedWithWord(state, said) ? `${said}. ${AGENT_ENDED}` : stateWords(state, said));
