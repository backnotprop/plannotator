/**
 * The Inbox's note that gives a coordinator's chat to another agent (`coordinator_note` `switch`, server
 * inbox-coordinator-switch.ts), as the thread shows it: one quiet line once the chat moved (parts/SwitchLine.tsx),
 * nothing while the new agent starts or once it was cancelled (the line above the chat says how the start goes). An
 * agent the chat was taken from is not one of the thread's agents any more. Pure.
 */
import { inboxActiveHandoff, inboxSavedResume, type InboxMessageWire } from '@plannotator/core/inbox-types';

type NoteMessage = Pick<InboxMessageWire, 'coordinator_note' | 'handoff'>;

export const isSwitchNote = (message: NoteMessage): boolean => message.coordinator_note?.kind === 'switch';

/** A switch that moved nothing (yet): its agent still starting, or cancelled. */
export const isUnsettledSwitch = (message: NoteMessage): boolean => isSwitchNote(message) && (!message.handoff || !!message.handoff.undone_at);

const none: ReadonlySet<string> = new Set();

/** The sessions a coordinator's chat was taken from, less the one that has it now. */
export function formerAgents(messages: readonly InboxMessageWire[]): ReadonlySet<string> {
  const switched = messages.filter((m) => isSwitchNote(m) && !isUnsettledSwitch(m));
  if (switched.length === 0) return none;
  const now = inboxActiveHandoff(messages)?.to?.session;
  return new Set(switched.flatMap((m) => (m.handoff?.from && m.handoff.from.session !== now ? [m.handoff.from.session] : [])));
}

/**
 * The message whose launch the thread's agent is (its run line, Stop, Delete, Open in Terminal): the newest launch, else
 * the root. In a coordinator's chat given to another agent only from that switch on (the server's `threadLaunch`): its
 * note itself when nothing launched the agent that has it. `switched`: the chat was given to another agent.
 */
export function launchedAtOf(messages: readonly InboxMessageWire[]): { launchedAt: InboxMessageWire; switched: boolean } {
  const reversed = [...messages].reverse();
  const at = reversed.findIndex((m) => isSwitchNote(m) && !isUnsettledSwitch(m));
  const since = at < 0 ? reversed : reversed.slice(0, at + 1);
  return { launchedAt: since.find((m) => !!m.launch && !inboxSavedResume(m.launch)) ?? since.at(-1)!, switched: at >= 0 };
}
