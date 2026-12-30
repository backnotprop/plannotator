import { useEffect } from 'react';
import type { InboxListRow, InboxMessageWire, InboxTag, InboxThread } from '@plannotator/core/inbox-types';
import { SendToAnotherSession } from '../compose/SendToAnotherSession';
import { deliveryLine } from '../deliveryLine';
import { useLiveSessions } from '../components/NewMessage';
import { useSendNow } from '../useSendNow';
import { ReplyDelivery } from './ReplyDelivery';

/**
 * A reply becomes, or stops being, one its session never got with no record written. The list row hears it (`lost`); the
 * thread, whose messages carry the mark (`no_turn`, `stuck`), is read again when the two differ. One marked while the thread is
 * open unfolds.
 */
export function useLostReplies(messages: readonly InboxMessageWire[], row: InboxListRow | null | undefined, reread: () => Promise<void>, unfold: (id: string) => boolean) {
  const lost = messages.filter((m) => m.no_turn || m.stuck);
  const marked = lost.flatMap((m) => [...(m.no_turn ?? []), ...(m.stuck ?? [])].map((session) => `${m.id} ${session}`)).sort().join('\n');
  const said = [...(row?.delivery?.lost ?? [])].sort().join('\n');
  const ids = lost.map((m) => m.id).join(' ');
  useEffect(() => {
    if (row && said !== marked) void reread().catch(() => undefined);
  }, [row?.thread_id, said, marked]);
  useEffect(() => {
    if (ids) ids.split(' ').forEach(unfold);
  }, [ids]);
}

/** The lines of a reply with later messages under it, one for each session that never got it. */
export function LostReplies({ message, thread, asked, nameOf, time, changed, parked }: { message: InboxMessageWire; thread: InboxThread; asked: InboxMessageWire | undefined; nameOf: (tag: InboxTag | undefined) => string; time: (iso: string) => string; changed: () => Promise<void>; parked: boolean }) {
  const tagOf = (session: string) => message.tags?.find((tag) => tag.session === session);
  const owner = message.to ?? (asked?.author.kind === 'agent' ? { host: asked.author.host ?? '', session: asked.author.session ?? '' } : null);
  return (
    <>
      {message.no_turn?.map((session) => <LostReply key={session} id={message.id} session={tagOf(session) ? session : null} name={nameOf(tagOf(session))} time={time} changed={changed} />)}
      {message.stuck?.map((session) => <StuckReply key={session} message={message} thread={thread} ended={!tagOf(session) && owner?.session === session ? owner : null} name={nameOf(tagOf(session))} time={time} changed={changed} parked={parked} />)}
    </>
  );
}

/** One its session's connection took and will never deliver. `ended`: that session, when the reply can move to another one (a tagged agent's copy can't). */
function StuckReply({ message, thread, ended, name, time, changed, parked }: { message: InboxMessageWire; thread: InboxThread; ended: { host: string; session: string } | null; name: string; time: (iso: string) => string; changed: () => Promise<void>; parked: boolean }) {
  const { model, load } = useLiveSessions(thread.thread_id, ended?.session ?? null, ended !== null, undefined, parked);
  const line = deliveryLine({ name, time, deliveredAt: null, wakes: true, sendingNow: false, connection: undefined, stuck: true });
  return (
    <>
      <ReplyDelivery name={name} delivered={line} takingBack={false} sendingNow={false} sendNow={() => undefined} restart={null} restartName={name} />
      {ended && <SendToAnotherSession messageId={message.id} stuck ended={ended} taken={(message.tags ?? []).filter((tag) => tag.delivery && !tag.handed_away).map((tag) => tag.session)} project={thread.project.name} live={model} onReload={load} onMoved={changed} />}
    </>
  );
}

/** One that Claude Code took and never ran. `session`: a tagged agent's, null for the owner. */
function LostReply({ id, session, name, time, changed }: { id: string; session: string | null; name: string; time: (iso: string) => string; changed: () => Promise<void> }) {
  const { sendNow, sendNowState, sendNowError, tagSendNow, sendTagNow, held } = useSendNow(id, changed, () => undefined, () => undefined);
  const { busy, error, wait } = session ? { busy: tagSendNow?.busy, error: tagSendNow?.error ?? null, wait: held.tag } : { busy: sendNowState?.busy, error: sendNowError, wait: held.now };
  const line = deliveryLine({ name, time, deliveredAt: null, wakes: true, sendingNow: false, connection: undefined, noTurn: true });
  return (
    <>
      <ReplyDelivery name={name} delivered={line} takingBack={false} sendingNow={busy === true || wait.waiting} sendNow={() => void (session ? sendTagNow(session) : sendNow())} restart={null} restartName={name} />
      {wait.view(error, (text) => <p className="ib-error" role="alert" data-send-now-error="">{text}</p>)}
    </>
  );
}
