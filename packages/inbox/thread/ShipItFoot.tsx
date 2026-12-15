/**
 * Ship it, at the right of the thread's Reply row (core inbox-ship-it.ts; server inbox-ship-it.ts). One press sends the
 * agent the instruction as the person's reply and sets the thread shipping; the Inbox reminds the agent until it says
 * it shipped, then archives the thread. While it ships the mark reads "Shipping · Stop" ("Stuck: …" when the agent
 * needs the person); once shipped, "Shipped" stays as the thread's trace. On the thread's own computer (`threadUrl`).
 * `offer`: the press is offered only while the foot holds nothing else for the person (no draft, no open question, a
 * live session), as 👍 Looks good is; once pressed, the state always shows.
 */
import { clockTime } from '@plannotator/core/inbox-format';
import { SHIP_IT_REMIND_MS, shipItOn, shipItWaiting } from '@plannotator/core/inbox-ship-it';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { useEffect, useState } from 'react';
import { apiPost } from '../api';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';
import { threadUrl } from '../inboxUrl';
import { SailGlyph } from '../pulls/ShipRow';
import './shipIt.css';

const post = (threadId: string, on: boolean) => apiPost(threadUrl(threadId, '/ship-it'), { on, ...(on ? { idempotency_key: crypto.randomUUID() } : {}) });

export type ShipItThread = Pick<InboxThread, 'thread_id' | 'resolved_at' | 'messages'>;

export const SHIP_IT_REMIND = `The agent is reminded every ${SHIP_IT_REMIND_MS / 60_000} minutes`;

/** The thread's Ship it state, with the press shown at once until the thread's next read (its record) takes over. */
export function useShipIt(thread: ShipItThread) {
  const record = thread.messages.find((m) => m.id === thread.thread_id)?.ship_it ?? null;
  const [pressed, setPressed] = useState<boolean | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => setPressed(null), [record?.at, record?.stuck?.at, record?.shipped?.at, record === null]);
  const press = (on: boolean) => {
    setPressed(on);
    setFailed(null);
    post(thread.thread_id, on).catch((error: unknown) => {
      setPressed(null);
      setFailed(error instanceof Error ? error.message : String(error));
    });
  };
  const on = pressed ?? shipItOn(record);
  // Stuck only while it waits on the person: once they wrote in the thread, it ships again.
  const stuck = on && pressed === null && shipItWaiting(record, thread.messages) ? record!.stuck! : null;
  const shipped = record?.shipped && pressed === null ? record.shipped : null;
  return { on, stuck, shipped, failed, press };
}

export function ShipItFoot({ thread, offer = true }: { thread: ShipItThread; offer?: boolean }) {
  const { on, stuck, shipped, failed, press } = useShipIt(thread);
  const failure = failed && (
    <Tip content={failed}>
      <span className="ib-shipit-failed" role="status" tabIndex={0}>
        <Icon name="warn" size={14} />
        <span className="ib-shipit-words">{`Didn't go through: ${failed}`}</span>
      </span>
    </Tip>
  );
  if (shipped) {
    return (
      <Tip content={shipped.text || 'Shipped'}>
        <span className="ib-shipit" data-ship-it="shipped" tabIndex={0}>
          <SailGlyph size={14} />
          <span>Shipped · {clockTime(shipped.at)}</span>
        </span>
      </Tip>
    );
  }
  if (!on) {
    if (thread.resolved_at !== null || !offer) return failure || null;
    return (
      <>
        {failure}
        <button type="button" className="ib-shipit" data-ship-it="off" data-failed={failed ? '' : undefined} onClick={() => press(true)}>
          <SailGlyph size={14} />
          <span>Ship it</span>
        </button>
      </>
    );
  }
  return (
    <span className="ib-shipit" data-ship-it={stuck ? 'stuck' : 'on'}>
      <Tip content={stuck ? stuck.text : `${SHIP_IT_REMIND} until it ships; then the thread is archived.`}>
        <span className="ib-shipit-state" tabIndex={0}>
          {stuck ? <Icon name="warn" size={14} /> : <SailGlyph size={14} />}
          <span className="ib-shipit-words">{stuck ? `Stuck: ${stuck.text}` : 'Shipping'}</span>
        </span>
      </Tip>
      <span aria-hidden="true">·</span>
      <button type="button" className="ib-shipit-stop" onClick={() => press(false)} aria-label="Stop shipping">
        Stop
      </button>
      {failure}
    </span>
  );
}
