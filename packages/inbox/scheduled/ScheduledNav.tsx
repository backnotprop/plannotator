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

/**
 * Whether the Routines page is reached from the sidebar: the Routines row while Super threads are off, else the
 * group's "All routines" (super/SuperSection.tsx). The group itself draws while Super threads are on (sidebarItems.ts).
 */
export function useRoutinesRow(settings: Pick<SettingsModel, 'scheduled_threads'> | null, settingsFailed = false): boolean {
  return useScheduledOn(settings, settingsFailed);
}
