/**
 * The end of the thread's messages (components/Thread.tsx): what the person sent here that a linked machine has not
 * taken yet (HeldWrites.tsx), a Send on its way ("Sending…", parts/SendingReply.tsx), and the thread's live region.
 * While the questions view is on (thread/QuestionsOnly.tsx) the messages are hidden, so the strip is drawn at the end
 * of the view instead: a Send from the view's foot shows as it does in the thread, and what the thread says is heard.
 */
import type { MachineView, OutboxView } from '../api';
import { HeldWrites, OutboxStateLine } from '../components/HeldWrites';
import type { SendDrawn } from '../data/actions/sendDraw';
import { outboxLine } from '../machines';
import { SendingReply } from '../parts/SendingReply';

export interface SendStripProps {
  outbox: readonly OutboxView[];
  machine: Pick<MachineView, 'name' | 'state'> | null;
  onDismiss?: (key: string) => void;
  sends: readonly SendDrawn[];
  /** What the thread says to a screen reader (its fold, its keys). */
  announced: string;
}

/**
 * The line under a reply drawn before the thread has it. One held for a computer that is away says so as every held
 * write does, with its clock, and stays whatever else the thread shows; the passing "Sending…" words give way to the
 * agent's own line (inbox.css `.ib-send-status`). `listed`: it has left the held writes, and its message is close behind.
 */
export function SendStatus({ held, machine, listed }: { held?: OutboxView; machine: Pick<MachineView, 'name' | 'state'> | null; listed: boolean }) {
  const line = held && outboxLine(held, machine);
  if (line && machine && machine.state !== 'online' && machine.state !== 'connecting') return <OutboxStateLine line={line} machine={machine} />;
  return <span className="ib-send-status" data-outbox-line={line ? '' : undefined}>{held ? line?.text : listed ? null : 'Sending…'}</span>;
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

export function FailedReply({ failure }: { failure: NonNullable<SendDrawn['failed']> }) {
  return (
    <div className="ib-delivered" data-send-failed="" role="alert">
      <span>{failure.line}</span>
      <button type="button" className="ib-sendnow" onClick={failure.retry}>Retry</button>
      <button type="button" className="ib-mut" onClick={failure.dismiss}>Dismiss</button>
    </div>
  );
}
