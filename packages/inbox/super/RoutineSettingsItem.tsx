/** A routine's row in the Super threads group (SuperSection.tsx): its right-click "<name> settings" opens the routine's own editor. */
import { Menu } from '@base-ui/react/menu';
import { writeRoute } from '../app/writeRoute';
import { Icon } from '../icons';
import { SUPER_WORDS as W } from './words';

export const openRoutine = (id: string) => writeRoute({ page: 'scheduled', project: null, thread: null, scheduled: id });

export function RoutineSettingsItem({ id, name, open }: { id: string; name: string; open: (run: () => void) => void }) {
  return (
    <Menu.Item className="ib-pmi" label={W.settingsOf(name)} data-row-action="routine-settings" onClick={() => open(() => openRoutine(id))}>
      <Icon name="settings" size={15} />
      {W.settingsOf(name)}
    </Menu.Item>
  );
}
