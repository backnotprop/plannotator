/**
 * The end of the thread's messages (components/Thread.tsx): what the person sent here that a linked machine has not
 * taken yet (HeldWrites.tsx), a Send on its way ("Sending…", parts/SendingReply.tsx), and the thread's live region.
 * While the questions view is on (thread/QuestionsOnly.tsx) the messages are hidden, so the strip is drawn at the end
 * of the view instead: a Send from the view's foot shows as it does in the thread, and what the thread says is heard.
 */
import { useSyncExternalStore } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { MachineView, OutboxView } from '../api';
import { HeldWrites, OutboxStateLine } from '../components/HeldWrites';
import type { SendDrawn } from '../data/actions/sendDraw';
import { outboxLine } from '../machines';
import { SendingReply } from '../parts/SendingReply';
import { LaterLines } from '../compose/LaterLines';

/** What the thread says to a screen reader, kept outside the pane: a new line draws only itself. */
export function createLiveLine() {
  let text = '';
  const listeners = new Set<() => void>();
  const set = (next: string) => {
    text = next;
    listeners.forEach((listener) => listener());
  };
  return {
    say(next: string) {
      set('');
      setTimeout(() => set(next), 30);
    },
    read: () => text,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
export type LiveLineSource = ReturnType<typeof createLiveLine>;

function LiveLine({ live }: { live: LiveLineSource }) {
  const text = useSyncExternalStore(live.subscribe, live.read, live.read);
  return <div className="ib-sr" aria-live="polite" data-fold-live="">{text}</div>;
}

export interface SendStripProps {
  outbox: readonly OutboxView[];
  machine: Pick<MachineView, 'name' | 'state'> | null;
  /** The thread's messages: a refused write names its question or action item with its own words. */
  messages?: readonly InboxMessageWire[];
  onDismiss?: (key: string) => void;
  sends: readonly SendDrawn[];
  live: LiveLineSource;
  /** The thread: its messages waiting to be sent later (compose/LaterLines.tsx) end it. */
  threadId?: string;
}

/**
 * The line under a reply drawn before the thread has it. One held for a computer that is away says so as every held
 * write does, with its clock, and stays whatever else the thread shows; the passing "Sending…" words give way to the
 * agent's own line (inbox.css `.ib-send-status`). `listed`: it has left the held writes, and its message is close behind.
 */
export function SendStatus({ held, machine, listed, earlier }: { earlier: boolean; held?: OutboxView; machine: Pick<MachineView, 'name' | 'state'> | null; listed: boolean }) {
  const line = held && outboxLine(held, machine);
  if (line && machine && machine.state !== 'online' && machine.state !== 'connecting') return <OutboxStateLine line={line} machine={machine} />;
  // One status under the batch. An offline computer still names every held write above.
  if (earlier) return null;
  return <span className="ib-send-status" data-outbox-line={line ? '' : undefined}>{held ? line?.text : listed ? null : 'Sending…'}</span>;
}

export function SendStrip({ outbox, machine, messages, onDismiss, sends, live, threadId }: SendStripProps) {
  return (
    <>
      <HeldWrites entries={outbox} machine={machine} messages={messages} onDismiss={onDismiss} />
      <SendingReply sends={sends} held={outbox} machine={machine} />
      {threadId && <LaterLines threadId={threadId} />}
      <LiveLine live={live} />
    </>
  );
}
