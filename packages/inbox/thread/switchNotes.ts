/**
 * The Inbox's note that gives a coordinator's chat to another agent (`coordinator_note` `switch`, server
 * inbox-coordinator-switch.ts), as the thread shows it: one quiet line once the chat moved (parts/SwitchLine.tsx),
 * nothing while the new agent starts or once it was cancelled (the line above the chat says how the start goes). An
 * agent the chat was taken from is not one of the thread's agents any more. Pure.
 */
import { inboxPermissionSession } from '@plannotator/core/inbox-permission';
import { inboxActiveHandoff, inboxHandoffOwner, inboxSavedResume, isInboxUnsettledSwitch, type InboxMessageWire } from '@plannotator/core/inbox-types';

type NoteMessage = Pick<InboxMessageWire, 'coordinator_note' | 'handoff'>;

export const isSwitchNote = (message: NoteMessage): boolean => message.coordinator_note?.kind === 'switch';

/** A switch that moved nothing (yet): its agent still starting, or cancelled. */
export const isUnsettledSwitch = (message: NoteMessage): boolean => isInboxUnsettledSwitch(message);

const none: ReadonlySet<string> = new Set();

/** The sessions a coordinator's chat was taken from, less the one that has it now. */
export function formerAgents(messages: readonly InboxMessageWire[]): ReadonlySet<string> {
  const switched = messages.filter((m) => isSwitchNote(m) && !isUnsettledSwitch(m));
  if (switched.length === 0) return none;
  const held = inboxActiveHandoff(messages);
  const now = held ? inboxHandoffOwner(held)?.session : undefined;
  return new Set(switched.flatMap((m) => (m.handoff?.from && m.handoff.from.session !== now ? [m.handoff.from.session] : [])));
}

/** A permission prompt of an agent this chat had before (`launchedAtOf`'s `otherPrompts`). */
export const isOthersPrompt = (message: Pick<InboxMessageWire, 'author'>, others: ReadonlySet<string>): boolean => message.author.kind === 'agent' && others.has(message.author.session ?? '');

/**
 * The message whose launch the thread's agent is (its run line, Stop, Delete, Open in Terminal): the newest launch, else
 * the root. In a coordinator's chat given to another agent only from that switch on (the server's `threadLaunch`): its
 * note itself when nothing launched the agent that has it; given back to an agent it launched before, that launch again.
 * `switched`: the chat was given to another agent. `otherPrompts`: the permission prompts' sessions of the agents it
 * launched that are not this one (their cards stay, without this agent's run line or Open in Terminal).
 */
export function launchedAtOf(messages: readonly InboxMessageWire[]): { launchedAt: InboxMessageWire; switched: boolean; otherPrompts: ReadonlySet<string> } {
  const reversed = [...messages].reverse();
  const at = reversed.findIndex((m) => isSwitchNote(m) && !isUnsettledSwitch(m));
  const since = at < 0 ? reversed : reversed.slice(0, at + 1);
  const started = (m: InboxMessageWire) => !!m.launch && !inboxSavedResume(m.launch);
  const own = since.find((m) => started(m) && !m.launch!.joins); // a reply's "Start a new one": its reply's own line (JoinedRunLine)
  if (at < 0) return { launchedAt: own ?? since.at(-1)!, switched: false, otherPrompts: none };
  const sessionOf = (m: InboxMessageWire) => m.launch?.session ?? m.to?.session;
  const now = new Set([reversed[at]!.to?.session, inboxHandoffOwner(reversed[at]!)?.session]);
  const launchedAt = own ?? reversed.find((m) => started(m) && !isUnsettledSwitch(m) && !m.launch!.deleted_at && now.has(sessionOf(m))) ?? reversed[at]!;
  const others = messages.filter((m) => started(m) && (!launchedAt.launch || sessionOf(m) !== sessionOf(launchedAt)));
  return { launchedAt, switched: true, otherPrompts: new Set(others.flatMap((m) => sessionOf(m) ? [inboxPermissionSession(sessionOf(m)!)] : [])) };
}
