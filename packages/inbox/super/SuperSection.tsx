/**
 * The sidebar's Super threads group (the owner's pick, "sidebar A": "Sidebar is VIP space"), below Agents. Folded by
 * default to one line: its name, how many super threads have something new, and "+" (New super thread). Opened, it
 * lists them in place: mark, name, and the count of their rows not seen. One press on a super thread shows only its
 * threads in the main list (the list filter's own mechanics, `ListFilter.supers`); a second press shows every thread.
 *
 * The counts come from the window's rows (one pass per list change, `superRowStats`). The records are read only once
 * the group is opened (the server's read can take seconds). Off (the switch): nothing draws, reads or listens.
 */
import { useId, useMemo, useSyncExternalStore } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { formatCount } from '@plannotator/core/inbox-format';
import { storage } from '@plannotator/ui/utils/storage';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { useListFilter } from '../listFilter';
import { recordApp, SuperMark, superRowStats, todayStart, type SuperRowStats } from './rowLook';
import { useSuperOn } from './superOn';
import { useSuperThreads } from './superStore';
import { openSuperDialog } from './dialogState';
import { lastCheckSays } from './githubWords';

export const SUPER_OPEN_COOKIE = 'plannotator-inbox-super-open';
const foldListeners = new Set<() => void>();
const readOpen = () => storage.getItem(SUPER_OPEN_COOKIE) === '1';
const subscribeFold = (listener: () => void) => {
  foldListeners.add(listener);
  return () => void foldListeners.delete(listener);
};
/** Open or fold the group in every sidebar on the page (docked, peek, phone sheet), remembered per browser. */
export function setSuperGroupOpen(open: boolean): void {
  if (open) storage.setItem(SUPER_OPEN_COOKIE, '1');
  else storage.removeItem(SUPER_OPEN_COOKIE);
  for (const listener of [...foldListeners]) listener();
}

type Pick = (run: () => void) => () => void;

/** `toInbox`: the sidebar's way back to the Inbox list, when another page shows (the filter is the list's). */
type Props = { rows: readonly InboxListRow[]; pick: Pick; phone: boolean; toInbox?: () => void };

export function SuperSection(props: Props) {
  const on = useSuperOn();
  return on ? <SuperSectionOn {...props} /> : null;
}

function SuperSectionOn({ rows, pick, phone, toInbox }: Props) {
  const id = useId();
  const open = useSyncExternalStore(subscribeFold, readOpen, () => false);
  // One pass over the rows per list change; today's midnight is read with them.
  const stats = useMemo(() => superRowStats(rows, todayStart()), [rows]);
  const { records, counts, github } = useSuperThreads(open);
  const [filter, setFilter] = useListFilter();
  const shown = filter.supers ?? [];
  const list: SuperRowStats[] = useMemo(() => {
    if (!records) return [...stats.values()];
    return records.map((r) => {
      const { toolkit, name } = recordApp(r);
      const s = stats.get(r.id) ?? { id: r.id, name: r.name, source: r.triggers?.[0]?.kind, ...(r.icon ? { icon: r.icon } : {}), unread: 0, today: 0 };
      return toolkit && !s.toolkit ? { ...s, toolkit, toolkit_name: name } : s;
    });
  }, [records, stats]);
  const fresh = [...stats.values()].filter((s) => s.unread > 0).length;
  const toggle = (superId: string) => {
    setFilter({ ...filter, supers: shown.length === 1 && shown[0] === superId ? [] : [superId] });
    toInbox?.();
  };
  return (
    <div className="ib-sheet-sec sp-sec" data-sheet-section="super" data-super-section="" data-closed={open ? undefined : ''}>
      <div className="ib-secrow">
        <button type="button" id={`${id}-h`} className="ib-side-sec" aria-expanded={open} aria-controls={`${id}-b`} data-sidebar-section="super" onClick={() => setSuperGroupOpen(!open)}>
          <Icon name="superThreads" />
          <span className="ib-side-sec-l">Super threads</span>
          <span className="ib-side-sec-tail">
            {fresh > 0 && (
              <span className="ib-n sp-new" data-super-new={fresh}>
                {formatCount(fresh)} new
              </span>
            )}
            <Icon name="chevR" className="ib-side-sec-chev" />
          </span>
        </button>
        <Tip content="New super thread">
          <button type="button" className="ib-proj-sort sp-add" aria-label="New super thread" data-super-add="" onClick={pick(() => openSuperDialog({ kind: 'new' }))}>
            <Icon name="plus" />
          </button>
        </Tip>
      </div>
      <div className="ib-tags sp-list" id={`${id}-b`} role="group" aria-labelledby={`${id}-h`} data-closed={open ? undefined : ''}>
        {open &&
          list.map((s) => {
            const current = shown.includes(s.id);
            // Its last check of GitHub failed: a small mark, what went wrong in its Tip (and its accessible name).
            const failed = lastCheckSays(counts[s.id]?.last_error_code, github);
            return (
              <button
                key={s.id}
                type="button"
                className={`ib-proj${s.unread === 0 ? ' ib-proj-quiet' : ''}${current ? ' ib-on' : ''}`}
                aria-current={current ? 'page' : undefined}
                aria-pressed={current}
                onClick={pick(() => toggle(s.id))}
                data-super-row={s.id}
              >
                <span className="sp-side-mk" aria-hidden="true">
                  <SuperMark source={s.source} icon={s.icon} toolkit={s.toolkit} name={s.toolkit_name} size={phone ? 18 : 15} />
                </span>
                <span className="ib-name" dir="auto">
                  {s.name}
                </span>
                {failed && (
                  <Tip content={failed.words}>
                    <span className="sp-side-warn" role="img" aria-label={failed.words} data-super-row-failed={counts[s.id]?.last_error_code ?? ''}>
                      <Icon name={failed.action === null ? 'clock' : 'warn'} size={13} />
                    </span>
                  </Tip>
                )}
                {s.unread > 0 && (
                  <span className="ib-n">
                    {formatCount(s.unread)}
                    <span className="ib-sr"> new</span>
                  </span>
                )}
              </button>
            );
          })}
      </div>
    </div>
  );
}
