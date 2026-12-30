/**
 * The delivery glyph before a list row's time ("Ticks", approval
 * "inbox-row-delivery", 2026-10-20): a clock while queued, three dots while
 * sending (still under reduced motion), ✓ saved (an agent reads it later),
 * ✓✓ delivered, a warning triangle when it was not delivered. The shape
 * tells the state, never the colour alone; the state in words is in the
 * row's accessible name (the glyph's `aria-label`), and the thread's own
 * delivery line is the tooltip. Send now stays in the thread.
 */
import type { ReactNode } from 'react';
import type { InboxRowDelivery } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { rowDeliveryAt, rowDeliveryKnown, rowDeliveryLine, rowDeliverySpoken, rowWait } from '../rowDelivery';
import { RowTip } from './RowTip';
import { useMinuteClock } from './Undelivered';

/** Two offset checks: delivered (messaging apps' double tick). */
function DoubleCheck() {
  return (
    <svg className="ib-ic ib-dcheck" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="m1.5 12.75 5 5 8-12" />
      <path d="m9.25 16.5 1.25 1.25 8-12" />
    </svg>
  );
}

/** Three dots that brighten in turn: sending. */
function SendingDots() {
  return (
    <span className="ib-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

function Glyph({ state }: { state: InboxRowDelivery['state'] }) {
  if (state === 'delivered') return <DoubleCheck />;
  if (state === 'sending') return <SendingDots />;
  if (state === 'saved') return <Icon name="check" />;
  if (state === 'undelivered') return <Icon name="warn" />;
  return <Icon name="clock" />;
}

/** `words`: a reply to several agents says how many have it, in place of the first one's state. */
export function DeliveryTick({ delivery, words }: { delivery: InboxRowDelivery; words?: string | null }) {
  if (!rowDeliveryKnown(delivery)) return null;
  // Sending on a clock: the tick turns with the badge, by the same minute clock (only such rows keep one).
  return delivery.state === 'sending' && rowWait(delivery)?.sending ? <TimedTick delivery={delivery} words={words} /> : <DrawTick delivery={delivery} words={words} />;
}

function TimedTick({ delivery, words }: { delivery: InboxRowDelivery; words?: string | null }) {
  return <DrawTick delivery={rowDeliveryAt(delivery, useMinuteClock(true))} words={words} />;
}

function DrawTick({ delivery, words }: { delivery: InboxRowDelivery; words?: string | null }) {
  return (
    <RowTip content={words ?? rowDeliveryLine(delivery)}>
      <span className="ib-tick" data-tick={delivery.state} role="img" aria-label={`${words ?? rowDeliverySpoken(delivery)},`}>
        <Glyph state={delivery.state} />
      </span>
    </RowTip>
  );
}

/** The row's time cell: the glyph, then the time (the delivery time once delivered). */
export function TimeWithTick({ delivery, time, words }: { delivery: InboxRowDelivery | null | undefined; time: ReactNode; words?: string | null }) {
  // An older Inbox sends no delivery, so no glyph: its words are heard.
  if (!rowDeliveryKnown(delivery)) return words ? <><span className="ib-sr">{words} </span>{time}</> : <>{time}</>;
  return (
    <span className="ib-tickt">
      <DeliveryTick delivery={delivery} words={words} />
      <span>{time}</span>
    </span>
  );
}
