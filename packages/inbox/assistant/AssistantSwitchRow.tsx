import type { InboxExperimentalSettings } from '../api';
import type { ExperimentalSwitch } from '../capabilities';
import { Switch } from '../components/SoundRow';

/**
 * Settings → Capabilities → Experimental → Inbox assistant (docs/agent-guides/inbox-assistant.md), after Coordinator.
 * Off by default. On, Settings shows its own section (AssistantSettings.tsx), where an agent is chosen, and New message
 * offers it in To; off, neither, and its background runs stop. This computer's own switch, as Coordinator's: not one of
 * the capabilities linked computers share. Locked while PLANNOTATOR_EXPERIMENTAL decides it, which its words then say.
 * Nothing while the Inbox reports no such switch (an older one) or Settings has no switch to give it.
 */
export function AssistantSwitchRow({
  experimental,
  onToggleExperimental,
}: {
  experimental: InboxExperimentalSettings | null;
  onToggleExperimental?: (next: boolean, feature?: ExperimentalSwitch) => void;
}) {
  const value = experimental?.assistant;
  if (!value || !onToggleExperimental) return null;
  return (
    <div className="ib-prow" data-settings-assistant-switch="">
      <span className="ib-txt">
        <span className="ib-l" id="ib-assistant-switch-label">Inbox assistant</span>
        <span className="ib-desc">
          {value.env !== null ? `PLANNOTATOR_EXPERIMENTAL turns it ${value.env ? 'on' : 'off'}.` : 'Send a New message to Inbox assistant, and an agent you choose picks where it goes.'}
        </span>
      </span>
      <span className="ib-ctl">
        <Switch on={value.on} labelledBy="ib-assistant-switch-label" disabled={value.env !== null} onClick={() => onToggleExperimental(!value.on, 'assistant')} />
      </span>
    </div>
  );
}
