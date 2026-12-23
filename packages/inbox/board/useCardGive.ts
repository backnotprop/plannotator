import { useCallback, useMemo } from 'react';
import { inboxMarksHave, type InboxCardWire, type InboxInitiative, type InboxListRow } from '@plannotator/core/inbox-types';
import { InboxApiError, InboxHeldError, type MachineView } from '../api';
import { agentOfRoute, routeMachine, routeTo, type CardAgent } from './cardRoute';
import type { CardState } from './cardState';
import { farMachine } from './farCards';
import { giveCard, type GivePlaces, type GiveTrust } from './giveCard';
import { givesNow, setGive } from './gives';

const HAS_IT = new Set(['agent_has_it', 'cannot_take_back']);

export type GiveNow = (card: InboxCardWire, agent: CardAgent, trust?: GiveTrust | null) => Promise<InboxCardWire | null>;

/** Giving a card, from the opened card, a small card's Try again and New card alike. How it goes is kept with the card's id (gives.ts), so every one of them says so. */
export function useCardGive(input: {
  machines: readonly MachineView[];
  initiatives: readonly InboxInitiative[];
  rowOf: (threadId: string) => InboxListRow | null;
  stateOf: (card: InboxCardWire) => CardState | null;
  onChanged: (card: InboxCardWire) => void;
}) {
  const { machines, initiatives, rowOf, stateOf, onChanged } = input;
  const places = useMemo<GivePlaces>(() => {
    const self = machines.find((m) => m.self) ?? null;
    return {
      self: self?.id ?? null,
      machineName: (id) => (id === null ? (self?.name ?? 'This computer') : (machines.find((m) => m.id === id)?.name ?? 'the other computer')),
      takes: (machine) => machine === null || inboxMarksHave(machines.find((m) => m.id === machine)?.marks, 'card-take'),
    };
  }, [machines]);

  /** Answers the card once an agent has it on the way, null when it was not sent (the card says so). */
  const give: GiveNow = async (card, agent, trust = null) => {
    if (givesNow().get(card.id)?.why === null) return null;
    const going = { to: routeTo(agent), machine: agent.machine, why: null };
    const ids = new Set([card.id]);
    const mark = (id: string) => (ids.add(id), setGive(id, going));
    mark(card.id);
    const session = card.agent?.kind === 'agent' ? card.agent.session : null;
    const own = agent.kind === 'session' && agent.session === session && agent.machine === farMachine(card);
    try {
      const given = await giveCard({
        ...places,
        card,
        agent,
        takeBack: stateOf(card)?.kind === 'waiting',
        trust,
        thread: own ? (card.threads.find((id) => rowOf(id)?.project.id === card.project_id) ?? card.threads[0] ?? null) : null,
        tagName: () => initiatives.find((i) => i.id === card.initiative)?.name ?? null,
        onCard: (now) => {
          mark(now.id);
          onChanged(now);
        },
      });
      ids.forEach((id) => setGive(id, null));
      onChanged(given);
      return given;
    } catch (cause) {
      const hasIt = cause instanceof InboxApiError && HAS_IT.has(cause.code ?? '');
      const why = cause instanceof InboxHeldError ? `${places.machineName(agent.machine ?? farMachine(card))} is asleep.` : cause instanceof Error ? cause.message : 'Nothing was sent.';
      ids.forEach((id) => setGive(id, hasIt ? null : { ...going, why }));
      if (hasIt) onChanged(card);
      return null;
    }
  };

  /** The agent a card could not be sent to, for Try again. */
  const again = useCallback(
    (card: InboxCardWire): CardAgent | null => {
      const failed = givesNow().get(card.id);
      if (failed) return agentOfRoute(failed.to, failed.machine);
      if (card.route) return agentOfRoute(card.route.to, routeMachine(card, places.self));
      return card.unsent ? agentOfRoute(card.unsent.to, farMachine(card)) : null;
    },
    [places],
  );
  /** False when there is no agent to try: the person picks one. */
  const tryAgain = async (card: InboxCardWire): Promise<boolean> => {
    const agent = again(card);
    if (!agent) return false;
    return (await give(card, agent)) !== null;
  };
  const fail = (card: InboxCardWire, agent: CardAgent, why: string) => setGive(card.id, { to: routeTo(agent), machine: agent.machine, why });
  return { places, give, tryAgain, fail };
}
