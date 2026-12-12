import { useState } from 'react';
import { inboxOwnRunWords, inboxOwnStopTip, type InboxRun } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { Icon } from '../icons';
import { Tip } from './Tip';
import { useHeldWrite } from './heldWrite';

/**
 * The run line of a thread the person's own start command began (config.json `inboxStarts`, issue #4209): one quiet
 * line under the latest message, as a launched agent's (RunLine.tsx): starting, waiting to connect, connected, failed
 * with the command's last stderr line, or stopped. Stop (a text button, while it starts, waits or is connected) runs
 * the entry's stop command and ends the pairing. No Try again, no keyboard shortcut.
 */
/** The line's mark. Connected has none: the Inbox can't tell a turn from rest there, and a square would read as a checkbox. */
function RunMark({ link }: { link: NonNullable<InboxRun['own']>['link'] }) {
  if (link === 'starting' || link === 'waiting') return <span className="ib-run-spin" aria-hidden="true" />;
  if (link === 'failed') return <Icon name="warn" size={14} />;
  if (link === 'stopped') return <span className="ib-run-stopmark" aria-hidden="true" />;
  return null;
}

export function OwnRunLine({ run, own, machine, onChanged }: { run: InboxRun; own: NonNullable<InboxRun['own']>; machine: string | null; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const held = useHeldWrite(setError);
  const live = own.link === 'starting' || own.link === 'waiting' || own.link === 'connected';
  const stop = async () => {
    setBusy(true);
    setError(null);
    try {
      await inboxApi.launchStop(run.launch_id, machine);
      onChanged();
    } catch (cause) {
      held.say(cause, 'That did not work; try again.', { delivered: onChanged });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ib-run" data-run={run.state} data-run-own={own.link} tabIndex={-1}>
      <span className="ib-run-main">
        <RunMark link={own.link} />
        <span className="ib-run-text" role={own.link === 'failed' ? 'status' : undefined}>
          {inboxOwnRunWords(own.name, own.link, run.cause, own.stop_command)}
        </span>
      </span>
      {live && (
        <span className="ib-run-acts">
          <Tip content={inboxOwnStopTip(own.name, own.stop_command)}>
            <button type="button" className="ib-run-btn" disabled={busy || held.waiting} onClick={() => void stop()} data-run-stop="">
              Stop
            </button>
          </Tip>
        </span>
      )}
      {held.view(error, (text) => (
        <p className="ib-error" role="alert" data-run-error="">
          {text}
        </p>
      ))}
    </div>
  );
}
