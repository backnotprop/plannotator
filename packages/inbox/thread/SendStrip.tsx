/**
 * The end of the thread's messages (components/Thread.tsx): what the person sent here that a linked machine has not
 * taken yet (HeldWrites.tsx), a Send on its way ("Sending…", parts/SendingReply.tsx), and the thread's live region.
 * While the questions view is on (thread/QuestionsOnly.tsx) the messages are hidden, so the strip is drawn at the end
 * of the view instead: a Send from the view's foot shows as it does in the thread, and what the thread says is heard.
 */
import type { MachineView, OutboxView } from '../api';
import { HeldWrites } from '../components/HeldWrites';
import type { SendDrawn } from '../data/actions/sendDraw';
import { SendingReply } from '../parts/SendingReply';

export interface SendStripProps {
  outbox: readonly OutboxView[];
  machine: Pick<MachineView, 'name' | 'state'> | null;
  onDismiss?: (key: string) => void;
  sends: readonly SendDrawn[];
  /** What the thread says to a screen reader (its fold, its keys). */
  announced: string;
}

export function SendStrip({ outbox, machine, onDismiss, sends, announced }: SendStripProps) {
  return (
    <>
      <HeldWrites entries={outbox} machine={machine} onDismiss={onDismiss} />
      <SendingReply sends={sends} held={outbox} machine={machine} />
      <div className="ib-sr" aria-live="polite" data-fold-live="">
        {announced}
      </div>
    </>
  );
}
