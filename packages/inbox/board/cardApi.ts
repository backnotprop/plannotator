import type { InboxCardRouteTo, InboxCardWire } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { cardUrl } from '../cardsWire';
import { inboxUrl, rememberMachine } from '../inboxUrl';

/** The writes that give a card to an agent, take it back, and carry it between linked computers (giveCard.ts). */
const write = (id: string, body: Record<string, unknown>, rest = '') => post<{ card: InboxCardWire }>(cardUrl(id, rest), body).then((answer) => answer.card);

export const cardApi = {
  /** Who it goes to, before anything is sent. `sent`, `instead`: the give and the route this window saw, so another window's stands. */
  route: (id: string, route: { to: InboxCardRouteTo; machine?: string; machine_name?: string; sent?: string; picked_up?: boolean; instead?: string }) => write(id, { op: 'route', route }),
  /** Taken back: refused once its agent has it. */
  unsend: (id: string, sent: string) => write(id, { op: 'unsend', sent }),
  /** An older Inbox marks the card after the message. */
  sent: (id: string, thread_id: string, session_name?: string) => write(id, { op: 'send', thread_id, ...(session_name ? { session_name } : {}) }),
  /** The card made on the agent's computer, with its history and who it goes to. */
  take: (input: Record<string, unknown>, machine: string | null) =>
    post<{ card: InboxCardWire }>(inboxUrl('/cards', undefined, machine), input).then(({ card }) => {
      rememberMachine([card.id, card.project_id], machine);
      return card;
    }),
  /** It is on `machine` now, as `card`. `was` (inboxCardCarried): refused `card_changed` when it changed since. */
  retire: (id: string, input: { machine: string; machine_name: string; card: string; was: string }) => write(id, input, '/moved'),
};
