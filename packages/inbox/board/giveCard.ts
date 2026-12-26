import { inboxCardCarried, inboxCardOldIds, inboxCardRefsOf, inboxCardStartBody, type InboxCardRoute, type InboxCardWire } from '@plannotator/core/inbox-types';
import { inboxApi, InboxApiError, InboxHeldError, type StartThreadInput } from '../api';
import { linkedMachineFacts, rememberMachine } from '../inboxUrl';
import { newUuid } from '../uuid';
import { cardApi } from './cardApi';
import { routeTo, type CardAgent } from './cardRoute';
import { farMachine } from './farCards';

type Launch = Extract<StartThreadInput['to'], { launch: unknown }>['launch'];
export type GiveTrust = NonNullable<Launch['trust']>;

/** What a give needs to know of the linked computers. */
export interface GivePlaces {
  /** This computer's id (null: it links to none). */
  self: string | null;
  machineName: (id: string | null) => string;
  /** Whether that computer's Inbox gives cards in one step and lets them go to another (mark `card-take`). */
  takes: (machine: string | null) => boolean;
}

export interface GiveInput extends GivePlaces {
  card: InboxCardWire;
  agent: CardAgent;
  /** Its agent has not picked it up: that give is taken back first, and refused when the agent has it after all. */
  takeBack: boolean;
  trust: GiveTrust | null;
  /** The card's own thread, when it goes back to the agent that has it: the message goes on there. */
  thread: string | null;
  /** The card's tag by name, for a computer with tags of its own. */
  tagName: () => string | null;
  /** The card as each step left it, so what is on screen is true if a later step fails. */
  onCard: (card: InboxCardWire) => void;
}

/** How often a card that keeps changing on its way to another computer is read again before the person is told. */
const TRIES = 5;

const at = (card: InboxCardWire, machine: string | null): InboxCardWire => ({ ...card, machine: machine ?? undefined });
const code = (cause: unknown) => (cause instanceof InboxApiError ? cause.code : null);

/**
 * Give a card to an agent. Each step can be done again: the route keeps the message's key and the card's id on another
 * computer, so a second press, another window or a retry after a lost answer sends one message.
 *
 * An agent works on cards of its own computer's Inbox, so for one on another computer the card moves there first: made
 * there, let go here (refused if it changed on the way: carried again), and only then given, with its message.
 */
export async function giveCard(input: GiveInput): Promise<InboxCardWire> {
  try {
    return await given(input);
  } catch (cause) {
    // Given already: by this press before its answer was lost, or in another window. The card says to whom.
    if (code(cause) !== 'card_sent') throw cause;
    const { card } = await inboxApi.card(input.card.id);
    if (card.moved_to) return at((await inboxApi.card(card.moved_to.card)).card, card.moved_to.machine === input.self ? null : card.moved_to.machine);
    if (!card.sent && !card.route) throw cause;
    return at(card, farMachine(input.card));
  }
}

async function given(input: GiveInput): Promise<InboxCardWire> {
  const { agent, onCard } = input;
  const from = farMachine(input.card);
  if (!input.takes(from)) return givenByOlder(input);
  let card = input.card;
  if (input.takeBack && card.sent && agent.kind === 'session' && agent.machine === from) {
    // Its message waits for this very agent: an answer that was lost, tried again.
    const { card: now } = await inboxApi.card(card.id);
    if (now.sent?.at === card.sent.at && now.sent.to.kind === 'agent' && now.sent.to.session === agent.session) return at(now, from);
  }
  if (input.takeBack && card.sent) onCard((card = at(await cardApi.unsend(card.id, card.sent.at), from)));
  card = await finishCarry(input, card);
  const across = agent.machine !== from;
  const route = {
    to: routeTo(agent),
    ...(card.sent ? { sent: card.sent.at, picked_up: card.picked_up } : {}),
    ...(card.route ? { instead: card.route.key } : {}),
    ...(across ? { machine: agent.machine ?? input.self!, machine_name: input.machineName(agent.machine) } : {}),
  };
  onCard((card = at(await cardApi.route(card.id, route), from)));
  if (across) onCard((card = await carry(input, card, agent.machine)));
  return send(input, card);
}

/** Whether an agent on `reader` can read a thread `holder` keeps, now: its own Inbox's, or one across a link its Inbox can ask. */
function agentReads(reader: string | null, holder: string | null, self: string | null): boolean {
  if (reader === holder) return true;
  if (reader !== self && holder !== self) return false;
  const far = linkedMachineFacts((holder === self ? reader : holder) ?? '');
  return far !== null && far.state === 'online' && far.marks.includes('agent-read') && (holder !== self || far.both_ways);
}

/** Who the start message names as having had the card before: nobody when that is the agent it goes to. */
export function startEarlier({ agent, self }: Pick<GiveInput, 'agent' | 'self'>, card: InboxCardWire): { name: string; thread: string | null } | null {
  const had = card.route?.earlier;
  if (!had || (agent.kind === 'session' && agent.session === had.session)) return null;
  const readable = agentReads(agent.machine ?? self, had.machine ?? farMachine(card) ?? self, self);
  return { name: had.name, thread: (readable && had.thread) || null };
}

async function send(input: GiveInput, card: InboxCardWire): Promise<InboxCardWire> {
  const { agent, trust } = input;
  const key = card.route!.key;
  const message = { body: inboxCardStartBody(card, startEarlier(input, card)), idempotency_key: `card-start:${key}`, card: { id: card.id, key, ...(agent.kind === 'session' && agent.name ? { session_name: agent.name.slice(0, 200) } : {}) } };
  try {
    if (agent.kind === 'session' && input.thread) {
      const sent = await inboxApi.newMessage(input.thread, { session: agent.session, ...message });
      if (sent.held) throw new InboxHeldError(sent.held, null);
      return at(('card' in sent && sent.card) || (await inboxApi.card(card.id)).card, agent.machine);
    }
    const sent = await inboxApi.startThread({ to: startTo(agent, trust), ...message }, agent.machine);
    return at(sent.card ?? (await inboxApi.card(card.id)).card, agent.machine);
  } catch (cause) {
    if (code(cause) !== 'idempotency_key_reused') throw cause;
    // Sent under this key before the card's words changed: that message is the one.
    const now = (await inboxApi.card(card.id)).card;
    return at(now.sent?.key === key ? now : await cardApi.sent(card.id, (cause as InboxApiError).messageId!), agent.machine);
  }
}

const olderKeys = new Map<string, string>();

/** The card's computer has an older Inbox: only its own agents, the message first and the card marked after it. */
async function givenByOlder({ card, agent, trust }: GiveInput): Promise<InboxCardWire> {
  const press = `${card.id}|${card.sent?.at ?? ''}|${JSON.stringify(routeTo(agent))}`;
  const key = olderKeys.get(press) ?? newUuid();
  olderKeys.set(press, key);
  const { thread_id } = await inboxApi.startThread({ to: startTo(agent, trust), body: inboxCardStartBody(card), idempotency_key: `card-start:${key}` }, agent.machine);
  const sent = await cardApi.sent(card.id, thread_id);
  olderKeys.delete(press);
  return at(sent, agent.machine);
}

function startTo(agent: CardAgent, trust: GiveTrust | null): StartThreadInput['to'] {
  if (agent.kind === 'session') return { host: agent.host, session: agent.session };
  const { project, name: _name, agent: host, ...choice } = agent.launch;
  return { launch: { agent: host, project_id: project.id, ...(trust ? { trust } : {}), ...choice } as Launch };
}

/** Made here, and the window went before the card left the computer it came from: it leaves there first. */
async function finishCarry(input: GiveInput, card: InboxCardWire): Promise<InboxCardWire> {
  const from = card.moved_from;
  if (!from || !card.route || card.sent || card.heard_at !== from.at) return card;
  const home = from.machine === input.self ? null : from.machine;
  rememberMachine([from.card], home);
  const { card: was } = await inboxApi.card(from.card);
  if (was.moved_to) return card;
  if (was.route?.card === card.id) return carry(input, at(was, home), farMachine(card));
  // Given to another agent there meanwhile, or taken back: that card is the one, and this copy goes.
  await cardApi.retire(card.id, { machine: from.machine, machine_name: input.machineName(home), card: was.id, was: '' });
  throw new InboxApiError(409, 'card_sent', 'This card was given already.');
}

/** The card made on `machine` and let go where it was, with what it holds at that moment. */
async function carry(input: GiveInput, from: InboxCardWire, machine: string | null): Promise<InboxCardWire> {
  const { agent } = input;
  const home = farMachine(from);
  const source = home ?? input.self!;
  const target = machine ?? input.self!;
  const route = from.route as InboxCardRoute;
  const into = 'launch' in route.to ? { project: route.to.launch.project.id } : agent.kind === 'session' && agent.project ? { project: agent.project } : { session: route.to.session };
  for (let left = TRIES; ; left -= 1) {
    const { card, history } = await inboxApi.card(from.id);
    if (card.moved_to) return at((await inboxApi.card(card.moved_to.card)).card, machine);
    const made = await cardApi.take(
      {
        ...into,
        id: route.card,
        title: card.title,
        notes: card.notes,
        refs: inboxCardRefsOf(card),
        column: card.column,
        priority: card.priority ?? null,
        initiative_name: input.tagName(),
        created_at: card.created_at,
        created_by: card.created_by,
        route: { key: route.key, to: route.to },
        moved_from: {
          machine: source,
          machine_name: input.machineName(home),
          card: card.id,
          before: inboxCardOldIds(card),
          ...(route.earlier ? { earlier: { ...route.earlier, machine: route.earlier.machine ?? source } } : {}),
          threads: [...card.threads.map((thread) => ({ id: thread, machine: source })), ...(card.moved_from?.threads ?? [])],
          history,
        },
      },
      machine,
    );
    try {
      await cardApi.retire(card.id, { machine: target, machine_name: input.machineName(machine), card: made.id, was: inboxCardCarried(card) });
      return at(made, machine);
    } catch (cause) {
      // Given to another agent meanwhile: the copy goes, the card stays where it was.
      if (code(cause) === 'card_sent') await cardApi.retire(made.id, { machine: source, machine_name: input.machineName(home), card: card.id, was: '' });
      if (code(cause) !== 'card_changed' || left <= 1) throw cause;
    }
  }
}
