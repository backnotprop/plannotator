/**
 * A super thread's row ⋯ (components/RowMenu.tsx): "<name> settings" (the dialog) and "Pause <name>" ("Turn on <name>"
 * when it is paused), in their own group. Only on a super thread's row, only while the switch is on. The sidebar's
 * super thread rows (SuperSection.tsx) offer the same two in their right-click menu, without the group's separator.
 */
import { Menu } from '@base-ui/react/menu';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { useSuperOn } from './superOn';
import { openSuperDialog } from './dialogState';
import { turnSuperThread, useSuperRecord } from './superStore';
import { SUPER_WORDS as W } from './words';

export function SuperMenuItems({ row }: { row: InboxListRow }) {
  const on = useSuperOn();
  return on && row.super ? <SuperItems id={row.super.id} name={row.super.name ?? W.loading} /> : null;
}

/** `open`: how Settings opens the dialog (the sidebar's closes a phone's sheet first). `sep`: the group's separator. */
export function SuperItems({ id, name, open = (run) => run(), sep = true }: { id: string; name: string; open?: (run: () => void) => void; sep?: boolean }) {
  // Opening the menu is a person's ask: the records are read now if they never were, for Pause or Turn on.
  const record = useSuperRecord(id, true);
  const paused = record?.enabled === false;
  return (
    <>
      <Menu.Item className="ib-pmi" label={W.settingsOf(name)} data-row-action="super-settings" onClick={() => open(() => openSuperDialog({ kind: 'edit', id, name }))}>
        <Icon name="settings" size={15} />
        {W.settingsOf(name)}
      </Menu.Item>
      <Menu.Item className="ib-pmi" label={paused ? W.turnOnOf(name) : W.pauseOf(name)} data-row-action={paused ? 'super-on' : 'super-pause'} onClick={() => void turnSuperThread(id, paused).catch(() => {})}>
        <Icon name={paused ? 'play' : 'pause'} size={15} />
        {paused ? W.turnOnOf(name) : W.pauseOf(name)}
      </Menu.Item>
      {sep && <Menu.Separator className="ib-pm-sep" />}
    </>
  );
}
