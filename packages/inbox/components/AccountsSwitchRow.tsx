import { useEffect, useRef } from 'react';
import type { InboxExperimentalSettings } from '../api';
import type { ExperimentalSwitch } from '../capabilities';
import { useOverviewIfAny } from '../useOverview';
import { Switch } from './SoundRow';

/**
 * Settings → Capabilities → Experimental → Several accounts (docs/agent-guides/inbox-accounts.md), after Super threads.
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
  const switched = useOverviewIfAny()?.switched;
  // Turned on or off: the sidebar's figure is read again, or goes, now.
  const shown = useRef(value?.on);
  useEffect(() => {
    if (shown.current !== undefined && shown.current !== value?.on) switched?.();
    shown.current = value?.on;
  }, [value?.on, switched]);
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
