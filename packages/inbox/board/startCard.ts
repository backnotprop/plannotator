import { inboxCardCarried, inboxCardOldIds, inboxCardRefsOf, inboxCardStartBody, isInboxCardSentWaiting, type InboxCardRoute, type InboxCardWire } from '@plannotator/core/inbox-types';
import { inboxApi, InboxApiError, InboxHeldError, type StartThreadInput } from '../api';
import { farMachine } from './farCards';
import { routeTo, type CardAgent } from './cardRoute';

type Launch = Extract<StartThreadInput['to'], { launch: unknown }>['launch'];

export interface StartCardInput {
  card: InboxCardWire;
  agent: CardAgent;
  /** This computer's id and name (null: it links to none), and any linked computer's name. */
  self: { id: string; name: string } | null;
  machineName: (id: string | null) => string;
  /** The card's computer keeps no choice (an older Inbox): this window's own key stands for the route's. */
  key: string | null;
  /** The card's tag by name, for a computer with tags of its own. */
  tagName: () => string | null;
  /** The new session's folder trust, as its button said it. */
  trust: Launch['trust'] | null;
  /** The card's thread to go on in, while its own agent takes it. */
  thread: string | null;
  /** The card as each step left it, so what is on screen is true if a later step fails. */
  onCard: (card: InboxCardWire) => void;
}

/** How often a card that keeps changing on its way to another computer is read again before the person is told. */
const TRIES = 5;

/**
 * Start: the card goes to exactly the agent its line shows. Each step can be done again: the route keeps the send's key
 * and the card's id on another computer, so a press after a lost answer (or in another window) sends nothing twice.
 *
 * An agent on another computer works on cards of its own Inbox, so the card moves there first: made there, let go here
 * (refused if it changed on the way: carried again), and only then sent. If the send fails it waits there, not sent.
 */
export async function startCard(input: StartCardInput): Promise<InboxCardWire> {
  try {
    return await started(input);
  } catch (cause) {
    // Sent already: by this press before its answer was lost, or in another window. The card says to whom.
    if (cause instanceof InboxApiError && cause.code === 'card_sent') return (await inboxApi.card(input.card.id)).card;
    throw cause;
  }
}

async function started(input: StartCardInput): Promise<InboxCardWire> {
  const { agent, onCard } = input;
  const from = farMachine(input.card);
  const across = agent.machine !== from;
  const idOf = (machine: string | null) => machine ?? input.self!.id;
  let card = input.card;
  // Sent before, and its agent is gone: that message is taken back first, or nothing more happens.
  if (isInboxCardSentWaiting(card)) onCard((card = (await inboxApi.editCard(card.id, { op: 'unsend', sent: card.sent!.at })).card));
  let route: Pick<InboxCardRoute, 'key' | 'card'>;
  if (input.key) route = { key: input.key };
  else {
    card = (await inboxApi.editCard(card.id, { op: 'route', route: { to: routeTo(agent), ...(across ? { machine: idOf(agent.machine), machine_name: input.machineName(agent.machine) } : {}) } })).card;
    route = card.route!;
  }
  const project = agent.kind === 'launch' ? (agent.launch.folder || agent.launch.scratch ? null : agent.launch.project.id) : (agent.target?.project.id ?? null);
  if (across && project !== null) card = await carry(input, card.id, route, { project });
  if (across && project !== null) onCard(card);

  // A folder the other Inbox has not seen has no project until its first message: the message goes first there.
  const id = across && project === null ? route.card! : card.id;
  const thread = await send(input, agent, inboxCardStartBody({ ...card, id }), card.title, route.key);
  if (across && project === null) return carry(input, card.id, route, { thread_id: thread });
  return (await inboxApi.editCard(card.id, { op: 'send', thread_id: thread, ...(agent.kind === 'session' && agent.name ? { session_name: agent.name.slice(0, 200) } : {}) })).card;
}

async function send(input: StartCardInput, agent: CardAgent, body: string, title: string, key: string): Promise<string> {
  const idempotency_key = `card-start:${key}`;
  try {
    if (agent.kind === 'session' && input.thread) {
      const sent = await inboxApi.newMessage(input.thread, { session: agent.session, body, idempotency_key });
      if (!sent.message) throw new InboxHeldError(sent.held!, null);
      return sent.message.id;
    }
    const to: StartThreadInput['to'] = agent.kind === 'session' ? { host: agent.host, session: agent.session } : { launch: launchOf(agent, input.trust) };
    return (await inboxApi.startThread({ to, body, idempotency_key, thread_name: title, thread_name_auto: true }, agent.machine)).thread_id;
  } catch (cause) {
    // Sent under this key before the card's words changed: that message is the one.
    if (cause instanceof InboxApiError && cause.code === 'idempotency_key_reused' && cause.messageId) return cause.messageId;
    throw cause;
  }
}

function launchOf({ launch }: Extract<CardAgent, { kind: 'launch' }>, trust: Launch['trust'] | null): Launch {
  const { project, name: _name, folder, create, scratch, agent, ...choice } = launch;
  const where = scratch ? { scratch } : folder ? { folder, ...(create ? { create } : {}) } : { project_id: project.id };
  return { agent, ...where, ...(trust ? { trust } : {}), ...choice } as Launch;
}

/** The card made on the agent's computer and let go here, with what it holds at that moment. */
async function carry(input: StartCardInput, id: string, route: Pick<InboxCardRoute, 'key' | 'card'>, into: { project: string } | { thread_id: string }): Promise<InboxCardWire> {
  const { agent } = input;
  const from = farMachine(input.card);
  const source = from ?? input.self!.id;
  for (let left = TRIES; ; left -= 1) {
    const { card, history } = await inboxApi.card(id);
    if (card.moved_to) return (await inboxApi.card(card.moved_to.card)).card;
    const made = (
      await inboxApi.takeCard(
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
          route: { key: route.key, to: routeTo(agent) },
          moved_from: {
            machine: source,
            machine_name: input.machineName(from),
            card: card.id,
            before: inboxCardOldIds(card),
            threads: [...card.threads.map((thread) => ({ id: thread, machine: source })), ...(card.moved_from?.threads ?? [])],
            history,
          },
        },
        agent.machine,
      )
    ).card;
    // Sent there already: it holds the words of the message, and a change made since is put on it.
    if (made.title !== card.title || (made.notes ?? null) !== (card.notes ?? null)) await inboxApi.editCard(made.id, { op: 'edit', title: card.title, notes: card.notes });
    try {
      await inboxApi.retireCard(id, { machine: agent.machine ?? input.self!.id, machine_name: input.machineName(agent.machine), card: made.id, was: inboxCardCarried(card) });
      return (await inboxApi.card(made.id)).card;
    } catch (cause) {
      if (!(cause instanceof InboxApiError && cause.code === 'card_changed') || left <= 1) throw cause;
    }
  }
}
