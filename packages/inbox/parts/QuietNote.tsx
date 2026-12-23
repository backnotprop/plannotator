/**
 * A note the Inbox wrote that the thread draws as one quiet line in place of the message, never "You": a Tidy's, Ship's
 * to the shipping agent, or a coordinator's chat given to another agent (`children`: the thread's run line, under the
 * last one while that agent works on it).
 */
import type { ReactNode } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { TidyNote } from '../components/Tidy';
import { fullTime, whenTime } from '../format';
import { ShipNote } from '../pulls/ShipNote';
import { isSwitchNote } from '../thread/switchNotes';
import { SwitchLine } from './SwitchLine';

export const isQuietNote = (message: InboxMessageWire): boolean => !!message.tidy || !!message.ship_note || isSwitchNote(message);

/** `agent`: the agent a Tidy's or Ship's note went to, as the thread names it. */
export function QuietNote({ message, agent, children }: { message: InboxMessageWire; agent: string; children?: ReactNode }) {
  // A switch is told by when the chat moved: a new agent takes it after the note was written.
  const at = (isSwitchNote(message) && message.handoff?.at) || message.created_at;
  const when = { time: whenTime(at), fullWhen: fullTime(at) };
  if (message.ship_note) return <ShipNote kind={message.ship_note.kind} agent={agent} {...when} />;
  if (message.tidy) return <TidyNote run={message.tidy.id} agent={agent} {...when} />;
  return (
    <>
      <SwitchLine message={message} {...when} />
      {children}
    </>
  );
}
