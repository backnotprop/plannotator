import { useEffect } from 'react';
import type { InboxListRow, InboxMessageWire } from '@plannotator/core/inbox-types';
import { deliveryLine } from '../deliveryLine';
import { useSendNow } from '../useSendNow';
import { ReplyDelivery } from './ReplyDelivery';

/**
 * A reply becomes, or stops being, one that never ran with no record written. The list row hears it (`lost`); the
 * thread, whose messages carry the mark (`no_turn`), is read again when the two differ. One marked while the thread is
 * open unfolds.
 */
export function useLostReplies(messages: readonly InboxMessageWire[], row: InboxListRow | null | undefined, reread: () => Promise<void>, unfold: (id: string) => boolean) {
  const lost = messages.filter((m) => m.no_turn);
  const marked = lost.flatMap((m) => m.no_turn!.map((session) => `${m.id} ${session}`)).join('\n');
  const said = row?.delivery?.lost?.join('\n') ?? '';
  const ids = lost.map((m) => m.id).join(' ');
  useEffect(() => {
    if (row && said !== marked) void reread().catch(() => undefined);
  }, [row?.thread_id, said, marked]);
  useEffect(() => {
    if (ids) ids.split(' ').forEach(unfold);
  }, [ids]);
}

/** Its line, with later messages under it, for one session that never ran it. `session`: a tagged agent's, null for the owner. */
export function LostReply({ id, session, name, time, changed }: { id: string; session: string | null; name: string; time: (iso: string) => string; changed: () => Promise<void> }) {
  const { sendNow, sendNowState, sendNowError, tagSendNow, sendTagNow, held } = useSendNow(id, changed, () => undefined, () => undefined);
  const { busy, error, wait } = session ? { busy: tagSendNow?.busy, error: tagSendNow?.error ?? null, wait: held.tag } : { busy: sendNowState?.busy, error: sendNowError, wait: held.now };
  const line = deliveryLine({ name, time, deliveredAt: null, wakes: true, sendingNow: false, connection: undefined, noTurn: true });
  return (
    <>
      <ReplyDelivery name={name} delivered={line} takingBack={false} sendingNow={busy === true || wait.waiting} sendNow={() => void (session ? sendTagNow(session) : sendNow())} restart={null} restartName={name} messageId={id} />
      {wait.view(error, (text) => <p className="ib-error" role="alert" data-send-now-error="">{text}</p>)}
    </>
  );
}
