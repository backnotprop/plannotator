import type { InboxCardRouteLaunch, InboxCardRouteTo, InboxCardWire } from '@plannotator/core/inbox-types';
import { farMachine } from './farCards';

/** Who a card is given to. `machine`: the linked computer it is on, null for this one. `project`: where its session works, when the Inbox knows it. */
export type CardAgent = { machine: string | null } & (
  | { kind: 'session'; session: string; host: string; name: string | null; project: string | null }
  | { kind: 'launch'; launch: InboxCardRouteLaunch }
);

export const routeTo = (agent: CardAgent): InboxCardRouteTo => (agent.kind === 'launch' ? { launch: agent.launch } : { session: agent.session, host: agent.host, name: agent.name });

export const agentOfRoute = (to: InboxCardRouteTo, machine: string | null): CardAgent => ('launch' in to ? { kind: 'launch', launch: to.launch, machine } : { kind: 'session', ...to, project: null, machine });

/** The computer a card's route names, as this window names it (null: this one). A route with none is on the card's own computer. */
export function routeMachine(card: InboxCardWire, self: string | null): string | null {
  const on = card.route?.machine ?? null;
  return on === null ? farMachine(card) : on === self ? null : on;
}
