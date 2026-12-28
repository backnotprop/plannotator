import { useState } from 'react';
import { inboxCloudRunLinkWords, inboxCloudWakeLine, type InboxCloudWake } from '@plannotator/core/inbox-cloud';
import { post, type LiveSessionsModel } from '../api';
import { useHeldWrite } from '../components/heldWrite';
import { TakeBackButton } from '../components/Undelivered';
import { SendToAnotherSession } from '../compose/SendToAnotherSession';
import { Icon } from '../icons';
import { inboxUrl, linkedMachineFacts, machineOf } from '../inboxUrl';

type Tone = 'delivered' | 'queued' | 'undelivered';
const TONE: Record<InboxCloudWake['state'], Tone> = {
  started: 'delivered',
  held: 'queued',
  sending: 'queued',
  retrying: 'queued',
  rate_limited: 'queued',
  uncertain: 'undelivered',
  key_rejected: 'undelivered',
  failed: 'undelivered',
  unpaired: 'undelivered',
};

/** A start is a success only once its session has called in (`heard_at`); one that only the person can fix waits on them. */
function toneOf(wake: InboxCloudWake): Tone {
  if (wake.stopped || wake.silent) return 'undelivered';
  return wake.starts && wake.state === 'started' && !wake.heard_at ? 'queued' : TONE[wake.state];
}

export interface CloudWakeMove {
  to: { host: string; session: string } | null;
  project: string;
  live: LiveSessionsModel | null;
  onReload: () => Promise<unknown>;
}

export function CloudWakeLine({ id, wake, fallbackName, time, takeBack, move, onChanged }: { id: string; wake: InboxCloudWake | null | undefined; fallbackName: string; time: (iso: string) => string; takeBack: { busy: boolean; press: () => void } | null; move: CloudWakeMove; onChanged: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const held = useHeldWrite(setError);
  const machine = machineOf(id);
  const shown: InboxCloudWake = wake ?? { state: 'sending', name: fallbackName, at: '' };
  const tone = toneOf(shown);
  const session = shown.preset === 'claude-environment';
  const failed = session && (shown.state === 'retrying' || shown.state === 'failed' || shown.stopped === true);
  const gone = session && shown.state === 'unpaired';
  // Archived before it took this message. One that started has it already: sending it on would send it twice.
  const ended = gone && !shown.starts;
  const linked = !!shown.run_url && (shown.state === 'started' || gone);
  const waiting = busy || held.waiting;
  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      await post(inboxUrl(`/messages/${encodeURIComponent(id)}/cloud-retry`, undefined, machine), {});
      await onChanged();
    } catch (cause) {
      held.say(cause, 'That did not work. Try again.', { delivered: () => void onChanged() });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ib-delivered" data-delivery={tone} data-cloud-wake={shown.state} tabIndex={-1}>
      <span className="ib-dl-main">
        <Icon name={tone === 'delivered' ? 'check' : tone === 'queued' ? 'clock' : 'warn'} size={14} />
        <span className="ib-dl-text">
          {inboxCloudWakeLine(shown, time, machine && (linkedMachineFacts(machine)?.name ?? null))}
          {linked && (
            <>
              {' · '}
              <a href={shown.run_url} target="_blank" rel="noreferrer noopener" data-cloud-run="">
                {inboxCloudRunLinkWords(shown)}
              </a>
            </>
          )}
          {shown.silent && !machine && (
            <>
              {' · '}
              <a href="#settings/cloud-agents" data-cloud-setup-again="">
                Set it up again
              </a>
            </>
          )}
          {shown.state === 'key_rejected' && (
            <>
              {' '}
              <a href="#settings/cloud-agents" data-cloud-rekey="">
                Paste the new key
              </a>
            </>
          )}
        </span>
      </span>
      {(failed || (ended && takeBack)) && (
        <span className="ib-dl-btns">
          {failed && (
            <button type="button" className="ib-sendnow" disabled={waiting || takeBack?.busy} onClick={() => void retry()} data-cloud-try-again="">
              Try again
            </button>
          )}
          {takeBack && <TakeBackButton busy={takeBack.busy || waiting} onPress={takeBack.press} />}
        </span>
      )}
      {ended && move.to && <SendToAnotherSession messageId={id} ended={move.to} project={move.project} live={move.live} onReload={move.onReload} onMoved={onChanged} disabled={takeBack?.busy} />}
      {held.view(error, (text) => (
        <p className="ib-error" role="alert" data-cloud-retry-error="">
          {text}
        </p>
      ))}
    </div>
  );
}
