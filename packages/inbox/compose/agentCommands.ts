import type { ComposerCommand } from '@plannotator/ui/components/inbox-thread/reply';
import type { SkillCatalogEntry } from '@plannotator/core/skill-references-render';
import { inboxMarksHave } from '@plannotator/core/inbox-types';
import type { LiveSession } from '../api';
import { hostLabel } from './model';

/** Why a command row cannot be picked while files are attached. */
export const COMMAND_SENDS_ONLY_WORDS = 'A command sends only its words.';

interface CommandSession {
  host: string;
  runtime?: unknown;
  commands?: LiveSession['commands'];
}

export interface AgentCommandRows {
  /** The session's skills, as catalog entries the Send's reference block names. */
  skills: SkillCatalogEntry[];
  /** Its `run` commands: rows that mark the reply, offered as the box's first word. */
  commands: ComposerCommand[];
  /** The names the session lists as `run`. */
  runNames: ReadonlySet<string>;
}

const NONE: AgentCommandRows = { skills: [], commands: [], runNames: new Set() };

const rootOf = (host: string): SkillCatalogEntry['root'] => (host === 'claude-code' ? 'claude' : host === 'opencode' ? 'opencode' : 'universal');

/** Whether a thread's owning machine takes a command reply (this computer always does). */
export function machineTakesCommands(machine: { marks?: readonly string[] | null } | null | undefined): boolean {
  return !machine || inboxMarksHave(machine.marks, 'agent-commands');
}

/**
 * The `/` rows a reply to this session gets from the commands its connection listed. None for a target that is not a
 * live session (a new one), or a machine without the mark. A session that listed nothing has none.
 */
export function agentCommandRows(input: {
  session: CommandSession | null | undefined;
  capable: boolean;
  hasFiles: boolean;
  onPick: (name: string) => void;
}): AgentCommandRows {
  const { session } = input;
  if (!session || !input.capable || !session.commands?.length) return NONE;
  const source = hostLabel(session.host, session.runtime);
  const skills: SkillCatalogEntry[] = [];
  const commands: ComposerCommand[] = [];
  for (const command of session.commands) {
    if (command.kind === 'skill') {
      skills.push({ name: command.name, root: rootOf(session.host), description: command.description, humanOnly: false, source });
    } else {
      commands.push({
        name: command.name,
        description: command.description,
        kind: 'send',
        source,
        firstWordOnly: true,
        ...(input.hasFiles ? { disabled: COMMAND_SENDS_ONLY_WORDS } : {}),
        run: () => input.onPick(command.name),
      });
    }
  }
  return { skills, commands, runNames: new Set(commands.map((command) => command.name)) };
}

/** The command a reply is marked to run, with the session whose list offered it. */
export interface CommandMark {
  name: string;
  session: string;
}

const marks = new Map<string, CommandMark>();
const restoredThreads = new Set<string>();

/** The mark each thread's reply holds, kept for as long as the page is open. */
export const commandMarks = {
  get: (thread: string): CommandMark | null => marks.get(thread) ?? null,
  set(thread: string, mark: CommandMark | null) {
    restoredThreads.delete(thread);
    if (mark) marks.set(thread, mark);
    else marks.delete(thread);
  },
  /** A saved draft came back into the box: `restoredCommand` reads its mark from its words at Send. */
  restored(thread: string, on: boolean) {
    marks.delete(thread);
    if (on) restoredThreads.add(thread);
    else restoredThreads.delete(thread);
  },
  wasRestored: (thread: string): boolean => restoredThreads.has(thread),
};

/** The mark a restored draft gets back: the `run` command its words open with, for the session they go to. */
export function restoredCommand(words: string, recipient: string | null, runNames: ReadonlySet<string>): CommandMark | null {
  if (!recipient) return null;
  const name = [...runNames].find((candidate) => startsWithCommand(words, candidate));
  return name ? { name, session: recipient } : null;
}


/** Whether the words open with `/name` as a whole first word. */
export function startsWithCommand(words: string, name: string): boolean {
  const text = words.trimStart();
  const lead = '/' + name;
  return text.startsWith(lead) && (text.length === lead.length || /\s/.test(text[lead.length]!));
}

/**
 * The command a Send posts: the mark, while the words still start with `/name`, the session still lists it as `run`, and
 * the reply goes to that session with only its words. Else null, and the words go as they are.
 */
export function commandToSend(input: {
  mark: CommandMark | null;
  words: string;
  recipient: string | null;
  runNames: ReadonlySet<string>;
  onlyWords: boolean;
}): { name: string; args: string } | null {
  const { mark, words } = input;
  if (!mark || !input.onlyWords || mark.session !== input.recipient || !input.runNames.has(mark.name)) return null;
  if (!startsWithCommand(words, mark.name)) return null;
  return { name: mark.name, args: words.trimStart().slice(mark.name.length + 1).trim() };
}

