import { useEffect, useMemo, useState } from 'react';
import type { InboxAgentsGroup, InboxCardWire, InboxListRow } from '@plannotator/core/inbox-types';
import { inboxAgentsNow, subscribeInboxAgents } from '../agentsList';
import type { ComposeSessionsModel, MachineView } from '../api';
import { cardAgents, cardState, type CardAgents, type CardState } from './cardState';
import { useGives } from './gives';

const stateKey = (groups: readonly InboxAgentsGroup[] | null): string => JSON.stringify((groups ?? []).map((g) => [g.machine, g.total, g.agents.map((a) => [a.session, a.state, a.launch?.run, a.launch?.started])]));

/** Every agent, drawn again only when one starts, ends, or begins or ends its turn: never for a poll. */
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
export function useCardStates(input: { rowOf: (threadId: string) => InboxListRow | null; now: number; machines: readonly MachineView[]; sessions: ComposeSessionsModel | null }): CardStates {
  const { rowOf, now, machines, sessions } = input;
  const groups = useAgentStates();
  const gives = useGives();
  const self = machines.find((m) => m.self)?.id ?? null;
  const agents = useMemo(() => cardAgents(groups, self), [groups, self]);
  const idle = useMemo(() => new Set(sessions?.projects.flatMap((p) => p.sessions.filter((s) => s.busy === false).map((s) => s.session))), [sessions]);
  const asleep = useMemo(() => new Set(machines.filter((m) => !m.self && m.state !== 'online').map((m) => m.id)), [machines]);
  return { agents, of: (card) => cardState(card, { rowOf, agents, now, give: gives.get(card.id), asleep: !!card.machine && asleep.has(card.machine), resting: (session) => idle.has(session) }) };
}
