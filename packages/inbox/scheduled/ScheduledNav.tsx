import type { SettingsModel } from '../api';
import { Icon } from '../icons';
import { useScheduledOn } from './store';

/** The sidebar's "Routines" row, under Inbox beside Board, drawn only while the capability is on. */
export function ScheduledNav({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`ib-nav${on ? ' ib-on' : ''}`} onClick={onClick} aria-current={on ? 'page' : undefined} data-scheduled-nav="">
      <Icon name="scheduled" />
      Routines
    </button>
  );
}

/** Whether the Routines slot (and its Customize entry) draws: the row, or while Super threads are on, their group in its place. */
export function useRoutinesRow(settings: Pick<SettingsModel, 'scheduled_threads' | 'experimental'> | null, settingsFailed = false): boolean {
  const offered = useScheduledOn(settings, settingsFailed);
  return offered || settings?.experimental?.super?.on === true;
}
