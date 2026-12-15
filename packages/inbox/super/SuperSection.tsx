/**
 * The sidebar's Super threads group (the owner's pick, "sidebar A": "Sidebar is VIP space"), in the Routines row's place
 * (Sidebar.tsx; Customize sidebar's Routines slot), its header a nav row. Folded by
 * default to one line: its name, how many super threads have something new, and "+" (New super thread). Opened, it
 * lists them in place: mark, name, and the count of their rows not seen. One press on a super thread shows only its
 * threads in the main list (the list filter's own mechanics, `ListFilter.supers`); a second press shows every thread.
 *
 * The counts come from the window's rows (one pass per list change, `superRowStats`). The records are read only once
 * the group is opened (the server's read can take seconds). Off (the switch): nothing draws, reads or listens.
 *
 * A right-click on a super thread (or a finger held on it), as a tag's: its Settings and Pause (SuperMenuItems.tsx),
 * so one with no thread yet (no top line, no row ⋯) has a way into them too. No new key: the platform's menu key.
 *
 * The person's routines (scheduled/store.ts, read as the list filter reads them) follow, each with the Routines mark:
 * a press shows only its thread, as a super thread's does; its right-click Settings opens the routine's own editor.
 * After them a quiet "All routines" opens the Routines page.
 */
import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { ContextMenu } from '@base-ui/react/context-menu';
import { useContextMenuTrigger } from '../components/useContextMenuTrigger';
import { SuperItems } from './SuperMenuItems';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { formatCount } from '@plannotator/core/inbox-format';
import { storage } from '@plannotator/ui/utils/storage';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { routineSuperPick, useListFilter } from '../listFilter';
import { recordApp, superRowStats, todayStart, type SuperRowStats } from './rowLook';
import { AppStack, stackMarks, stackSlots } from './AppStack';
import { useSuperOn } from './superOn';
import { useSuperThreads } from './superStore';
import { farOf, superComputerOf } from './SuperComputers';
import { openSuperDialog } from './dialogState';
import { lastCheckSays } from './githubWords';
import { SUPER_WORDS as W } from './words';
import { routineComputer, useScheduled } from '../scheduled/store';
import { RoutineSettingsItem } from './RoutineSettingsItem';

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
type Entry = SuperRowStats & { routine?: true; computer?: string | null };
/** The filter's pick for a row (`ListFilter.supers`). */
const pickOf = (s: Entry) => (s.routine ? routineSuperPick(s.id) : s.id);

/**
 * `toInbox`: the sidebar's way back to the Inbox list, when another page shows (the filter is the list's).
 * `onRoutines`: the Routines page (`#routines`, every routine in its table), while Routines are offered.
 */
type Props = { rows: readonly InboxListRow[]; pick: Pick; phone: boolean; toInbox?: () => void; onRoutines?: () => void };

export function SuperSection(props: Props) {
  const on = useSuperOn();
  return on ? <SuperSectionOn {...props} /> : null;
}

function SuperSectionOn({ rows, pick, phone, toInbox, onRoutines }: Props) {
  const id = useId();
  const open = useSyncExternalStore(subscribeFold, readOpen, () => false);
  // One pass over the rows per list change; today's midnight is read with them.
  const stats = useMemo(() => superRowStats(rows, todayStart()), [rows]);
  const { records, counts, github, computers } = useSuperThreads(open);
  // A linked computer's super thread names its computer (SuperComputers.tsx).
  const homes = useMemo(() => new Map(records?.map((r) => [r.id, superComputerOf(r.machine, computers)])), [records, computers]);
  const [filter, setFilter] = useListFilter();
  const shown = filter.supers ?? [];
  const list: SuperRowStats[] = useMemo(() => {
    if (!records) return [...stats.values()];
    return records.map((r) => {
      const { toolkit, name } = recordApp(r);
      const had = stats.get(r.id) ?? { id: r.id, name: r.name, source: r.triggers?.[0]?.kind, ...(r.icon ? { icon: r.icon } : {}), unread: 0, today: 0 };
      const s = toolkit && !had.toolkit ? { ...had, toolkit, toolkit_name: name } : had;
      // The apps it is focused on beside its source's, for the row's stack.
      const apps = (r.apps ?? []).filter((a) => a.toolkit !== s.toolkit);
      return apps.length > 0 ? { ...s, apps } : s;
    });
  }, [records, stats]);
  const scheduled = useScheduled();
  const routines = useMemo(() => {
    const unread = new Set(rows.flatMap((r) => (r.unread ? [r.thread_id] : [])));
    return (scheduled.rows ?? []).map((r): Entry => ({ id: r.id, name: r.name, unread: r.thread_id && unread.has(r.thread_id) ? 1 : 0, today: 0, routine: true, computer: routineComputer(scheduled, r) }));
  }, [scheduled, rows]);
  const all: Entry[] = [...list, ...routines];
  const paused = useMemo(() => new Set(records?.filter((r) => r.enabled === false).map((r) => r.id)), [records]);
  const fresh = [...stats.values(), ...routines].filter((s) => s.unread > 0).length;
  // Every row's icon slot is as wide as the group's widest stack, so the names share one left edge.
  const slots = Math.max(1, ...list.map((s) => stackSlots(1 + (s.apps?.length ?? 0), 'tile')));
  const toggle = (superId: string) => {
    setFilter({ ...filter, supers: shown.length === 1 && shown[0] === superId ? [] : [superId] });
    toInbox?.();
  };
  const body = useRef<HTMLDivElement>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPortal(body.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  const [aimed, setAimed] = useState<string | null>(null);
  const rowFor = (superId: string) => body.current?.querySelector<HTMLElement>(`[data-super-row="${CSS.escape(superId)}"]`) ?? null;
  const menu = useContextMenuTrigger({
    itemOf: (target) => (target instanceof Element ? target.closest<HTMLElement>('[data-super-row]') : null),
    idOf: (row) => row.getAttribute('data-super-row'),
    has: (superId) => all.some((s) => s.id === superId),
    buttonFor: rowFor,
    slotOf: () => ({ order: all.map((s) => s.id), fallback: () => document.getElementById(`${id}-h`) }),
    stateOf: (superId) => all.find((s) => s.id === superId)?.name ?? '',
    onTarget: setAimed,
    longPress: true,
  });
  const target = menu.targetId ? (all.find((s) => s.id === menu.targetId) ?? null) : null;
  // Settings: the dialog takes focus, so the menu's close moves none.
  const openSettings = (run: () => void) => {
    menu.keepFocus();
    pick(run)();
  };
  return (
    <div className="sp-sec" data-super-section="" data-closed={open ? undefined : ''}>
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
      <ContextMenu.Root {...menu.root}>
      <ContextMenu.Trigger ref={body} className="ib-tags sp-list" id={`${id}-b`} role="group" aria-labelledby={`${id}-h`} data-closed={open ? undefined : ''} {...menu.trigger}>
        {open &&
          all.map((s) => {
            const current = shown.includes(pickOf(s));
            // A super thread's own: paused, and its last check failed (a small mark, what went wrong in its Tip and accessible name).
            const off = !s.routine && paused.has(s.id);
            // A linked computer's own: its GitHub connection and its name (SuperComputers.tsx).
            const where = farOf(s.id, records, computers);
            const home = s.routine ? null : homes.get(s.id);
            const failed = s.routine ? null : lastCheckSays(counts[s.id]?.last_error_code, where ? where.github : github, s.toolkit ? (s.toolkit_name ?? s.toolkit) : null, where?.name ?? null);
            return (
              <button
                key={s.id}
                type="button"
                className={`ib-proj${s.unread === 0 || off ? ' ib-proj-quiet' : ''}${current ? ' ib-on' : ''}`}
                aria-current={current ? 'page' : undefined}
                aria-pressed={current}
                onClick={pick(() => toggle(pickOf(s)))}
                data-super-row={s.id}
                data-super-routine={s.routine ? '' : undefined}
                data-away={home?.away ? '' : undefined}
                data-menu={aimed === s.id ? '' : undefined}
              >
                <span className="sp-side-mk" aria-hidden="true" style={{ '--sp-side-n': slots } as CSSProperties}>
                  {s.routine ? (
                    <Icon name="scheduled" size={phone ? 18 : 15} />
                  ) : (
                    <AppStack marks={stackMarks({ key: 'source', source: s.source, icon: s.icon, toolkit: s.toolkit, name: s.toolkit_name ?? s.name }, s.apps ?? [])} kind="tile" />
                  )}
                </span>
                <span className="ib-name" dir="auto">
                  {s.name}
                  {(s.computer ?? home?.name) && <span className="st-dim-name"> · {s.computer ?? home?.name}</span>}
                  {home?.away && <span className="ib-sr">, {W.away}</span>}
                </span>
                {failed && (
                  <Tip content={failed.words}>
                    <span className="sp-side-warn" role="img" aria-label={failed.words} data-super-row-failed={counts[s.id]?.last_error_code ?? ''}>
                      <Icon name={failed.action === null ? 'clock' : 'warn'} size={13} />
                    </span>
                  </Tip>
                )}
                {off ? (
                  <span className="ib-n" data-super-paused="">
                    {W.paused}
                  </span>
                ) : s.unread > 0 && (
                  <span className="ib-n">
                    {formatCount(s.unread)}
                    <span className="ib-sr"> new</span>
                  </span>
                )}
              </button>
            );
          })}
      </ContextMenu.Trigger>
        {/* The whole table of routines, a quiet line after them (their runs, next times, every computer's). */}
        {open && routines.length > 0 && onRoutines && (
          <button type="button" className="ib-proj sp-all" onClick={onRoutines} data-super-all-routines="">
            <span className="sp-side-mk" aria-hidden="true" style={{ '--sp-side-n': slots } as CSSProperties} />
            <span className="ib-name">{W.allRoutines}</span>
          </button>
        )}
        {open && records && list.length === 0 && routines.length === 0 && <div className="ib-side-empty">{scheduled.offered || scheduled.on ? W.groupEmptyRoutines : W.groupEmpty}</div>}
        <ContextMenu.Portal container={portal ?? undefined}>
          {phone && <ContextMenu.Backdrop className="ib-pm-scrim" />}
          <ContextMenu.Positioner className="ib-pm-pos" data-phone={phone ? '' : undefined}>
            <ContextMenu.Popup className="ib-pm" aria-label={target?.name ?? W.loading} data-super-menu={target?.id} {...menu.popup}>
              {target && (target.routine ? <RoutineSettingsItem id={target.id} name={target.name} open={openSettings} /> : <SuperItems id={target.id} name={target.name} open={openSettings} sep={false} />)}
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </div>
  );
}
