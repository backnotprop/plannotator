/**
 * Who speaks in a coordinator's chat, in the window's main bundle. Its own replies (its agent's sessions, `speakers`:
 * CoordinatorParts.tsx `useSpeakers`) show its name once per run. An agent
 * that ran it before a switch (`former`) carries its name too and keeps its head, whose mark, tooltip and spoken name say
 * which agent it was. Every other author keeps their own name and head, with their computer's name when it is another
 * one. Pure.
 */
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { isScriptPost } from '../thread/helpers';
import type { ThreadSpeaker } from '../thread/speaker';

type Speakers = ReadonlyMap<string, string> | null;

const carriesItsName = (message: InboxMessageWire, speakers: Speakers): boolean => {
  const { author } = message;
  return author.kind === 'agent' && !message.coordinator_guest && !author.machine && !isScriptPost(message) && !!speakers?.has(author.session ?? '');
};

/** A reply of the coordinator as it runs now, including session continuations. */
export const speaksForCoordinator = (message: InboxMessageWire, speakers: Speakers, former: ReadonlySet<string>): boolean =>
  carriesItsName(message, speakers) && !former.has((message.author as { session?: string | null }).session ?? '');

/** The speaker of a message in the chat: `of` names it, given the names its sessions go by (none for a guest). */
export function coordinatorChatSpeaker(message: InboxMessageWire, speakers: Speakers, of: (names: Speakers) => ThreadSpeaker): ThreadSpeaker {
  const speaker = of(carriesItsName(message, speakers) ? speakers : null);
  const machine = message.author.kind === 'agent' ? message.author.machine_name : null;
  return machine ? { ...speaker, name: `${speaker.name} · ${machine}` } : speaker;
}

/** A divider doesn't change speakers. The first visible answer after a fold does need its name. */
export function coordinatorReplyPosition(message: InboxMessageWire, previous: InboxMessageWire | undefined, hidden: ReadonlySet<string>, speakers: Speakers, former: ReadonlySet<string>) {
  if (!speaksForCoordinator(message, speakers, former)) return undefined;
  return previous && !hidden.has(previous.id) && speaksForCoordinator(previous, speakers, former) ? 'continuation' : 'first';
}
