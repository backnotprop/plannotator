import { type InboxMessageWire, isPersonAuthor } from '@plannotator/core/inbox-types';
import { isDelivered } from '@plannotator/core/inbox-folding';
import { useLiveSessions } from '../components/NewMessage';
import { deliveryLine } from '../deliveryLine';
import { useSendNow } from '../useSendNow';
import { ReplyDelivery } from './ReplyDelivery';

/**
 * A reply Claude Code took and never ran, with later messages past it: the last message's line says nothing of it.
 * `waiting`: the last message waits too, so the ones before it go in with it.
 */
export function useLostReplies(threadId: string, messages: readonly InboxMessageWire[], last: InboxMessageWire, waiting: boolean, parked: boolean) {
  const sessionOf = (m: InboxMessageWire) => {
    if (m.to) return m.to.host === 'claude-code' ? m.to.session : null;
    const asked = m.reply_to ? messages.find((one) => one.id === m.reply_to)?.author : undefined;
    return asked?.kind === 'agent' && asked.host === 'claude-code' ? (asked.session ?? null) : null;
  };
  const open = waiting ? [] : messages.filter((m) => m !== last && isPersonAuthor(m.author) && !isDelivered(m, messages[0]!) && !m.taken_back_at && sessionOf(m));
  const session = open.length > 0 ? sessionOf(open.at(-1)!) : null;
  const { model, load } = useLiveSessions(threadId, session, session !== null, 3_000, parked);
  const said = model?.asker?.session === session ? (model?.asker?.no_turn ?? []) : [];
  return { ids: new Set(open.filter((m) => said.includes(m.id)).map((m) => m.id)), load };
}

export function LostReply({ id, name, time, changed, reload }: { id: string; name: string; time: (iso: string) => string; changed: () => Promise<void>; reload: () => unknown }) {
  const { sendNow, sendNowState, sendNowError, held } = useSendNow(id, changed, reload, reload);
  const sending = sendNowState?.busy === true || held.now.waiting;
  const line = deliveryLine({ name, time, deliveredAt: null, wakes: true, sendingNow: false, connection: undefined, noTurn: true });
  return (
    <>
      <ReplyDelivery name={name} delivered={line} takingBack={false} sendingNow={sending} sendNow={sendNow} restart={null} restartName={name} />
      {held.now.view(sendNowError, (text) => <p className="ib-error" role="alert" data-send-now-error="">{text}</p>)}
    </>
  );
}
