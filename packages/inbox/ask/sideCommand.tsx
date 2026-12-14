/**
 * `/side` and `/btw`, the reply box's built-ins for the thread's side chat (the owner, 2026-12-14: "we should have
 * `/side` and `/btw` built in and all it does is send the prompt to the threads ask-ai side chat vs send to the main
 * thread"). The two names do the same thing. A pick from the "/" list puts the name at the head of the reply; a Send
 * of a reply that starts with one asks its words in the side chat, and nothing goes to the thread.
 *
 * Whether the side chat can take it is Side's own rule (useInboxAsk): `ask` is defined exactly where Side asks, and
 * the dimmed Side's words and Debug (`useSideButton().off`) are what a Send shows where it can't.
 */
import { useMemo, useRef, type ReactNode } from 'react';
import { getCachedSkillCatalog } from '@plannotator/ui/utils/skillCatalog';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import type { ComposerCommand } from '../components/ComposerFieldBase';
import { SIDE_COMMAND_DESCRIPTION, SIDE_COMMAND_NAME } from '../thread/replyBox';
import { useSideButton } from './sideButton';

export const SIDE_COMMANDS: readonly { name: string; description: string }[] = [
  { name: SIDE_COMMAND_NAME, description: SIDE_COMMAND_DESCRIPTION },
  { name: 'btw', description: 'Same as /side' },
];

/** A Send of `/side …` where this thread has no Side at all (the phone layout, a linked computer's thread, Ask off). */
export const NO_SIDE_HERE = "The side chat isn't available here";

/**
 * The words a reply asks in the side chat: what follows a leading `/side` or `/btw` ('' for the name alone), or null
 * when the reply is not one of them. A skill of the person's own with that name wins (`own`), as it does in the list.
 */
export function sideCommandWords(reply: string, own: (name: string) => boolean): string | null {
  const text = reply.trim();
  const found = /^\/(\S+)(?=\s|$)/.exec(text);
  if (!found || !SIDE_COMMANDS.some((command) => command.name === found[1]) || own(found[1]!)) return null;
  return text.slice(found[0].length).trim();
}

interface SideCommandOptions {
  /** Ask these words in the side chat; `taken` once its box has them. Undefined where Side can't ask (useInboxAsk `sideWords`). */
  ask: ((words: string, taken?: () => void) => void) | undefined;
  /** The skills this reply box offers: one of the person's own by a command's name wins. */
  filter: (entry: SkillCatalogEntry) => boolean;
  text: { get: () => string };
  /** Write the reply's words. */
  change: (words: string) => void;
  /** Focus the reply with the caret at the end of its words. */
  focusEnd: () => void;
  setError: (line: string | null) => void;
}

export function useSideCommand(options: SideCommandOptions) {
  const button = useSideButton();
  const live = useRef(options);
  live.current = options;
  const listed = options.ask !== undefined || button?.off !== undefined;
  const commands = useMemo<readonly ComposerCommand[] | undefined>(
    () => (listed ? SIDE_COMMANDS.map(({ name, description }) => ({ name, description, run: (left: string) => (live.current.change(`/${name} ${left.trim()}`), live.current.focusEnd()) })) : undefined),
    [listed],
  );

  /** At Send: true when the reply was one of the commands, and is taken here (asked, held, or left as typed). */
  const take = (reply: string): boolean => {
    const { ask, filter, text, change, focusEnd, setError } = live.current;
    const words = sideCommandWords(reply, (name) => getCachedSkillCatalog().some((skill) => skill.name === name && filter(skill)));
    if (words === null) return false;
    if (!words) {
      focusEnd();
      return true;
    }
    if (ask) {
      setError(null);
      // The reply lets go of its words once the chat has them, and only if they are still what it holds; its files stay.
      ask(words, () => {
        if (text.get().trim() === reply.trim()) change('');
      });
      return true;
    }
    setError(button?.off ?? NO_SIDE_HERE);
    button?.offShown?.();
    return true;
  };

  /** The dimmed Side's Debug, after its words in the line under the box. */
  const debug = (line: string | null): ReactNode => {
    const action = button?.off !== undefined && line === button.off ? button.offAction : undefined;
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

  return { commands, take, debug };
}
