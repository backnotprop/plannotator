import { useEffect, useMemo, useState } from 'react';
import type { InboxAgentsGroup, InboxCardWire, InboxListRow } from '@plannotator/core/inbox-types';
import { inboxAgentsNow, subscribeInboxAgents } from '../agentsList';
import type { ComposeSessionsModel } from '../api';
import type { MachinesModel } from '../machines';
import { agentRests, cardAgents, cardState, type CardAgents, type CardState } from './cardState';
import { useGives } from './gives';

const stateKey = (groups: readonly InboxAgentsGroup[] | null): string => JSON.stringify((groups ?? []).map((g) => [g.machine, g.total, g.cards_ended, [...g.agents, ...(g.past_cap ?? [])].map((a) => [a.session, a.state, a.live, a.turns_unknown, a.launch?.run, a.launch?.started, a.launch?.stopped])]));

/** Every agent, drawn again only when one starts, ends, begins or ends its turn, or stops saying which: never for a poll. */
function useAgentStates(): readonly InboxAgentsGroup[] | null {
  const [groups, setGroups] = useState(inboxAgentsNow);
  useEffect(() => {
    let key = stateKey(inboxAgentsNow());
    setGroups(inboxAgentsNow());
    return subscribeInboxAgents(() => {
      const next = stateKey(inboxAgentsNow());
      if (next === key) return;
      key = next;
      setGroups(inboxAgentsNow());
    });
  }, []);
  return groups;
}

export interface CardStates {
  of: (card: InboxCardWire) => CardState | null;
  agents: CardAgents;
}

/** How each card stands with its agent (cardState.ts), from what the window knows now. */
export function useCardStates(input: { rowOf: (threadId: string) => InboxListRow | null; now: number; machines: MachinesModel | undefined; sessions: ComposeSessionsModel | null }): CardStates {
  const { rowOf, now, machines, sessions } = input;
  const groups = useAgentStates();
  const gives = useGives();
  // `all` is empty while no computer is linked, yet the list still names this one.
  const self = machines?.self ?? null;
  const agents = useMemo(() => cardAgents(groups, self), [groups, self]);
  const idle = useMemo(() => new Set(sessions?.projects.flatMap((p) => p.sessions.filter((s) => s.busy === false).map((s) => s.session))), [sessions]);
  const asleep = useMemo(() => new Set((machines?.linked ?? []).filter((m) => m.state !== 'online').map((m) => m.id)), [machines]);
  const marksOf = (machine: string) => machines?.linked.find((m) => m.id === machine)?.marks ?? [];
  return { agents, of: (card) => cardState(card, { rowOf, agents, now, give: gives.get(card.id), asleep: !!card.machine && asleep.has(card.machine), resting: (session, agent) => agentRests(card, agent, session, idle, marksOf) }) };
}
