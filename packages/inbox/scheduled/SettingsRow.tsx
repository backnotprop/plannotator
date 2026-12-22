import { Switch } from '../components/SoundRow';

/** Settings → Capabilities → Routines (CONTRACT.md section 3), after Checklist. */
export function ScheduledSettingsRow({ value, onToggle }: { value: { on: boolean }; onToggle: (next: boolean) => void }) {
  return (
    <div className="ib-prow" data-settings-scheduled="">
      <span className="ib-txt">
        <span className="ib-l" id="ib-scheduled-label">
          Routines
        </span>
        <span className="ib-desc">
          An agent runs a saved prompt on the schedule you pick, on this computer, while the Inbox is running. Each run replies in the routine's own thread.
        </span>
      </span>
      <span className="ib-ctl">
        <Switch on={value.on} labelledBy="ib-scheduled-label" onClick={() => onToggle(!value.on)} />
      </span>
    </div>
  );
}
