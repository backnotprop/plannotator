import type { LiveSessionsModel } from '../api';
import type { DeliveryLine, RestartNote } from '../deliveryLine';
import { DeliveryLineText } from '../components/DeliveryLineText';
import { RestartLine } from '../components/RestartNote';
import { TakeBackButton, UndeliveredBand, UndeliveredText } from '../components/Undelivered';
import { HostMark } from '../icons';
import { Tip } from '../components/Tip';
import type { InboxSessionStuck } from '@plannotator/core/inbox-session-stuck';
import { StuckLine } from './StuckLine';

interface DeliveryProps {
  name: string;
  delivered: DeliveryLine;
  takeBackLast?: (() => void) | null;
  takingBack: boolean;
  sendingNow: boolean;
  sendNow: () => void;
  restart: RestartNote | null;
  restartName: string;
  /** The run line above says the agent is working. */
  underRun?: boolean;
  /** Set when the session the reply went to will not answer it. */
  stuck?: InboxSessionStuck | null;
  messageId: string;
}

/** What the sessions route says of the person's last item on the session that owes it: `stuck` (it may move), `noTurn` (Try again). */
export function askerMarks(live: LiveSessionsModel | null | undefined, session: string | null, last: { id: string; delivery?: unknown }): { stuck: boolean; noTurn: boolean } {
  const asker = !!session && !last.delivery && live?.asker?.session === session ? live.asker : null;
  return { stuck: asker?.stuck?.includes(last.id) === true, noTurn: asker?.no_turn?.includes(last.id) === true };
}

/** The current delivery and its recovery actions stay together, including when the chat folds older receipts. */
export function ReplyDelivery({ name, delivered, takeBackLast, takingBack, sendingNow, sendNow, restart, restartName, underRun, stuck, messageId }: DeliveryProps) {
  if (delivered.wait) {
    return (
      <UndeliveredBand
        wait={delivered.wait}
        name={name}
        onSendNow={delivered.sendNow ? sendNow : null}
        sending={sendingNow}
        onTakeBack={takeBackLast}
        takingBack={takingBack}
        restart={restart}
        restartName={restartName}
        underRun={underRun}
      />
    );
  }
  return (
    // tabIndex -1: Send to another session puts focus here once it moved the message.
    <div className="ib-delivered" data-delivery={delivered.state} data-auto={delivered.autoAfterMin !== undefined ? '' : undefined} data-link-command={delivered.command ? '' : undefined} tabIndex={-1}>
      <DeliveryLineText line={delivered} icon>
        {takeBackLast && <TakeBackButton busy={takingBack} onPress={takeBackLast} />}
        {/* Claude Code took it and started no turn: the same press sends it to that session again (store.sendNotRun). */}
        {delivered.noTurn && <TryAgain busy={sendingNow} press={sendNow} />}
        {delivered.sendNow && (
          <Tip content="Put it into the running turn now: the agent reads it at its next step, without waiting for the turn to end.">
            <button type="button" className="ib-sendnow" data-send-now="" disabled={sendingNow} onClick={() => void sendNow()}>
              Send now
            </button>
          </Tip>
        )}
      </DeliveryLineText>
      {restart && <RestartLine note={restart} name={restartName} />}
      <StuckLine stuck={stuck} messageId={messageId} name={name} />
    </div>
  );
}

const TryAgain = ({ busy, press }: { busy: boolean; press: () => void }) => (
  <button type="button" className="ib-sendnow" data-try-again="" disabled={busy} onClick={() => void press()}>
    Try again
  </button>
);

/** The owner's line over those of the agents the reply tags. */
export function OwnerLine({ host, session, name, delivered, takeBackLast, takingBack, sendingNow, sendNow }: Pick<DeliveryProps, 'name' | 'delivered' | 'takeBackLast' | 'takingBack' | 'sendingNow' | 'sendNow'> & { host: string | null; session: string | null }) {
  return (
    <li data-tag-line={session ?? ''} data-delivery={delivered.state} data-owner="">
      <HostMark host={host} agent={session} noStatus />
      <DeliveryLineText line={delivered} words={delivered.wait && <UndeliveredText wait={delivered.wait} name={name} />}>
        {takeBackLast && <TakeBackButton busy={takingBack} onPress={takeBackLast} />}
        {delivered.sendNow && <button type="button" className="ib-sendnow" data-send-now="" disabled={sendingNow} onClick={() => void sendNow()}>Send now</button>}
        {delivered.noTurn && <TryAgain busy={sendingNow} press={sendNow} />}
      </DeliveryLineText>
    </li>
  );
}
