/**
 * New message's `/ship` (thread/shipCommand.ts; it replaced the Ship it chip): a message that starts with `/ship` starts
 * its thread shipping. The Send carries `ship_it` and the words after `/ship`; the agent reads the instruction after
 * them (server inbox-compose.ts). A draft keeps `/ship` in its words; one saved with the old chip on gets it back there.
 */
import { useMemo, useRef } from 'react';
import type { ComposerCommand } from '../components/ComposerFieldBase';
import { inboxSkillFilter } from '../skills';
import { shipCommandRow, shipCommandWords, withoutShipSkill } from '../thread/shipCommand';

/** `offered`: not while Coordinator is pressed, nor in a review box. */
export function useShipCompose(offered: boolean, setBody: (words: string) => void) {
  const live = useRef(setBody);
  live.current = setBody;
  const commands = useMemo<readonly ComposerCommand[] | undefined>(() => (offered ? [shipCommandRow((words) => live.current(words))] : undefined), [offered]);
  /** The field's skills: a skill named `ship` is behind the Inbox's `/ship` while it is offered. */
  const filter = useMemo(() => withoutShipSkill(inboxSkillFilter(false), offered), [offered]);
  /** The message's words and what its Send carries: `/ship` taken off its head, `ship_it` on. */
  const split = (body: string, here = true): { words: string; send: { ship_it?: true } } => {
    const words = offered && here ? shipCommandWords(body) : null;
    return words === null ? { words: body, send: {} } : { words, send: { ship_it: true } };
  };
  return { commands, filter, split };
}
