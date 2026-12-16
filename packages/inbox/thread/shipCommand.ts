/**
 * `/ship`, the reply box's Ship it (the owner, 2026-12-16: "Ship it should just be '/ship' command and not a button").
 * A reply that starts with `/ship` is a Send like any other (Thread.tsx `send`): its words, files, pictures, comments
 * and answers go to whom the box names, tags as a tag does, and the reply carrying the words also carries `ship_it`.
 * The thread's own Inbox puts the instruction after the words and the thread ships, by the agent that reply went to
 * (server inbox-ship-it.ts). While it ships already, only the reply goes; `/ship` alone then changes nothing and the
 * box stays as it was. Stuck, the instruction goes again. Nothing else starts it: a reply saying "ship it" is a reply.
 * The Inbox's `/ship` wins over a skill of the same name: that skill is hidden where `/ship` is offered
 * (`withoutShipSkill`). New message reads the same command (compose/shipCompose.ts).
 */
import { useMemo, useRef } from 'react';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import type { ComposerCommand } from '../components/ComposerFieldBase';
import { shipItOn } from '@plannotator/core/inbox-ship-it';
import { SHIP_IT_INSTRUCTION } from '@plannotator/core/inbox-pull-handoff';
import { apiPost } from '../api';
import { compactCommandRows } from '../compactMock';
import { threadUrl } from '../inboxUrl';
import type { InboxShipIt } from '@plannotator/core/inbox-types';

export const SHIP_COMMAND = { name: 'ship', description: 'Approve: the agent ships it without you' } as const;

/** The words after a leading `/ship` (any case; '' for the name alone), or null when the text does not start with it. */
export function shipCommandWords(text: string): string | null {
  const found = /^\/ship(?=\s|$)/i.exec(text.trim());
  return found ? text.trim().slice(found[0].length).trim() : null;
}

type SkillFilter = (entry: SkillCatalogEntry) => boolean;
/** The skills a box lists: where it offers `/ship` (`on`), a skill named `ship` (the person's, a plugin's) is behind the Inbox's own. */
export const withoutShipSkill = (filter: SkillFilter, on: boolean): SkillFilter => (on ? (entry) => entry.name !== SHIP_COMMAND.name && filter(entry) : filter);

/** Shipping now and not stuck: `/ship` adds nothing but what the reply carries. */
export const shipsNow = (shipIt: InboxShipIt | null | undefined): boolean => shipItOn(shipIt) && !shipIt.stuck;

/** The `/` list's row: a pick puts `/ship` at the head of the words. */
export const shipCommandRow = (change: (words: string) => void, focusEnd?: () => void): ComposerCommand => ({
  ...SHIP_COMMAND,
  run: (left: string) => (change(`/${SHIP_COMMAND.name} ${left.trim()}`), focusEnd?.()),
});

/** An Inbox from before `/ship` rode the reply (an older linked computer) sent it without the instruction: its own route ships it. */
export async function shipOnOlder(answer: { held?: unknown; ship_it?: unknown }, threadId: string): Promise<void> {
  if (!answer.held && !('ship_it' in answer)) await apiPost(threadUrl(threadId, '/ship-it'), { on: true, idempotency_key: crypto.randomUUID() });
}

interface Box {
  commands: readonly ComposerCommand[] | undefined;
}

/**
 * The reply box's commands, `/ship` first, then the box's others (`/side`, `/btw`). `shipIdle`: `/ship` alone, nothing
 * else to send (`more`), on a thread shipping already: the Send does nothing. `shipDrawn`: the words the sent reply
 * shows until the thread's Inbox answers (the instruction after the words, as it writes them).
 */
export function useShipCommand<B extends Box>(others: B, options: { archived: boolean; change: (words: string) => void; focusEnd: () => void }) {
  const live = useRef(options);
  live.current = options;
  const commands = useMemo<readonly ComposerCommand[] | undefined>(
    () => (options.archived ? others.commands : [shipCommandRow((words) => live.current.change(words), () => live.current.focusEnd()), ...compactCommandRows((words) => live.current.change(words), () => live.current.focusEnd()), ...(others.commands ?? [])]),
    [options.archived, others.commands],
  );
  const words = (reply: string) => (live.current.archived ? null : shipCommandWords(reply));
  return {
    ...others,
    commands,
    shipIdle: (reply: string, shipIt: InboxShipIt | null | undefined, more: boolean) => !more && words(reply) === '' && shipsNow(shipIt),
    shipDrawn: (reply: string, shipIt: InboxShipIt | null | undefined) => {
      const said = words(reply);
      return said === null || shipsNow(shipIt) ? (said ?? reply) : said ? `${said}\n\n${SHIP_IT_INSTRUCTION}` : SHIP_IT_INSTRUCTION;
    },
  };
}
