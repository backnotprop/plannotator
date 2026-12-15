import { useEffect, useRef } from 'react';
import type { InboxExperimentalSettings } from '../api';
import type { ExperimentalSwitch } from '../capabilities';
import { useOverviewIfAny } from '../useOverview';
import { Switch } from './SoundRow';

/**
 * Settings → Capabilities → Experimental → Several accounts (docs/agent-guides/inbox-accounts.md), after Inbox assistant.
 * Off by default, and then Claude's usage is not read at all. On, the Usage page shows it and has Add account, and an
 * added account's row has Remove; each account keeps its own folder, so several stay signed in at once. One set across
 * linked computers. Locked while PLANNOTATOR_EXPERIMENTAL decides it. Nothing while the Inbox reports no such switch
 * (an older one).
 */
export function AccountsSwitchRow({
  experimental,
  onToggleExperimental,
}: {
  experimental: InboxExperimentalSettings | null;
  onToggleExperimental?: (next: boolean, feature?: ExperimentalSwitch) => void;
}) {
  const value = experimental?.accounts;
  const overview = useOverviewIfAny();
  const switched = overview?.switched;
  const claudeOn = overview?.claudeOn ?? null;
  // Turned on or off: the sidebar's figure is read again, or goes, now. The switch shows before it is saved, so that
  // read can reach the Inbox first and be answered for the switch as it was: the save's answer is a new `value`, and
  // while the last answer disagrees with it, it is read again.
  const shown = useRef(value?.on);
  useEffect(() => {
    const turned = shown.current !== undefined && shown.current !== value?.on;
    shown.current = value?.on;
    if (turned || (value && claudeOn !== null && claudeOn !== value.on)) switched?.();
  }, [value, claudeOn, switched]);
  if (!value || !onToggleExperimental) return null;
  return (
    <div className="ib-prow" data-settings-accounts-switch="">
      <span className="ib-txt">
        <span className="ib-l" id="ib-accounts-switch-label">Several accounts</span>
        <span className="ib-desc">
          {value.env !== null ? `PLANNOTATOR_EXPERIMENTAL turns it ${value.env ? 'on' : 'off'}.` : 'See how much of your Claude plan is used on the Usage page, and add more Claude accounts there, each signed in once.'}
        </span>
      </span>
      <span className="ib-ctl">
        <Switch on={value.on} labelledBy="ib-accounts-switch-label" disabled={value.env !== null} onClick={() => onToggleExperimental(!value.on, 'accounts')} />
      </span>
    </div>
  );
}
