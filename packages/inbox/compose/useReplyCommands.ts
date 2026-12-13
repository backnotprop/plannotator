import { useEffect, useMemo, useRef } from 'react';
import type { ComposerCommand } from '@plannotator/ui/components/inbox-thread/reply';
import { SIDE_COMMAND_DESCRIPTION, SIDE_COMMAND_NAME } from '../thread/replyBox';
import { agentCommandRows, commandMarks, machineTakesCommands, startsWithCommand, type AgentCommandRows, type CommandSession } from './agentCommands';

interface ReplyWords {
  get(): string;
  subscribe(listener: () => void): () => void;
}

/** The reply box's `/` commands: `/side` where the thread can ask, and the commands the target session's connection listed. */
export function useReplyCommands(input: {
  threadId: string;
  session: CommandSession & { session: string } | null;
  machine: { marks?: readonly string[] | null } | null | undefined;
  hasFiles: boolean;
  replyText: ReplyWords;
  boxOpen: () => boolean;
  onSideWords?: (words: string, taken: () => void) => void;
  changeReply: (text: string) => void;
}): { rows: AgentCommandRows; commands: readonly ComposerCommand[] | undefined } {
  const { threadId, session, hasFiles, replyText, onSideWords } = input;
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
  // `/side` hands the words to the side chat, and the reply lets go of them only once the chat's box has them (and only
  // if they are still what the reply holds). The files beside the words stay in the reply: Ask takes none.
  const commands = useMemo<readonly ComposerCommand[] | undefined>(() => {
    const side: ComposerCommand[] = onSideWords
      ? [
          {
            name: SIDE_COMMAND_NAME,
            description: SIDE_COMMAND_DESCRIPTION,
            run: (left) => {
              const words = left.trim();
              onSideWords(words, () => {
                if (words && replyText.get().trim() === words) latest.current.changeReply('');
              });
            },
          },
        ]
      : [];
    const all = [...side, ...rows.commands];
    return all.length > 0 ? all : undefined;
  }, [onSideWords, replyText, rows]);
  return { rows, commands };
}
