/**
 * `/side` and `/btw`, the reply box's built-ins for the thread's side chat (the owner, 2026-12-14: "we should have
 * `/side` and `/btw` built in and all it does is send the prompt to the threads ask-ai side chat vs send to the main
 * thread"). The two names do the same thing. A pick from the "/" list puts the name at the head of the reply; a Send
 * of a reply that starts with one asks its words in the side chat, and nothing goes to the thread.
 *
 * Whether the side chat can take it is Side's own rule (useInboxAsk): `ask` is defined exactly where Side asks, and
 * the dimmed Side's words and Debug (`useSideButton().off`) are what a Send shows where it can't. Side is the window's,
 * for the thread its chat follows (`useSideButton().thread`): a pane showing another thread has no side chat here.
 */
import { useMemo, useRef, type ReactNode } from 'react';
import { fetchSkillCatalog, getCachedSkillCatalog } from '@plannotator/ui/utils/skillCatalog';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import type { ComposerCommand } from '../components/ComposerFieldBase';
import { SIDE_COMMAND_DESCRIPTION, SIDE_COMMAND_NAME } from '../thread/replyBox';
import { useSideButton } from './sideButton';

export const SIDE_COMMANDS: readonly { name: string; description: string }[] = [
  { name: SIDE_COMMAND_NAME, description: SIDE_COMMAND_DESCRIPTION },
  { name: 'btw', description: 'Same as /side' },
];

/** A Send of `/side …` where this thread has no Side at all (the phone layout, an older linked computer's thread, Ask off). */
export const NO_SIDE_HERE = "The side chat isn't available here";
const SKILL_LIST_WAIT_MS = 3_000;

/** The command a reply starts with (`/side`, `/BTW`: any case), by its name; null for any other reply. */
function commandOf(reply: string): { name: string; words: string } | null {
  const text = reply.trim();
  const found = /^\/(\S+)(?=\s|$)/.exec(text);
  const name = found?.[1]!.toLowerCase();
  if (!found || !SIDE_COMMANDS.some((command) => command.name === name)) return null;
  return { name: name!, words: text.slice(found[0].length).trim() };
}

/**
 * The words a reply asks in the side chat: what follows a leading `/side` or `/btw` ('' for the name alone), or null
 * when the reply is not one of them. A skill of the person's own with that name wins (`own`), as it does in the list.
 */
export function sideCommandWords(reply: string, own: (name: string) => boolean): string | null {
  const command = commandOf(reply);
  return command && !own(command.name) ? command.words : null;
}

interface SideCommandOptions {
  /** The thread this reply box is in. */
  threadId: string;
  /** Ask these words in the side chat; `taken` once the chat has them safe. Undefined where Side can't ask (useInboxAsk `sideWords`). */
  ask: ((words: string, taken?: () => void) => void) | undefined;
  /** The skills this reply box offers: one of the person's own by a command's name wins. */
  filter: (entry: SkillCatalogEntry) => boolean;
  /** The reply's words now: the box's, or the kept draft's while the box is closed. */
  current: () => string;
  /** Write the reply's words. */
  change: (words: string) => void;
  /** Let go of the reply's words, open or closed; its files and picks stay. */
  clear: () => void;
  /** Focus the reply with the caret at the end of its words. */
  focusEnd: () => void;
  setError: (line: string | null) => void;
}

export function useSideCommand(options: SideCommandOptions) {
  const button = useSideButton();
  const live = useRef({ options, button });
  live.current = { options, button };
  /** A Send being decided (the skill list read): a second press waits for it. */
  const taking = useRef(false);
  const here = button?.thread === options.threadId;
  const listed = here && (options.ask !== undefined || button?.off !== undefined);
  const commands = useMemo<readonly ComposerCommand[] | undefined>(
    () => (listed ? SIDE_COMMANDS.map(({ name, description }) => ({ name, description, run: (left: string) => (live.current.options.change(`/${name} ${left.trim()}`), live.current.options.focusEnd()) })) : undefined),
    [listed],
  );

  /** At Send, before anything else: whether the reply starts with one of the commands (decided by `take`). */
  const wants = (reply: string) => commandOf(reply) !== null;

  /** At Send: true when the reply is one of the commands, and is taken here (asked, held, or left as typed). */
  const take = async (reply: string): Promise<boolean> => {
    if (taking.current) return true;
    taking.current = true;
    // The person's own skills, read if they were not yet: one of theirs by the name is a reply like any other.
    // A list that never answers must not hold Send: the cached one decides after a short wait.
    const skills = await Promise.race([
      fetchSkillCatalog().catch(() => getCachedSkillCatalog()),
      new Promise<ReturnType<typeof getCachedSkillCatalog>>((done) => setTimeout(() => done(getCachedSkillCatalog()), SKILL_LIST_WAIT_MS)),
    ]);
    taking.current = false;
    const { options: o, button: side } = live.current;
    const words = sideCommandWords(reply, (name) => skills.some((skill) => skill.name === name && o.filter(skill)));
    if (words === null) return false;
    if (!words) {
      o.focusEnd();
      return true;
    }
    const mine = side?.thread === o.threadId;
    if (mine && o.ask) {
      o.setError(null);
      // The reply lets go of its words once the chat has them safe, and only if they are still what it holds.
      o.ask(words, () => {
        if (live.current.options.current().trim() === reply.trim()) live.current.options.clear();
      });
      return true;
    }
    const off = mine ? side?.off : undefined;
    o.setError(off ?? NO_SIDE_HERE);
    if (off) side?.offShown?.();
    return true;
  };

  /** The dimmed Side's Debug, after its words in the line under the box. */
  const debug = (line: string | null): ReactNode => {
    const action = here && button?.off !== undefined && line === button.off ? button.offAction : undefined;
    if (!action) return null;
    return (
      <>
        {' · '}
        <button type="button" className="ib-errup" data-side-command-debug="" onClick={action.onPress}>
          {action.label}
        </button>
      </>
    );
  };

  return { commands, wants, take, debug };
}
