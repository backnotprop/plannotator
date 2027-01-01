import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { RowActsContext, type RowActs } from './rowActs';
import { ContextMenu } from '@base-ui/react/context-menu';
import { Menu } from '@base-ui/react/menu';
import type { InboxListGroupId, InboxListRow } from '@plannotator/core/inbox-types';
import { focusAfterSwap, SnoozeTimes, type SnoozeView } from '@plannotator/ui/components/inbox-thread/SnoozeMenu';
import { Icon, type IconName } from '../icons';
import { rowMenuActions, type RowMenuAction } from '../rowMenu';
import { DONE_ITEMS, doneActionOf } from '../doneMenu';
import { PRIORITY_ITEMS } from '../priority';
import { useThreadTags } from '../threadTags';
import { AddTagItem, AddTagList } from './AddTagMenu';
import { MoveToInboxItem, MoveToInboxList } from '../inboxes/MoveToInbox';
import { useContextMenuTrigger } from './useContextMenuTrigger';
import { OpenBesideItem } from '../panes/OpenBesideItem';
import { SuperMenuItems } from '../super/SuperMenuItems';
import { BulkItems, WorkItems, runBulk } from './PickBar';
import { BulkTagList } from './BulkTags';
import type { MenuPicks } from './useListPicks';
import { bulkTargets } from '../rowPicks';
import { formatCount } from '@plannotator/core/inbox-format';
import { MentionMenuItem } from './MentionMenuItem';
import { hideKeysWords } from '../pulls/hiddenPulls';
import { useThreadRowDrag } from './useThreadRowDrag';
import type { BandMenuAction } from '../markAllRead';
import { ListDrops, RowDragHelp, THREAD_DRAG_HELP_ID, useRowsDraggable } from './listDrops';
import { canRenameThread } from '../data/actions/renameThread';
import { startThreadRename } from '../thread/threadRename';
import { focusRow, inList, listRowOrder } from '../listRows';
export { useRowDragA11y } from './listDrops';

export interface ThreadRowMenuProps {
  className: string;
  /** Finds a listed row by its thread id (the menu is one for the whole list). */
  rowOf: (threadId: string) => InboxListRow | null;
  /** The group a listed row sits in on screen (a held list can draw a row where its state no longer puts it). */
  sectionOf?: (threadId: string) => InboxListGroupId | null;
  /** Mark read and Mark unread are offered (the list has the row's hover action). */
  canMarkRead: boolean;
  /** Snooze the row until a moment (approval "inbox-snooze"). Absent (an older Inbox keeps no snoozes): no item. */
  onSnooze?: (row: InboxListRow, until: string) => void;
  /** Whether this row can be snoozed (a linked machine on an older Inbox keeps no snoozes). Absent: every row can. */
  snoozesOf?: (row: InboxListRow) => boolean;
  /** H on a row (InboxList.tsx): each new request opens that row's menu at its Snooze times. */
  snoozeRequest?: { id: string; n: number } | null;
  /** The machine that must update before this row can be snoozed: Snooze stays, and says so. */
  snoozeBlockedOf?: (row: InboxListRow) => { name: string } | null;
  onSnoozeBlocked?: (row: InboxListRow) => void;
  /**
   * Whether a thread is pinned to the sidebar (approval "inbox-pinned-threads"): Pin thread or Unpin
   * thread leads the menu, in its own group. Absent (an older Inbox keeps no pins), or null for a row whose machine
   * takes no star from this one: no item.
   */
  pinnedOf?: (row: InboxListRow) => boolean | null;
  /** Whether a row's machine takes its Priority item from this one. Absent: every row. */
  prioritizesOf?: (row: InboxListRow) => boolean;
  /** A Mark read resolves false when its set-aside warning was cancelled (App.tsx `rowAction`; a drop on Quiet reads it). */
  onAction: (row: InboxListRow, action: RowMenuAction) => unknown;
  /** The row whose menu is open (its muted background), or null when it closes. */
  onTarget: (threadId: string | null) => void;
  /** No menu (the host gave no actions): the browser's own. */
  disabled?: boolean;
  /**
   * A thread is open, so the list holds still (held.ts): a row written from the menu stays in place, and
   * where focus goes when the thread closes is App's rule, not the menu's.
   */
  held: boolean;
  /** A phone: the menu (a held row's, or a right-click's) is a sheet from the bottom edge, the thread's name over it. */
  phone?: boolean;
  /**
   * Picking rows (rowPicks.ts): Select leads every row's menu, and a picked row's menu is the picks' own (Done,
   * Snooze, then the bar's ⋯ items), acting on every picked row. Absent: neither.
   */
  picks?: MenuPicks;
  /**
   * The group bands' menu (markAllRead.ts): a right-click, a held finger or the menu key on a band opens Mark all as
   * read and Archive all for that band's threads, each where it has something to take. A band with neither, or none
   * of this (absent): the browser's own menu, and its click is the band's toggle as ever.
   */
  bands?: BandMenu;
  children: ReactNode;
}

export interface BandMenu {
  /** The items the band offers now, in order; none: no menu. */
  actionsOf: (sectionId: string) => readonly BandMenuAction[];
  /** The band's words (the sheet's title and the menu's name). */
  labelOf: (sectionId: string) => string;
  /** What a write changes on the band (its threads' ids): once it differs, the write has landed. */
  stateOf: (sectionId: string) => string;
  onAction: (sectionId: string, action: BandMenuAction) => void;
}

const BAND_LABELS: Record<BandMenuAction, { label: string; icon: IconName }> = {
  read: { label: 'Mark all as read', icon: 'mailOpen' },
  archive: { label: 'Archive all', icon: 'archive' },
};

/** A band's id in the menu (a thread's is its own `msg_…` id). */
const BAND = 'band:';
export const bandMenuId = (sectionId: string) => `${BAND}${sectionId}`;
const bandOf = (id: string | null): string | null => (id?.startsWith(BAND) ? id.slice(BAND.length) : null);

const LABELS: Record<RowMenuAction, { label: string; icon: IconName; iconClass?: string }> = {
  pin: { label: 'Star thread', icon: 'star' },
  unpin: { label: 'Unstar thread', icon: 'star', iconClass: 'ib-star-on' },
  ...PRIORITY_ITEMS,
  rename: { label: 'Rename thread…', icon: 'pen' },
  'copy-thread': { label: 'Copy thread', icon: 'stack' },
  'copy-link': { label: 'Copy link', icon: 'link' },
  'copy-id': { label: 'Copy thread ID', icon: 'hash' },
  snooze: { label: 'Snooze', icon: 'clock' },
  unsnooze: { label: 'Unsnooze', icon: 'inbox' },
  read: { label: 'Mark read', icon: 'mailOpen' },
  'mark-unread': { label: 'Mark unread', icon: 'envelope' },
  'hide-pulls': { label: 'Hide pull request', icon: 'eyeOff' },
  ...DONE_ITEMS,
  archive: { label: 'Archive', icon: 'archive' },
  unarchive: { label: 'Unarchive', icon: 'archive' },
};

/** The row a `contextmenu` event names: a wide or three-line row (its wrapper, `data-row`), or a phone's row. */
function rowElementOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const wrapper = target.closest<HTMLElement>('[data-row]');
  if (wrapper) return wrapper.querySelector<HTMLElement>('[data-thread-id]');
  return target.closest<HTMLElement>('.ib-mrow[data-thread-id]');
}

/** A group's band (its header, the group's toggle) a `contextmenu` event lands on. */
function bandElementOf(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const band = target.closest<HTMLElement>('button.ib-band');
  return band?.parentElement?.matches('.ib-group[data-section-id]') ? band : null;
}

/**
 * The thread rows' right-click menu: one menu for the whole list (its body is
 * the trigger), aimed at the row the right-click (or the platform's
 * context-menu key, or Shift+F10, on a focused row) lands on. Pin thread (or
 * Unpin thread), Add to Priority (Remove from Priority on one in it) and Add tag (its tags swap in place; in a tag's list, Remove from <tag> too) in their own group, then Copy thread, Copy link, Copy thread ID, then Snooze
 * (the menu swaps in place for its times), Mark read (or Mark unread), Done (or Not done) and Archive where they apply.
 * Anywhere else in the list the browser's own menu shows. Opening it never
 * opens the thread or moves the selection. Escape, Tab and an item put focus
 * on the row (wherever focus was before the right-click); a write that takes
 * the row off screen puts it on the row now in its slot. On a touch screen a finger held on a row opens it
 * (`useContextMenuTrigger`'s `longPress`): a sheet from the bottom edge on a phone, the menu under the row elsewhere.
 * The look is the project menu's (`.ib-pm`); the trigger's rules are
 * `useContextMenuTrigger`'s, shared with the Board's card menu.
 */
export const ThreadRowMenu = forwardRef<HTMLDivElement, ThreadRowMenuProps>(function ThreadRowMenu(props, ref) {
  const body = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => body.current!, []);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPortal(body.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  /** A row's own button now (it may have been drawn again while the menu was open). */
  const buttonFor = (id: string): HTMLElement | null => {
    const band = bandOf(id);
    if (band !== null) return body.current?.querySelector<HTMLElement>(`.ib-group[data-section-id="${CSS.escape(band)}"] > button.ib-band`) ?? null;
    return body.current?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(id)}"]`) ?? null;
  };
  const bandOrder = () => [...(body.current?.querySelectorAll('.ib-group[data-section-id] > button.ib-band') ?? [])].map((el) => bandMenuId(el.parentElement!.getAttribute('data-section-id')!));
  const firstBand = () => body.current?.querySelector<HTMLElement>('button.ib-band') ?? null;
  const bands = props.bands;
  const menu = useContextMenuTrigger({
    // A row, else (with `bands`) a group's band.
    itemOf: (target) => rowElementOf(target) ?? (bands ? bandElementOf(target) : null),
    idOf: (button) => button.getAttribute('data-thread-id') ?? (button.matches('button.ib-band') ? bandMenuId(button.parentElement!.getAttribute('data-section-id')!) : null),
    has: (id) => {
      const band = bandOf(id);
      // A scheduled New message (Send later) is no thread yet: no thread actions; its page has Send now, Edit, Cancel.
      return band !== null ? (bands?.actionsOf(band).length ?? 0) > 0 : !!props.rowOf(id) && !props.rowOf(id)!.later;
    },
    buttonFor,
    listed: (id) => (bandOf(id) !== null ? buttonFor(id) !== null : inList(body.current, id)),
    focusItem: (id) => {
      if (bandOf(id) !== null) buttonFor(id)?.focus({ preventScroll: true });
      else if (body.current) focusRow(body.current, id);
    },
    // A row that left the rows on screen: the row now in its slot, else the first band. A band that left: the band now
    // in its slot.
    slotOf: (id) => ({ order: bandOf(id) !== null ? bandOrder() : listRowOrder(body.current), fallback: firstBand }),
    // What a write (Mark read, Mark unread, Done, Archive, Remove from) changes on a row: once it differs, the write has landed.
    stateOf: (id) => {
      const band = bandOf(id);
      if (band !== null) return bands?.stateOf(band) ?? '';
      const row = props.rowOf(id);
      return row ? `${row.section}|${row.unread}|${row.read_at ?? ''}|${row.resolved_at ?? ''}|${row.done?.at ?? ''}|${row.snoozed?.until ?? ''}|${row.ranked ? 'r' : ''}|${row.tags?.join(',') ?? ''}` : '';
    },
    disabled: props.disabled,
    held: props.held,
    onTarget: props.onTarget,
    longPress: true,
  });
  // A band's menu, or a row's.
  const bandTarget = bandOf(menu.targetId);
  const bandActions = bandTarget !== null && bands ? bands.actionsOf(bandTarget) : [];
  const target = menu.targetId && bandTarget === null ? props.rowOf(menu.targetId) : null;
  // A row pressed with a mouse and moved is dragged (threadDrag.ts): into the reply box, a mention; to the list's top or
  // bottom edge or held on another row, the places ListDrops draws while it is carried.
  const draggable = useRowsDraggable();
  const dragOff = props.disabled === true || props.phone === true || !draggable;
  const pressRow = useThreadRowDrag({ body, rowOf: props.rowOf, picks: props.picks, off: dragOff });
  const actions = target ? rowMenuActions(target, props.canMarkRead, props.pinnedOf ? props.pinnedOf(target) : null, props.sectionOf?.(target.thread_id) ?? null, props.onSnooze !== undefined && ((props.snoozesOf?.(target) ?? true) || !!props.snoozeBlockedOf?.(target)), props.prioritizesOf?.(target) ?? true) : [];
  const snoozeBlocked = target ? (props.snoozeBlockedOf?.(target) ?? null) : null;
  // A picked row: the menu is the picks' (acting on every picked row).
  const picked = target && props.picks?.has(target.thread_id) ? props.picks : null;
  const pickedDone = picked ? doneActionOf(picked.act.rows) : null;
  const pinning = actions.filter((a) => a === 'pin' || a === 'unpin' || a === 'priority-add' || a === 'priority-remove');
  const copies = actions.filter((a) => a === 'copy-thread' || a === 'copy-link' || a === 'copy-id');
  const writes = actions.filter((a) => a === 'snooze' || a === 'unsnooze' || a === 'read' || a === 'mark-unread' || a === 'hide-pulls' || a === 'done' || a === 'not-done' || a === 'archive' || a === 'unarchive');
  // Snooze swaps the menu in place for its times (approval "inbox-snooze"), and Add tag for its tags; the next menu
  // opens as the menu again.
  const [snoozeView, setSnoozeView] = useState<SnoozeView | null>(null);
  const shownView = target ? snoozeView : null;
  const [tagView, setTagView] = useState(false);
  const [moveView, setMoveView] = useState(false);
  const shownTags = !!target && tagView;
  useLayoutEffect(() => {
    if (menu.open) return;
    setSnoozeView(null);
    setTagView(false);
    setMoveView(false);
  }, [menu.open]);
  // Back from a swapped-in list: focus goes to the item that opened it, not to the item now at its old index.
  const backed = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (shownView !== null || shownTags || moveView || !backed.current) return;
    const item = backed.current;
    backed.current = null;
    return focusAfterSwap(() => document.querySelector<HTMLElement>(`[data-row-menu="${target?.thread_id ?? ''}"] ${item}`));
  }, [shownView, shownTags, moveView, target?.thread_id]);
  const tags = useThreadTags();
  // In a tag's list (approval "inbox-thread-tags"), a row in it offers Remove from <tag>.
  const listed = tags?.listed ?? null;
  const removable = target && listed && tags?.tagsOf(target.thread_id).includes(listed.id) ? listed : null;
  // H: the row's menu, opened as Shift+F10 opens it (a `contextmenu` at the row), straight at the times.
  // Only a new request opens it, and the times show only when the menu took the `contextmenu` (Base UI cancels the
  // one it opens on): a row the trigger refuses leaves the next right-click at the menu.
  const request = props.snoozeRequest;
  const seenRequest = useRef(request?.n ?? 0);
  /** The row's menu opened at its Snooze times, at a point (H: under the row's start; a hover's clock: under the clock). */
  const openTimes = (id: string, at?: { x: number; y: number }, times = true) => {
    const button = buttonFor(id);
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const point = at ?? { x: rect.left + 24, y: rect.bottom };
    const opened = !button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: point.x, clientY: point.y }));
    if (opened && times) setSnoozeView('times');
  };
  useEffect(() => {
    if (!request || request.n === seenRequest.current) return;
    seenRequest.current = request.n;
    openTimes(request.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.id, request?.n]);
  // The rows' hover actions (rowActs.ts): what this menu offers a row, its Done or Not done, and its Snooze times.
  const latestActs = useRef({ props, follow: menu.follow, openTimes });
  useLayoutEffect(() => {
    latestActs.current = { props, follow: menu.follow, openTimes };
  });
  const rowActs = useMemo<RowActs>(
    () => ({
      offers: (row) => {
        const p = latestActs.current.props;
        if (p.disabled) return { done: null, snooze: false };
        const canSnooze = p.onSnooze !== undefined && ((p.snoozesOf?.(row) ?? true) || !!p.snoozeBlockedOf?.(row));
        const offered = rowMenuActions(row, p.canMarkRead, null, p.sectionOf?.(row.thread_id) ?? null, canSnooze, false);
        return { done: offered.includes('done') ? 'done' : offered.includes('not-done') ? 'not-done' : null, snooze: offered.includes('snooze') };
      },
      done: (row, action) => {
        // The row leaves at once even beside an open thread (archiveLeave.ts), and no menu close puts focus back:
        // focus that fell with the button goes to the row in its slot.
        latestActs.current.follow(row.thread_id, true);
        latestActs.current.props.onAction(row, action);
      },
      snooze: (row, from) => {
        // A row whose machine must update first: the menu itself, whose Snooze says so (as a right-click shows it).
        const rect = from.getBoundingClientRect();
        latestActs.current.openTimes(row.thread_id, { x: rect.left, y: rect.bottom + 4 }, !latestActs.current.props.snoozeBlockedOf?.(row));
      },
    }),
    [],
  );
  // Hide pull request names how many (and "merge request" on GitLab).
  const labelOf = (action: RowMenuAction) => (action === 'hide-pulls' && target ? hideKeysWords(target.hide_pulls ?? []) : LABELS[action].label);
  const item = (action: RowMenuAction) =>
    action === 'snooze' && snoozeBlocked ? (
      <Menu.Item key={action} className="ib-pmi" label={`Snooze: update ${snoozeBlocked.name} first`} data-row-action="snooze" data-snooze-blocked="" onClick={() => target && props.onSnoozeBlocked?.(target)}>
        <Icon name="clock" size={15} />
        {LABELS.snooze.label}
        <span className="ib-zsub ib-zneeds">Update {snoozeBlocked.name}</span>
      </Menu.Item>
    ) : action === 'snooze' ? (
      <Menu.Item key={action} className="ib-pmi" label={LABELS.snooze.label} closeOnClick={false} data-row-action="snooze" onClick={() => setSnoozeView('times')}>
        <Icon name="clock" size={15} />
        {LABELS.snooze.label}
        <span className="ib-zsub">
          <Icon name="chevR" size={13} />
        </span>
      </Menu.Item>
    ) : (
      <Menu.Item
        key={action}
        className="ib-pmi"
        label={labelOf(action)}
        data-row-action={action}
        onClick={() => {
          if (!target) return;
          // With a thread open the row stays in place: nothing to follow (`held`). A pin never moves a row; a
          // thread in or out of Priority can even then (that view sorts again).
          if (action === 'priority-add' || action === 'priority-remove') menu.follow(target.thread_id, true);
          // Rename…: the thread opens with its bar's title a field, which takes focus (thread/ThreadNameField.tsx);
          // the menu's close leaves that focus to the field (as the thread's ⋯ menu does), never back on the row.
          else if (action === 'rename') {
            menu.keepFocus();
            startThreadRename(target.thread_id);
          }
          else if (action !== 'copy-thread' && action !== 'copy-link' && action !== 'copy-id' && action !== 'pin' && action !== 'unpin') menu.follow(target.thread_id);
          props.onAction(target, action);
        }}
      >
        <Icon name={LABELS[action].icon} size={15} className={LABELS[action].iconClass} />
        {labelOf(action)}
      </Menu.Item>
    );
  return (
    <ContextMenu.Root {...menu.root}>
      {/* Buttons and the empty list's link keep the platform's own long-press callout (the hook's `style`). */}
      <ContextMenu.Trigger ref={body} className={props.className} {...menu.trigger} onPointerDown={(event) => {
          menu.trigger.onPointerDown?.(event);
          pressRow(event);
        }}>
        <RowActsContext.Provider value={rowActs}>
          <RowDragHelp.Provider value={dragOff ? null : THREAD_DRAG_HELP_ID}>{props.children}</RowDragHelp.Provider>
        </RowActsContext.Provider>
      </ContextMenu.Trigger>
      <ListDrops body={body} rowOf={props.rowOf} sectionOf={props.sectionOf} canMarkRead={props.canMarkRead} onAction={props.onAction} picks={props.picks} follow={menu.follow} off={dragOff} />
      <ContextMenu.Portal container={portal ?? undefined}>
        {props.phone && <ContextMenu.Backdrop className="ib-pm-scrim" />}
        <ContextMenu.Positioner className="ib-pm-pos" data-phone={props.phone ? '' : undefined}>
          <ContextMenu.Popup
            className="ib-pm"
            aria-label={bandTarget !== null ? (bands?.labelOf(bandTarget) ?? 'Group') : picked ? pickedTitle(picked.act.rows.length) : (target?.subject ?? 'Thread')}
            data-row-menu={target?.thread_id}
            data-band-menu={bandTarget ?? undefined}
            data-picked-menu={picked ? '' : undefined}
            {...menu.popup}
          >
            {/* The popup is named already (aria-label): the title is for the eye only, on a phone's sheet (the thread's ⋯ sheet's). */}
            {bandTarget !== null && bands && (
              <>
                <div className="ib-pm-title" dir="auto" aria-hidden="true">
                  {bands.labelOf(bandTarget)}
                </div>
                {bandActions.map((action) => (
                  <Menu.Item
                    key={action}
                    className="ib-pmi"
                    label={BAND_LABELS[action].label}
                    data-band-action={action}
                    onClick={() => {
                      // The band may leave once its threads settle elsewhere: focus that fell to the page goes to the band in its slot.
                      menu.follow(bandMenuId(bandTarget));
                      bands.onAction(bandTarget, action);
                    }}
                  >
                    <Icon name={BAND_LABELS[action].icon} size={15} />
                    {BAND_LABELS[action].label}
                  </Menu.Item>
                ))}
              </>
            )}
            {target && (
              <div className="ib-pm-title" dir="auto" aria-hidden="true">
                {picked ? pickedTitle(picked.act.rows.length) : (target.subject ?? '(no subject)')}
              </div>
            )}
            {target && moveView ? (
              <MoveToInboxList
                rows={picked ? picked.act.rows : [target]}
                onBack={() => {
                  backed.current = '[data-move-inbox-item]';
                  setMoveView(false);
                }}
                onMoving={picked ? picked.act.onGone : () => menu.follow(target.thread_id)}
              />
            ) : picked ? (
              shownView ? (
                <SnoozeTimes view={shownView} onView={setSnoozeView} onBack={() => setSnoozeView(null)} onPick={(until) => runBulk(picked.act, 'snooze', until)} onClose={menu.close} />
              ) : shownTags ? (
                <BulkTagList threadIds={picked.act.rows.map((row) => row.thread_id)} onBack={() => setTagView(false)} />
              ) : (
                <>
                  <WorkItems act={picked.act} anchor={() => (target ? body.current?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(target.thread_id)}"]`) ?? null : null)} />
                  {pickedDone && (
                    <Menu.Item className="ib-pmi" label={DONE_ITEMS[pickedDone].label} data-bulk-action={pickedDone} onClick={() => runBulk(picked.act, pickedDone)}>
                      <Icon name={DONE_ITEMS[pickedDone].icon} size={15} />
                      {DONE_ITEMS[pickedDone].label}
                    </Menu.Item>
                  )}
                  {picked.act.snoozes && bulkTargets(picked.act.rows, 'snooze', picked.act.rules).length > 0 && (
                    <Menu.Item className="ib-pmi" label="Snooze" closeOnClick={false} data-bulk-action="snooze" onClick={() => setSnoozeView('times')}>
                      <Icon name="clock" size={15} />
                      Snooze
                      <span className="ib-zsub">
                        <Icon name="chevR" size={13} />
                      </span>
                    </Menu.Item>
                  )}
                  <Menu.Separator className="ib-pm-sep" />
                  <BulkItems act={picked.act} onTags={() => setTagView(true)} onMove={() => setMoveView(true)} />
                </>
              )
            ) : shownView && target ? (
              <SnoozeTimes
                view={shownView}
                onView={setSnoozeView}
                onBack={() => {
                  backed.current = '[data-row-action="snooze"]';
                  setSnoozeView(null);
                }}
                onPick={(until) => {
                  // A snooze moves its row even while a thread is open (App.tsx `moveSnoozedRow`): focus follows it.
                  menu.follow(target.thread_id, true);
                  props.onSnooze?.(target, until);
                }}
                onClose={menu.close}
              />
            ) : shownTags && target ? (
              <AddTagList
                threadId={target.thread_id}
                onBack={() => {
                  backed.current = '[data-add-tag-item]';
                  setTagView(false);
                }}
              />
            ) : (
              <>
                {target && <OpenBesideItem threadId={target.thread_id} />}
                {/* A super thread's row: its settings and Pause (super/SuperMenuItems.tsx); nothing while the switch is off. */}
                {target && <SuperMenuItems row={target} />}
                {/* Select first, alone (approval "inbox-multi-select", 1B): picking starts with this row picked. */}
                {target && props.picks?.takes(target.thread_id) && (
                  <>
                    <Menu.Item className="ib-pmi" label="Select" data-row-action="select" onClick={() => props.picks!.start(target.thread_id)}>
                      <Icon name="todoOpen" size={15} />
                      Select
                    </Menu.Item>
                    <Menu.Separator className="ib-pm-sep" />
                  </>
                )}
                {target?.combining && props.picks?.stopCombine && (
                  <>
                    <Menu.Item className="ib-pmi" label="Stop combining" data-row-action="stop-combine" onClick={() => props.picks!.stopCombine!(target.thread_id)}>
                      <Icon name="xCircle" size={15} />
                      Stop combining
                    </Menu.Item>
                    <Menu.Separator className="ib-pm-sep" />
                  </>
                )}
                {/* Pin thread first, then its Priority item, then Add tag (and Remove from, in a tag's list), in their own group. */}
                {pinning.map(item)}
                {/* Until the person uses tags, only the thread's ⋯ offers Add tag (threadTags.ts `tagsUsed`). */}
                {target && !tags?.unused && <AddTagItem threadId={target.thread_id} onOpen={() => setTagView(true)} />}
                {target && <MoveToInboxItem rows={[target]} onOpen={() => setMoveView(true)} />}
                {removable && target && (
                  <Menu.Item className="ib-pmi" label={`Remove from ${removable.name}`} onClick={() => {
                      // Out of the tag's list: focus goes to the row now in its slot.
                      menu.follow(target.thread_id);
                      tags?.set(target.thread_id, removable, false);
                    }} data-tag-remove={removable.id}>
                    <Icon name="minus" size={15} />
                    <span className="ib-tagm-l" dir="auto">
                      Remove from {removable.name}
                    </span>
                  </Menu.Item>
                )}
                {(pinning.length > 0 || (target && !tags?.unused && tags?.can(target.thread_id))) && <Menu.Separator className="ib-pm-sep" />}
                {/* Mention in reply (approval "inbox-drag-threads"): first in the group on a phone's sheet, last on a computer. */}
                {props.phone && target && <MentionMenuItem rows={[target]} phone />}
                {/* Rename… leads the copies, as in the thread's ⋯ (CopyMenus.tsx), where the thread's machine takes it. */}
                {target && canRenameThread(target.thread_id) && item('rename')}
                {copies.map(item)}
                {!props.phone && target && <MentionMenuItem rows={[target]} phone={false} />}
                {writes.length > 0 && <Menu.Separator className="ib-pm-sep" />}
                {writes.map(item)}
              </>
            )}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
});

/** A picked row's menu title: "3 selected threads". */
const pickedTitle = (n: number) => `${formatCount(n)} selected ${n === 1 ? 'thread' : 'threads'}`;
