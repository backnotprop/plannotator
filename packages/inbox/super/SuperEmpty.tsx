/**
 * The list shows one super thread (its sidebar row pressed, `ListFilter.supers`) and it has brought nothing yet (an app
 * thread just made, a quiet GitHub one): in place of "No threads match", what is true ("Nothing from <name> yet") and
 * its Settings, the one way into them while it has no thread to carry its top line or a row's ⋯. Only while the
 * switch is on, and only when that super thread is the filter's only pick (with other picks, "No threads match" stays).
 */
import { pickCount, routineOfSuperPick, useListFilter } from '../listFilter';
import { useSuperOn } from './superOn';
import { openSuperDialog } from './dialogState';
import { useSuperRecord } from './superStore';
import { SUPER_WORDS as W } from './words';
import { useScheduled } from '../scheduled/store';
import { openRoutine } from './RoutineSettingsItem';

/** The super thread the list's filter shows alone, else null; a routine only while it is known. */
export function useLoneSuper(): string | null {
  const on = useSuperOn();
  const [filter] = useListFilter();
  const routines = useScheduled().rows;
  const supers = filter.supers ?? [];
  const lone = on && supers.length === 1 && pickCount(filter) === 1 ? supers[0]! : null;
  const routineId = lone === null ? null : routineOfSuperPick(lone);
  return routineId !== null && !routines?.some((r) => r.id === routineId) ? null : lone;
}

export function SuperEmpty({ id: pick }: { id: string }) {
  // A routine of the group (SuperSection.tsx) that has not run yet: its name, and its own editor.
  const routineId = routineOfSuperPick(pick);
  const routine = useScheduled().rows?.find((r) => r.id === routineId);
  const id = routineId ?? pick;
  const record = useSuperRecord(routineId === null ? id : null, routineId === null);
  const name = routine?.name ?? record?.name ?? W.loading;
  return (
    <div className="ib-empty-list ib-lflt-empty" data-super-empty={id}>
      <b dir="auto">{W.nothingYet(name)}</b>
      <button type="button" className="ib-btn" aria-label={W.settingsOf(name)} onClick={() => (routineId !== null ? openRoutine(id) : openSuperDialog({ kind: 'edit', id, name }))} data-super-empty-settings="">
        {W.settings}
      </button>
    </div>
  );
}
