/**
 * The views' row (listViewSwitch.ts; approval "inbox-list-filters-always", 2026-12-18): quiet words directly above the
 * list, in line with the rows' left edge. All (every thread, lit while no view is on), a hairline, then Priority, Recent,
 * Not seen and Done, and Last sent only while it is on (picked from the funnel's menu). No number is drawn:
 * a view's tooltip (Tip) says what it keeps and how many, and its name keeps the exact count for a screen reader. The
 * one on has full ink and its bold; pressing it again refreshes the list, and All gives back every thread. Names keep room for their
 * bold, so nothing moves on a pick. Hidden by the menu's "Filter row" and while picking rows. `data-view-switch` is on
 * it only while a view is on. At the far right, drawn only under the pointer or the keyboard's focus: the list's own
 * refresh (the title's `onRefresh`), its turn the title's.
 */
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Tip } from './Tip';
import { Icon } from '../icons';
import { formatCount } from '../format';
import { RECENT_ACTIVITY_HOURS } from '../listFilterRecent';
import { LIST_VIEWS, PRIORITY_LABEL, anyViewOn, priorityOffered, switchListView, useViewChipsShown, useNotSeenCount, useViewsOn, type ListViewKey } from '../listViewSwitch';
import type { ListFilterSource } from './ListFilter';

/** A name that keeps its bold width (recentView.css `.ib-vsw-t`): drawn twice, the bold copy hidden and flat. */
const Name = ({ text }: { text: string }) => (
  <span className="ib-vsw-t" data-t={text} aria-hidden="true">
    {text}
  </span>
);

const ALL_LABEL = 'All';
/** The set's own room at each end, where the fade is. */
const EDGE = 16;
/** The tooltip sits in the room between the row and the first thread's words, never over them. */
const TIP_GAP = 4;
const TIPS: Record<ListViewKey, string> = {
  recent: `you acted in, last ${RECENT_ACTIVITY_HOURS} hours`,
  notSeen: 'with news you haven’t opened',
  priority: 'you added, or agents ranked for you',
  done: 'you moved here, or with every pull request merged or closed',
  sent: 'you sent in, by your last message',
};
/** A view's tooltip: what it keeps, led by how many where the row once drew a number. */
export const viewTip = (key: ListViewKey, count: number | null): string => `${count ? `${formatCount(count)} ${count === 1 ? 'thread' : 'threads'}` : 'Threads'} ${TIPS[key]}`;

type Refresh = { onRefresh?: () => void; refreshSpin?: number | null };

export function ViewSwitchBar({ source, picking, ...refresh }: { source: ListFilterSource; picking: boolean } & Refresh) {
  const on = useViewsOn(source);
  const shown = useViewChipsShown();
  if (picking || !shown) return null;
  return <Bar source={source} on={on} {...refresh} />;
}

/** A finger's click can come in a task after its pointerup; a mouse's comes with it. */
const TOUCH_CLICK_MS = 300;

/** `value`, held through a press on the row, so no name moves between the pointer going down and its click. */
function useHeldThroughPress(value: boolean): [boolean, (event: PointerEvent) => void] {
  const [held, setHeld] = useState<boolean | null>(null);
  const press = (event: PointerEvent) => {
    const wait = event.pointerType === 'mouse' ? 0 : TOUCH_CLICK_MS;
    const release = () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      setTimeout(() => setHeld(null), wait);
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    setHeld(held ?? value);
  };
  return [held ?? value, press];
}

function Bar({ source, on, onRefresh, refreshSpin }: { source: ListFilterSource; on: ReturnType<typeof useViewsOn> } & Refresh) {
  const unseen = useNotSeenCount(source);
  const [offered, holdThroughPress] = useHeldThroughPress(priorityOffered(source, on));
  const views: { key: ListViewKey; label: string; count: number | null }[] = [
    ...(offered ? [{ key: 'priority' as const, label: PRIORITY_LABEL, count: null }] : []),
    { key: 'recent', label: LIST_VIEWS[0]!.short, count: null },
    { key: 'notSeen', label: LIST_VIEWS[1]!.short, count: unseen },
    { key: 'done', label: LIST_VIEWS[2]!.short, count: null },
    ...(on.sent ? [{ key: 'sent' as const, label: LIST_VIEWS[3]!.label, count: null }] : []),
  ];
  const plain = !anyViewOn(on);
  // Short of room (large text) the row scrolls: the name that is on is never under its fade.
  const row = useRef<HTMLDivElement>(null);
  const lit = plain ? 'all' : views.find((v) => on[v.key])?.key;
  useLayoutEffect(() => {
    const set = row.current;
    const name = set?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!set || !name) return;
    const [box, at] = [set.getBoundingClientRect(), name.getBoundingClientRect()];
    if (at.right > box.right - EDGE) set.scrollLeft += at.right - box.right + EDGE;
    else if (at.left < box.left + EDGE) set.scrollLeft -= box.left + EDGE - at.left;
  }, [lit]);
  const pick = (key: ListViewKey | null) => {
    // The view already on refreshes and stays (the owner, 2026-12-28).
    if (key === null ? plain : on[key]) return onRefresh?.();
    switchListView(key, source, on);
  };
  return (
    <div className="ib-rview ib-vsw" data-view-bar="" data-view-switch={plain ? undefined : ''}>
      <div ref={row} className="ib-vsw-set" onPointerDown={holdThroughPress}>
        <span className="ib-vsw-i">
          <button type="button" className="ib-vsw-b" aria-pressed={plain} onClick={() => pick(null)} data-view-switch-new="">
            <Name text={ALL_LABEL} />
          </button>
        </span>
        <span className="ib-vsw-div" aria-hidden="true" />
        {views.map((v) => (
          <span key={v.key} className="ib-vsw-i">
            <Tip content={viewTip(v.key, v.count)} side="bottom" align="start" sideOffset={TIP_GAP}>
              <button
                type="button"
                className="ib-vsw-b"
                aria-pressed={on[v.key]}
                aria-label={v.count ? `${v.label}, ${formatCount(v.count)}` : v.label}
                onClick={() => pick(v.key)}
                data-view-switch-to={v.key}
              >
                <Name text={v.label} />
              </button>
            </Tip>
          </span>
        ))}
      </div>
      {onRefresh && (
        <button type="button" className="ib-vsw-re" aria-label="Refresh the list" onClick={onRefresh} data-view-refresh="" data-refreshing={refreshSpin != null ? '' : undefined}>
          <Icon key={refreshSpin ?? 'rest'} name="refresh" className="ib-ic-refresh" />
        </button>
      )}
    </div>
  );
}
