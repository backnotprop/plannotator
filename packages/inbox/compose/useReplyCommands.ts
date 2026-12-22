import { useEffect, useMemo, useRef } from 'react';
import type { ComposerCommand } from '@plannotator/ui/components/inbox-thread/reply';
import { SIDE_COMMANDS } from '../ask/sideCommand';
import { SHIP_COMMAND } from '../thread/shipCommand';
import { agentCommandRows, commandMarks, machineTakesCommands, startsWithCommand, type AgentCommandRows, type CommandSession } from './agentCommands';

interface ReplyWords {
  get(): string;
  subscribe(listener: () => void): () => void;
}

/** The reply box's `/` commands: the box's own (`own`), and the commands the target session's connection listed. */
export function useReplyCommands(input: {
  threadId: string;
  /** The session the reply goes to first, among `agents` (a row that starts a new one has no commands) and `live`. */
  first: string | null | undefined;
  agents: readonly { session: string; start?: unknown }[];
  live: readonly (CommandSession & { session: string })[] | undefined;
  machine: { marks?: readonly string[] | null } | null | undefined;
  hasFiles: boolean;
  replyText: ReplyWords;
  boxOpen: () => boolean;
  /** The box's own commands (`/ship`, `/side`, `/btw`). */
  own: readonly ComposerCommand[] | undefined;
}): { rows: AgentCommandRows; commands: readonly ComposerCommand[] | undefined } {
  const { threadId, first, hasFiles, replyText, own } = input;
  const session = first && !input.agents.find((agent) => agent.session === first)?.start ? (input.live?.find((one) => one.session === first) ?? null) : null;
  const capable = machineTakesCommands(input.machine);
  const latest = useRef(input);
  latest.current = input;
  const rows = useMemo(
    () => agentCommandRows({ session, capable, hasFiles, onPick: (name) => session && commandMarks.set(threadId, { name, session: session.session }) }),
    [session, capable, hasFiles, threadId],
  );
  // A `/name` typed again after the mark went is plain words.
  useEffect(() => {
    let before = replyText.get();
    return replyText.subscribe(() => {
      const words = replyText.get();
      const mark = commandMarks.get(threadId);
      // Words arriving from a restored draft are no edit: only an edit that breaks the first word, or empties the words, ends the mark.
      if (mark && latest.current.boxOpen() && before !== '' && !startsWithCommand(words, mark.name)) commandMarks.set(threadId, null);
      before = words;
    });
  }, [replyText, threadId]);
  // The Inbox's own commands first. One of the agent's by the same name is not listed: Send reads that name as the Inbox's.
  const commands = useMemo<readonly ComposerCommand[] | undefined>(() => {
    const taken = new Set([SHIP_COMMAND, ...SIDE_COMMANDS].map((command) => command.name));
    const all = [...(own ?? []), ...rows.commands.filter((command) => !taken.has(command.name))];
    return all.length > 0 ? all : undefined;
  }, [own, rows]);
  return { rows, commands };
}
