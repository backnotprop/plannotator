import { useEffect, useSyncExternalStore } from 'react';
import type { ThreadPaneDefaultTab } from '@plannotator/shared/inbox/thread-pane';
import type { InboxExperimentalSettings } from '../api';
import type { ExperimentalSwitch } from '../capabilities';
import { Switch } from '../components/SoundRow';
import {
  getThreadPaneTabState,
  saveThreadPaneTab,
  subscribeThreadPaneTab,
  syncThreadPaneTabFromServer,
} from '../data/actions/threadPaneTab';

const DEFAULT_TAB_CHOICES: readonly { id: ThreadPaneDefaultTab; label: string; desc: string }[] = [
  { id: 'last', label: 'Last used', desc: 'Remembers the tab you used last, or opens on Waiting on you when something waits.' },
  { id: 'working', label: 'Working on', desc: 'Always opens on Working on when checklists are shown.' },
  { id: 'waiting', label: 'Waiting on you', desc: 'Always opens on Waiting on you across every page and agent.' },
  { id: 'decided', label: 'Decided', desc: 'Always opens on Decided.' },
];

function useThreadPaneTabChoice(saved: ThreadPaneDefaultTab) {
  const state = useSyncExternalStore(subscribeThreadPaneTab, getThreadPaneTabState, getThreadPaneTabState);
  useEffect(() => {
    syncThreadPaneTabFromServer(saved);
  }, [saved]);
  const chosen = state.pending ?? (state.hasServerValue ? state.serverSaved : saved);
  const choose = (next: ThreadPaneDefaultTab) => {
    if (next === chosen) return;
    void saveThreadPaneTab(next).catch(() => {});
  };
  return { chosen, failure: state.failure, choose };
}

function DefaultTabControl({ saved }: { saved: ThreadPaneDefaultTab }) {
  const { chosen, failure, choose } = useThreadPaneTabChoice(saved);
  const active = DEFAULT_TAB_CHOICES.find((choice) => choice.id === chosen) ?? DEFAULT_TAB_CHOICES[0]!;
  const statusText =
    failure === 'unconfirmed'
      ? 'Couldn’t confirm save. Try again.'
      : failure === 'rejected'
        ? 'Not saved. Try again.'
        : active.desc;
  return (
    <div className="ib-tp-settab" data-settings-thread-pane-tab={chosen}>
      <span className="ib-txt">
        <span className="ib-tp-settab-l" id="ib-thread-pane-tab-label">Default tab</span>
        <span className="ib-desc" id="ib-thread-pane-tab-desc" aria-live="polite">
          {statusText}
        </span>
      </span>
      <span className="ib-ctl">
        <span className="ib-seg" role="radiogroup" aria-labelledby="ib-thread-pane-tab-label" aria-describedby="ib-thread-pane-tab-desc">
          {DEFAULT_TAB_CHOICES.map((choice) => (
            <label key={choice.id} className="ib-seg-o" data-on={chosen === choice.id ? '' : undefined} data-thread-pane-tab-option={choice.id}>
              <input
                type="radio"
                name="ib-thread-pane-tab"
                value={choice.id}
                checked={chosen === choice.id}
                onChange={() => choose(choice.id)}
              />
              {choice.label}
            </label>
          ))}
        </span>
      </span>
    </div>
  );
}

/**
 * Settings → Capabilities → Experimental → Work and decisions (threadPaneOn.ts), after Swarm: one set across linked
 * computers, like every switch there. Locked while PLANNOTATOR_EXPERIMENTAL decides it, which its words then say.
 * The words are the owner's, approved 2026-12-05. Nothing while the Inbox reports no such switch (an older one) or
 * Settings has no switch to give it (as Grid's and Swarm's rows beside it). While on, also offers the default tab
 * selector (`inboxThreadPaneTab`) when the Inbox reports `thread_pane_tab`.
 */
export function ThreadPaneSettingsRow({
  experimental,
  onToggleExperimental,
  defaultTab = null,
}: {
  experimental: InboxExperimentalSettings | null;
  onToggleExperimental?: (next: boolean, feature?: ExperimentalSwitch) => void;
  defaultTab?: ThreadPaneDefaultTab | null;
}) {
  const value = experimental?.thread_pane;
  if (!value || !onToggleExperimental) return null;
  const showDefaultTab = value.on && defaultTab !== null;
  return (
    <div className={showDefaultTab ? 'ib-prow ib-tp-row' : 'ib-prow'} data-settings-thread-pane="">
      <div className={showDefaultTab ? 'ib-tp-row-top' : 'ib-tp-row-inline'}>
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
      {showDefaultTab && <DefaultTabControl saved={defaultTab} />}
    </div>
  );
}
