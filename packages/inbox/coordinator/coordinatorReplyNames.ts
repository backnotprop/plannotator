import { namesList } from '../tags';
import { useCoordinatorChatName, useCoordinatorChatSession } from './coordinatorStore';

/**
 * Whom a coordinator chat's reply goes to, as its box says it (the placeholder, the field's name, what a Send
 * announces): the coordinator's own agent by the coordinator's name, anyone else the person picked by theirs. Null in
 * every other thread.
 *
 * `chosen`: the box's recipients, none when it offers no choice. `handedTo`: the agent a hand-off sends the words to.
 * `answers`: the session the words go to unaimed, its agent where the record does not say which one is.
 */
export function useCoordinatorReplyNames(
  thread: Parameters<typeof useCoordinatorChatName>[0],
  chosen: readonly { session: string; label: string }[],
  handedTo: string | null,
  answers: string | null,
): string | null {
  const name = useCoordinatorChatName(thread);
  const own = useCoordinatorChatSession(thread?.thread_id) ?? answers;
  if (name === null) return null;
  if (chosen.length === 0) return handedTo ?? name;
  return namesList(chosen.map((row) => (row.session === own ? name : row.label)));
}
