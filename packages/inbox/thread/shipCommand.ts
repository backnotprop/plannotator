/**
 * `/ship`, the reply box's Ship it (the owner, 2026-12-16: "Ship it should just be '/ship' command and not a button").
 * A Send of a reply that starts with `/ship` ships the thread through `POST threads/:id/ship-it`, on the thread's own
 * computer (`threadUrl`, a linked one's through the forward): the agent gets `SHIP_IT_INSTRUCTION`, after the words
 * that followed `/ship` when there are any, and the Inbox reminds it until it ships. Nothing else starts it: a reaction
 * or a reply saying "ship it" is a reply like any other. A skill of the person's own named `ship` wins, as `/side`'s
 * rule is. New message reads the same command (`shipCommandWords`, compose/ComposeDialog.tsx).
 */
import { useMemo, useRef } from 'react';
import { getCachedSkillCatalog } from '@plannotator/ui/utils/skillCatalog';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import type { ComposerCommand } from '../components/ComposerFieldBase';
import { apiPost } from '../api';
import { threadUrl } from '../inboxUrl';

export const SHIP_COMMAND = { name: 'ship', description: 'Approve: the agent ships it without you' } as const;

/** The words after a leading `/ship` (any case; '' for the name alone), or null when the text does not start with it. */
export function shipCommandWords(text: string, filter: (entry: SkillCatalogEntry) => boolean): string | null {
  const found = /^\/ship(?=\s|$)/i.exec(text.trim());
  if (!found || getCachedSkillCatalog().some((skill) => skill.name === SHIP_COMMAND.name && filter(skill))) return null;
  return text.trim().slice(found[0].length).trim();
}

/** The `/` list's row: a pick puts `/ship` at the head of the words. */
export const shipCommandRow = (change: (words: string) => void, focusEnd?: () => void): ComposerCommand => ({
  ...SHIP_COMMAND,
  run: (left: string) => (change(`/${SHIP_COMMAND.name} ${left.trim()}`), focusEnd?.()),
});

interface Box {
  wants: (reply: string) => boolean;
  take: (reply: string) => Promise<boolean>;
  commands: readonly ComposerCommand[] | undefined;
}

interface ShipCommandOptions {
  threadId: string;
  /** Archived: nothing to ship, so `/ship` is not listed and a reply saying it is a reply. */
  archived: boolean;
  filter: (entry: SkillCatalogEntry) => boolean;
  change: (words: string) => void;
  /** Let go of the words once it ships: the box closes, so the foot shows the thread shipping. */
  clear: () => void;
  focusEnd: () => void;
  setError: (line: string | null) => void;
  onChanged: () => unknown;
}

/** The reply box's commands: `/ship`, then the box's others (`/side`, `/btw`), each taking its own Send. */
export function useShipCommand<B extends Box>(others: B, options: ShipCommandOptions): B {
  const live = useRef(options);
  live.current = options;
  const taking = useRef(false);
  const commands = useMemo<readonly ComposerCommand[] | undefined>(
    () => (options.archived ? others.commands : [shipCommandRow((words) => live.current.change(words), () => live.current.focusEnd()), ...(others.commands ?? [])]),
    [options.archived, others.commands],
  );
  const words = (reply: string) => (live.current.archived ? null : shipCommandWords(reply, live.current.filter));
  const take = async (reply: string): Promise<boolean> => {
    const said = words(reply);
    if (said === null) return others.take(reply);
    if (taking.current) return true;
    taking.current = true;
    const o = live.current;
    o.setError(null);
    try {
      const answer = await apiPost<{ words?: boolean }>(threadUrl(o.threadId, '/ship-it'), { on: true, idempotency_key: crypto.randomUUID(), ...(said ? { words: said } : {}) });
      // An Inbox from before `/ship` took words ships with the instruction alone: the words stay in the box to send.
      if (said && answer?.words !== true) o.change(said);
      else o.clear();
      void o.onChanged();
    } catch (error) {
      o.setError(`Didn't go through: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      taking.current = false;
    }
    return true;
  };
  return { ...others, commands, wants: (reply: string) => words(reply) !== null || others.wants(reply), take };
}
