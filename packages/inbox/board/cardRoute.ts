import { inboxCardOldIds, isInboxCardSentWaiting, isInboxCardStartable, type InboxCardRouteLaunch, type InboxCardRouteTo, type InboxCardWire, type InboxListRow } from '@plannotator/core/inbox-types';
import type { ComposeSessionsModel } from '../api';
import { composeTargets, findTarget, type ComposeTarget } from '../compose/model';
import { farMachine } from './farCards';

type Projects = ComposeSessionsModel['projects'];

/** Who the opened card's line shows, and Start sends to. `machine`: the linked computer it is on, null for this one. */
export type CardAgent =
  | { kind: 'session'; session: string; host: string; name: string | null; target: ComposeTarget | null; machine: string | null }
  | { kind: 'launch'; launch: InboxCardRouteLaunch; machine: string | null };

/** Its message waits for a session that is not there. Not one an agent has or may have (`handed`, `stuck`): the server's take-back refuses those too. */
const GONE = new Set<string>(['away', 'ended', 'undelivered']);

/**
 * The card was sent and its agent is gone before it took it (`row`: the list row of the thread it was sent in), so it can
 * go to another: Start takes the message back first. Never a session started for it, whose first message stays,
 * nor a message its agent may have all the same: that one cannot be taken back.
 */
export const cardUndelivered = (card: InboxCardWire, row: InboxListRow | null): boolean => agentGone(card, row) && !row!.delivery!.may_have_gone;

const agentGone = (card: InboxCardWire, row: InboxListRow | null): boolean => isInboxCardSentWaiting(card) && !!row?.delivery && row.run === undefined && GONE.has(row.delivery.reason);

/** What the Board says of a sent card whose agent went before it took it, or null while its message is on its way. */
export const cardStuckWords = (card: InboxCardWire, row: InboxListRow | null): string | null =>
  !agentGone(card, row) ? null : row!.delivery!.reason === 'undelivered' ? 'Not delivered' : 'Waiting for its session';

/** Whether the line's agent is a menu and Start shows: not begun, and not sent (or its agent went before it took it). */
export const cardWaits = (card: InboxCardWire, row: InboxListRow | null): boolean => isInboxCardStartable(card) && (!isInboxCardSentWaiting(card) || cardUndelivered(card, row));

/** The computer a card's route names, as this window names it (null: this one). A route with none is on the card's own computer. */
export function routeMachine(card: InboxCardWire, self: string | null): string | null {
  const on = card.route?.machine ?? null;
  return on === null ? farMachine(card) : on === self ? null : on;
}

/**
 * Who a waiting card goes to: the person's choice while it runs; else the card's own agent while it runs; else the one
 * agent running in the card's project, or of several the one the person last sent to. Null: nobody can be told, so the
 * person chooses. A choice whose session ended is never swapped for another. `sessionsOn`: a computer's running
 * sessions, null until they are read (then a choice stands as it was kept).
 */
export function cardAgentOf(input: {
  card: InboxCardWire;
  self: string | null;
  projectRoot: string | null;
  sessionsOn: (machine: string | null) => Projects | null;
  lastSent: string | null;
}): CardAgent | null {
  const { card, self } = input;
  const route = card.route;
  if (route) {
    const machine = routeMachine(card, self);
    if ('launch' in route.to) return { kind: 'launch', launch: route.to.launch, machine };
    const projects = input.sessionsOn(machine);
    const target = projects ? findTarget(projects, route.to.session) : null;
    return target || !projects ? { kind: 'session', ...route.to, target, machine } : null;
  }
  const machine = farMachine(card);
  const projects = input.sessionsOn(machine);
  if (!projects) return null;
  const session = (target: ComposeTarget): CardAgent => ({ kind: 'session', session: target.session, host: target.host, name: null, target, machine });
  // Sent, and its session went before it took it: that one is not named again while the list still holds it.
  const gone = isInboxCardSentWaiting(card) && card.sent!.to.kind === 'agent' ? card.sent!.to.session : null;
  const own = card.agent?.kind === 'agent' && card.agent.session !== gone ? findTarget(projects, card.agent.session) : null;
  if (own) return session(own);
  const here = projects.find((g) => g.project.id === card.project_id || (input.projectRoot !== null && g.project.root === input.projectRoot));
  const live = here ? composeTargets([here]).filter((t) => t.session !== gone) : [];
  const one = live.length === 1 ? live[0] : live.find((t) => t.session === input.lastSent);
  return one ? session(one) : null;
}

export const routeTo = (agent: CardAgent): InboxCardRouteTo => (agent.kind === 'launch' ? { launch: agent.launch } : { session: agent.session, host: agent.host, name: agent.name });

/** The card an address names: by its id, or the id it had before it went to another computer. */
export const cardById = <T extends InboxCardWire>(cards: readonly T[], id: string | null | undefined): T | null =>
  id ? (cards.find((c) => c.id === id) ?? cards.find((c) => inboxCardOldIds(c).includes(id)) ?? null) : null;
