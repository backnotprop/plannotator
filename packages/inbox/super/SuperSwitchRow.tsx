import type { InboxExperimentalSettings } from '../api';
import type { ExperimentalSwitch } from '../capabilities';
import { Switch } from '../components/SoundRow';
import { useScheduled } from '../scheduled/store';

/**
 * Settings → Capabilities → Super threads (docs/agent-guides/inbox-super-threads.md), in Routines' place (Routines' own
 * row shows only while this is off). On unless turned off (still saved as `experimental.super`); locked while
 * PLANNOTATOR_EXPERIMENTAL decides it, which its words then say. On, the sidebar's Super threads group and every super
 * thread piece draw at once (superOn.ts, from the settings the save answers).
 */
export function SuperSwitchRow({
  experimental,
  onToggleExperimental,
}: {
  experimental: InboxExperimentalSettings | null;
  onToggleExperimental?: (next: boolean, feature?: ExperimentalSwitch) => void;
}) {
  const value = experimental?.super;
  // Said to a person who has routines, looking for them in their old place.
  const routines = (useScheduled().rows?.length ?? 0) > 0;
  if (!value || !onToggleExperimental) return null;
  return (
    <div className="ib-prow" data-settings-super-switch="">
      <span className="ib-txt">
        <span className="ib-l" id="ib-super-switch-label">Super threads</span>
        <span className="ib-desc">
          {value.env !== null ? `PLANNOTATOR_EXPERIMENTAL turns it ${value.env ? 'on' : 'off'}.` : 'Events from GitHub and your apps come into the Inbox: all of them, or only what an agent picks for you.'}
          {value.on && routines && <> Your routines are in it too.</>}
          {/* Routines' own words (scheduled/SettingsRow.tsx) for the start-at-login item both switches keep. */}
          {value.on && value.login === 'unavailable' && <> It does not start the Inbox when you log in on this computer.</>}
        </span>
      </span>
      <span className="ib-ctl">
        <Switch on={value.on} labelledBy="ib-super-switch-label" disabled={value.env !== null} onClick={() => onToggleExperimental(!value.on, 'super')} />
      </span>
    </div>
  );
}
