/**
 * The list shows one super thread (its sidebar row pressed, `ListFilter.supers`) and it has brought nothing yet (an app
 * thread just made, a quiet GitHub one): in place of "No threads match", what is true ("Nothing from <name> yet") and
 * its Settings, the one way into them while it has no thread to carry its top line or a row's ⋯. Only while the
 * switch is on, and only when that super thread is the filter's only pick (with other picks, "No threads match" stays).
 */
import { pickCount, useListFilter } from '../listFilter';
import { useSuperOn } from './superOn';
import { openSuperDialog } from './dialogState';
import { useSuperRecord } from './superStore';
import { SUPER_WORDS as W } from './words';

/** The super thread the list's filter shows alone, else null. */
export function useLoneSuper(): string | null {
  const on = useSuperOn();
  const [filter] = useListFilter();
  const supers = filter.supers ?? [];
  return on && supers.length === 1 && pickCount(filter) === 1 ? supers[0]! : null;
}

export function SuperEmpty({ id }: { id: string }) {
  const record = useSuperRecord(id, true);
  const name = record?.name ?? W.loading;
  return (
    <div className="ib-empty-list ib-lflt-empty" data-super-empty={id}>
      <b dir="auto">{W.nothingYet(name)}</b>
      <button type="button" className="ib-btn" aria-label={W.settingsOf(name)} onClick={() => openSuperDialog({ kind: 'edit', id, name })} data-super-empty-settings="">
        {W.settings}
      </button>
    </div>
  );
}
