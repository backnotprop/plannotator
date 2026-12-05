import type { InboxExperimentalSettings } from '../api';
import type { ExperimentalSwitch } from '../capabilities';
import { Switch } from '../components/SoundRow';

/**
 * Settings → Capabilities → Experimental → Work and decisions (threadPaneOn.ts), after Swarm: one set across linked
 * computers, like every switch there. Locked while PLANNOTATOR_EXPERIMENTAL decides it, which its words then say.
 * The words are the owner's, approved 2026-12-05. Nothing while the Inbox reports no such switch (an older one) or
 * Settings has no switch to give it (as Grid's and Swarm's rows beside it).
 */
export function ThreadPaneSettingsRow({
  experimental,
  onToggleExperimental,
}: {
  experimental: InboxExperimentalSettings | null;
  onToggleExperimental?: (next: boolean, feature?: ExperimentalSwitch) => void;
}) {
  const value = experimental?.thread_pane;
  if (!value || !onToggleExperimental) return null;
  return (
    <div className="ib-prow" data-settings-thread-pane="">
      <span className="ib-txt">
        <span className="ib-l" id="ib-thread-pane-label">Work and decisions</span>
        <span className="ib-desc">
          {value.env !== null ? `PLANNOTATOR_EXPERIMENTAL turns it ${value.env ? 'on' : 'off'}.` : 'A side pane in each thread: what agents are working on, what’s waiting on you, and what you’ve decided.'}
        </span>
      </span>
      <span className="ib-ctl">
        <Switch on={value.on} labelledBy="ib-thread-pane-label" disabled={value.env !== null} onClick={() => onToggleExperimental(!value.on, 'thread_pane')} />
      </span>
    </div>
  );
}
