import type { InboxExperimentalSettings } from '../api';
import type { ExperimentalSwitch } from '../capabilities';
import { Switch } from '../components/SoundRow';

/**
 * Settings → Capabilities → Experimental → Coordinator (docs/agent-guides/inbox-coordinator.md), after Work and
 * decisions. This computer's own switch: not one of the capabilities linked computers share. Locked while
 * PLANNOTATOR_EXPERIMENTAL decides it, which its words then say. Turning it on draws the coordinator's pieces at once
 * (`setCoordinatorSwitch`, from the settings the save answers). Nothing while the Inbox reports no such switch (an older
 * one) or Settings has no switch to give it (as the rows beside it). The words are a draft for the owner, 2026-12-05.
 */
export function CoordinatorSettingsRow({
  experimental,
  onToggleExperimental,
}: {
  experimental: InboxExperimentalSettings | null;
  onToggleExperimental?: (next: boolean, feature?: ExperimentalSwitch) => void;
}) {
  const value = experimental?.coordinator;
  if (!value || !onToggleExperimental) return null;
  return (
    <div className="ib-prow" data-settings-coordinator="">
      <span className="ib-txt">
        <span className="ib-l" id="ib-coordinator-label">Coordinator</span>
        <span className="ib-desc">
          {value.env !== null ? `PLANNOTATOR_EXPERIMENTAL turns it ${value.env ? 'on' : 'off'}.` : 'Make an agent you started from New message a coordinator, from its thread’s … menu: it starts and watches other threads and tells you what needs you.'}
        </span>
      </span>
      <span className="ib-ctl">
        <Switch on={value.on} labelledBy="ib-coordinator-label" disabled={value.env !== null} onClick={() => onToggleExperimental(!value.on, 'coordinator')} />
      </span>
    </div>
  );
}
