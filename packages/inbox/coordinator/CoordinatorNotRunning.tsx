/**
 * At the top of a coordinator's chat, above its presence, while its own session is not running and urgent news waits
 * that the Inbox could not wake it for (`not_running` on the record's read, packages/shared/inbox/coordinator-wake.ts):
 * the run line's look (its warning icon, `ib-run`), what is wrong and how many of its threads need it, and the way to
 * start it again right there: Restart, or the run line's own "Try again" when its start failed. None when its agent
 * CLI is gone (the words say so; nothing here can start it). No confirmation, no shortcut. Gone once it runs: the
 * route's answer carries the state after the press.
 */
import { useState } from 'react';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { Icon } from '../icons';
import { hostLabel } from '../compose/model';
import { coordinatorWrites } from './coordinatorStore';
import { COORDINATOR_NOT_RUNNING, COORDINATOR_RESTART, coordinatorNotRunningNeeds } from './notRunningWords';

export function CoordinatorNotRunning({ coordinator }: { coordinator: InboxCoordinator }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = coordinator.not_running;
  if (!state) return null;
  const name = state.agent ? hostLabel(state.agent) : null;
  const press = () => {
    setBusy(true);
    setError(null);
    coordinatorWrites
      .restart(coordinator.id)
      .catch(() => setError('That did not work; try again.'))
      .finally(() => setBusy(false));
  };
  const needs = coordinatorNotRunningNeeds(state.threads, state.reminders);
  return (
    <div className="ib-run ib-co-down" data-run="not_running" data-co-not-running={state.why} role="status">
      <span className="ib-run-main">
        <Icon name="warn" size={14} />
        <span className="ib-run-text">
          <b>{COORDINATOR_NOT_RUNNING}</b>
          {needs ? ` ${needs}` : ''}
          {/* The run line's own words for an agent that is gone, and the host's cause for a start that failed. */}
          {state.why === 'missing' && name ? <span className="ib-run-sub">{name} isn't on this computer any more.</span> : null}
          {state.why === 'failed' && state.cause ? <span className="ib-run-sub">{state.cause}</span> : null}
        </span>
      </span>
      {state.why !== 'missing' && (
        <span className="ib-run-acts">
          <button type="button" className="ib-btn ib-sm" disabled={busy} onClick={press} data-co-restart="">
            {state.why === 'failed' ? 'Try again' : COORDINATOR_RESTART}
          </button>
        </span>
      )}
      {error && (
        <p className="ib-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
