/**
 * A reply that waits on a busy agent (owner approval "inbox-busy-agent-reply",
 * 2026-10-21): "Undelivered N min" on the list row and in the band under the
 * reply, with the promise "goes in by itself in M min" where the session's
 * connection can take it mid-turn (the server puts it in after
 * `INBOX_AUTO_SEND_AFTER_MS`), and Send now. Where it cannot go in sooner, the
 * band is grey, has no countdown, and says why and the fix. Whole minutes
 * only: each piece keeps its own clock, so a memoized row or the thread does
 * not render again for it. No toast, no shortcut.
 */
import { useEffect, useState } from 'react';
import type { DeliveryLine, RestartNote } from '../deliveryLine';
import { inboxNotTakenYet } from '@plannotator/core/inbox-types';
import { sendingText, undeliveredLabel, undeliveredShort, undeliveredWords } from '../deliveryLine';
import { Icon } from '../icons';
import { DeliveryLineText } from './DeliveryLineText';
import { StuckReason } from './RestartNote';
import { Tip } from './Tip';
import { TAKE_BACK_LABEL, TAKE_BACK_LAST_LABEL } from '../takeBack';

/** How often the minute words are written again: often enough that a minute turns over within a few seconds. */
export const UNDELIVERED_TICK_MS = 5_000;

/** The wall clock, written again every `UNDELIVERED_TICK_MS` while `active`. */
export function useMinuteClock(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), UNDELIVERED_TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

type Wait = NonNullable<DeliveryLine['wait']>;
/** More than one message waits: they go in together (approval "inbox-send-all"). */
const several = (wait: Wait) => (wait.count ?? 1) > 1;

/**
 * The row's badge, in place of the count: blue while it can go in now, grey when it cannot. On a three-line or phone
 * row it says the short form, "Undelivered 3m", "2h", "1d" (approval "inbox-row-byline", option A), and the row
 * keeps "Undelivered 3 min" in the tooltip. Wide rows (`full`) show the full words. CountWords adds the wait
 * duration to the row's accessible name alongside the queued tick.
 */
export function UndeliveredBadge({ wait, now, full = false }: { wait: Wait; now: number; full?: boolean }) {
  return (
    <span className="ib-badge ib-b-wait" data-undelivered="" data-stuck={wait.steerable ? undefined : ''}>
      <span className="ib-bwt">{full ? undeliveredLabel(wait.since, now) : undeliveredShort(wait.since, now)}</span>
    </span>
  );
}

/**
 * "Undelivered 3 min · Claude Code is working · goes in by itself in 2 min", with its own clock. A reply its session
 * should take now (`wait.sending`): "Sending to Claude Code…" for its first minute, then "Undelivered 10 min · Claude
 * Code has not taken it yet".
 */
export function UndeliveredText({ wait, name, working = true }: { wait: Wait; name: string; /** False under a run line, which already says the agent is working. */ working?: boolean }) {
  const now = useMinuteClock(true);
  if (wait.sending) return <NotTakenText wait={wait} name={name} now={now} />;
  const words = undeliveredWords(wait, now);
  return (
    <span className="ib-dl-text">
      <strong>{words.label}</strong> · {working && <>{name} is working · </>}<span className="ib-m-mute">{words.next}</span>
    </span>
  );
}

function NotTakenText({ wait, name, now }: { wait: Wait; name: string; now: number }) {
  if (!inboxNotTakenYet(wait, now)) return <span className="ib-dl-text">{sendingText(wait, name)}</span>;
  return (
    <span className="ib-dl-text">
      <strong>{undeliveredWords(wait, now).label}</strong> · {name} has not taken {several(wait) ? 'them' : 'it'} yet
    </span>
  );
}

/**
 * The band under the reply while it waits on a busy session. Blue (`steerable`):
 * Send now, filled, and the countdown when it goes in by itself. Grey: no
 * button, no countdown, and why it cannot go in sooner, with the fix.
 */
export function UndeliveredBand({
  wait,
  name,
  onSendNow,
  sending,
  onTakeBack,
  takingBack,
  restart,
  restartName,
  underRun = false,
}: {
  wait: Wait;
  name: string;
  /** Present while Send now is offered. */
  onSendNow?: (() => void) | null;
  sending?: boolean;
  onTakeBack?: (() => void) | null;
  takingBack?: boolean;
  /** Why it cannot go in sooner, when the fix is a plugin reload (restartNote). */
  restart: RestartNote | null;
  restartName: string;
  /** It sits under the run line of an agent the Inbox started. */
  underRun?: boolean;
}) {
  // Its session should take it now (idle, or Send now pressed): "Sending" for a minute, drawn as before; then the band,
  // grey, without "It can't go in sooner" (nothing holds it back: it has not been taken).
  const now = useMinuteClock(!!wait.sending);
  if (wait.sending && !inboxNotTakenYet(wait, now)) {
    return (
      <div className="ib-delivered" data-delivery="sending" tabIndex={-1}>
        <DeliveryLineText line={{ state: 'sending', text: sendingText(wait, name) }} icon>
          {onTakeBack && <TakeBackButton busy={takingBack} last={several(wait)} onPress={onTakeBack} />}
        </DeliveryLineText>
      </div>
    );
  }
  const stuck = !wait.steerable && !wait.sending;
  return (
    <div className="ib-delivered ib-undl" data-delivery="queued" data-undelivered="" data-stuck={!wait.steerable ? '' : undefined} tabIndex={-1}>
      <span className="ib-dl-main">
        <Icon name="clock" size={14} />
        <UndeliveredText wait={wait} name={name} working={!underRun} />
      </span>
      <span className="ib-dl-acts">
        {onTakeBack && <TakeBackButton busy={takingBack} last={several(wait)} onPress={onTakeBack} />}
        {onSendNow && (
          <Tip content={several(wait) ? 'Put them all into the running turn now: the agent reads them at its next step, without waiting for the turn to end.' : 'Put it into the running turn now: the agent reads it at its next step, without waiting for the turn to end.'}>
            <button type="button" className="ib-sendnow ib-sendnow-go" data-send-now="" disabled={sending} onClick={onSendNow}>
              <Icon name="send" size={14} />
              {several(wait) ? 'Send all' : 'Send now'}
            </button>
          </Tip>
        )}
      </span>
      {stuck && (restart || !several(wait)) && <StuckReason note={restart} name={restartName} />}
    </div>
  );
}

export function TakeBackButton({ busy, last = false, onPress }: { busy?: boolean; /** Several wait: this takes back the newest one only. */ last?: boolean; onPress: () => void }) {
  return (
    <Tip content="Take it out of the queue and back into your reply box. Nothing goes out until you send it again.">
      <button type="button" className="ib-sendnow ib-takeback" data-take-back="" disabled={busy} onClick={onPress}>
        {last ? TAKE_BACK_LAST_LABEL : TAKE_BACK_LABEL}
      </button>
    </Tip>
  );
}
