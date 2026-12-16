/**
 * At the top of a coordinator's chat, above its presence, while its own session is not running and urgent news waits
 * that the Inbox could not wake it for (`not_running` on the record's read, packages/shared/inbox/coordinator-wake.ts):
 * the run line's look (its warning icon, `ib-run`), the sentence and how many of its threads need it. The action lives in
 * one place: Restart here only where the run line under the chat offers nothing (the person's Stop, a note not taken,
 * a coordinator that kept ending); a failed start's cause and Try again, and an agent that is gone, are the run line's.
 * An agent the Inbox did not launch that ended (`agent_ended`): the line says so (only the person can start it).
 * Switch agent… is on every one of them: the page's Agent menu (CoordinatorAgent.tsx).
 * No confirmation, no shortcut. Gone once it runs: the route's answer carries the state after the press.
 */
import { useState } from 'react';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { CoordinatorNotRunningWhy } from '../../shared/inbox/coordinator-wake';
import { Icon } from '../icons';
import { errorText } from '../toastError';
import { openAgentMenu, SWITCH_AGENT } from './coordinatorAgentAsk';
import { coordinatorWrites } from './coordinatorStore';
import { COORDINATOR_AGENT_ENDED, COORDINATOR_NOT_RUNNING, COORDINATOR_RESTART, coordinatorNotRunningNeeds } from './notRunningWords';

/** Where the run line under the chat offers nothing to press, so Restart is offered here. */
const RESTART_HERE: ReadonlySet<CoordinatorNotRunningWhy> = new Set(['stopped_by_you', 'not_woken', 'keeps_ending']);

export function CoordinatorNotRunning({ coordinator }: { coordinator: InboxCoordinator }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = coordinator.not_running;
  if (!state) return null;
  const press = () => {
    setBusy(true);
    setError(null);
    coordinatorWrites
      .restart(coordinator.id)
      .catch((cause) => setError(errorText(cause, 'That did not work; try again.')))
      .finally(() => setBusy(false));
  };
  const needs = coordinatorNotRunningNeeds(state.threads, state.reminders);
  return (
    <div className="ib-run ib-co-down" data-run="not_running" data-co-not-running={state.why} role="status">
      <span className="ib-run-main">
        <Icon name="warn" size={14} />
        <span className="ib-run-text">
          <b>{COORDINATOR_NOT_RUNNING}</b>
          {state.why === 'agent_ended' ? ` ${COORDINATOR_AGENT_ENDED}` : ''}
          {needs ? ` ${needs}` : ''}
        </span>
      </span>
      <span className="ib-run-acts">
        {RESTART_HERE.has(state.why) && (
          <button type="button" className="ib-btn ib-sm" disabled={busy} onClick={press} data-co-restart="">
            {COORDINATOR_RESTART}
          </button>
        )}
        {!coordinator.switching && (
          <button type="button" className="ib-run-btn" onClick={() => openAgentMenu(coordinator.thread_id)} data-co-switch-agent="">
            {SWITCH_AGENT}
          </button>
        )}
      </span>
      {error && (
        <p className="ib-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
