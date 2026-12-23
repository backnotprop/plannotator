/**
 * A coordinator whose Rex pane waits on the person (OSC 7501 `blocked`): its chat says so in words where the working
 * line goes (the person, 2026-12-16: "It says you're working, but I can't see anything. I have no feedback any
 * longer. Other than this empty bubble."). Read from the chat's agent's Rex mark, on whichever machine it runs.
 */
import type { InboxRexMark } from '@plannotator/core/inbox-types';
import { REX_WAITING_WORDS } from '../agents/model';
import { useRexMarkOf } from '../agents/rexMark';
import { useChatAgent } from './CoordinatorStillFace';

/** "Waiting in Rex", and on what when its pane says (": a permission prompt"); null when it does not wait. */
export function rexWaitWords(mark: InboxRexMark | null): string | null {
  return mark?.state === 'blocked' ? `Waiting in Rex${REX_WAITING_WORDS[mark.kind ?? 'other']}` : null;
}

/** The words for this chat's coordinator, while `on` (the thread is a coordinator chat). */
export function useCoordinatorRexWait(chat: string, on: boolean): string | null {
  const agent = useChatAgent(chat);
  return rexWaitWords(useRexMarkOf(on && agent ? agent.id : null));
}
