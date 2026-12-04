/**
 * DESIGN VARIANT a/c (listViewSwitch.ts): rest the pointer on the funnel and a short list of the list's views opens
 * under it: All threads, Recent activity, Not seen (its count), Last sent, then "More filters…", which opens the whole
 * Filter menu. One click on a view switches to it and closes the list. A pointer that only passes over the funnel opens
 * nothing (it must rest `PEEK_OPEN_MS`); leaving the funnel and the list closes it after `PEEK_CLOSE_MS`. A click or
 * tap on the funnel, Enter or Space, still opens the whole Filter menu, whose view rows switch the same way: the
 * keyboard's and a touch screen's path. Opened by the pointer, it takes no focus.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { rowNotSeen } from '../listFilter';
import { LIST_VIEWS, switchListView, useViewsOn, type ListViewKey } from '../listViewSwitch';
import { FilterGlyph, type ListFilterSource } from './ListFilter';

export const PEEK_OPEN_MS = 220;
export const PEEK_CLOSE_MS = 280;

/** The funnel's hover intent: handlers for the funnel and the list, and whether the list shows. */
export function useViewPeek(enabled: boolean, fullOpen: boolean) {
  const [open, setOpen] = useState(false);
  const openTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const clear = () => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
  };
  useEffect(() => clear, []);
  useEffect(() => {
    if (fullOpen) {
      clear();
      setOpen(false);
    }
  }, [fullOpen]);
  const leave = () => {
    clearTimeout(openTimer.current);
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), PEEK_CLOSE_MS);
  };
  const stay = () => clearTimeout(closeTimer.current);
  return {
    open: enabled && open,
    close: () => (clear(), setOpen(false)),
    funnel: enabled
      ? {
          onPointerEnter: (event: React.PointerEvent) => {
            if (event.pointerType !== 'mouse' || fullOpen) return;
            stay();
            clearTimeout(openTimer.current);
            openTimer.current = setTimeout(() => setOpen(true), PEEK_OPEN_MS);
          },
          onPointerLeave: leave,
          // A press is the whole menu's, as today.
          onPointerDown: () => (clear(), setOpen(false)),
        }
      : {},
    popup: { onPointerEnter: stay, onPointerLeave: leave },
  };
}

export function ViewPeekMenu({
  source,
  anchor,
  portal,
  peek,
  onMore,
}: {
  source: ListFilterSource;
  anchor: RefObject<HTMLElement | null>;
  portal: HTMLElement | null;
  peek: ReturnType<typeof useViewPeek>;
  onMore: () => void;
}) {
  const on = useViewsOn(source);
  const none = !on.recent && !on.notSeen && !on.sent;
  const unseen = source.rows.filter(rowNotSeen).length;
  const pick = (key: ListViewKey | null) => {
    peek.close();
    if (key === null) switchListView(null, source, on);
    else if (!(on[key] && LIST_VIEWS.every((v) => v.key === key || !on[v.key]))) switchListView(key, source, on);
  };
  // `initialFocus` / `finalFocus` false: opened by resting the pointer, the list takes no focus and gives none back.
  const noFocus = { initialFocus: false, finalFocus: false } as Record<string, unknown>;
  return (
    <Menu.Root open={peek.open} onOpenChange={(next) => !next && peek.close()} modal={false}>
      <Menu.Portal container={portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" anchor={anchor} side="bottom" align="end" sideOffset={6}>
          <Menu.Popup className="ib-pm ib-pc-menu ib-vpeek" aria-label="Views" data-view-peek="" {...noFocus} {...peek.popup}>
            <Menu.RadioGroup value={none ? 'all' : (LIST_VIEWS.find((v) => on[v.key])?.key ?? 'all')}>
              <Menu.RadioItem className="ib-pmi" value="all" closeOnClick onClick={() => pick(null)} data-view-peek-to="all">
                <Icon name="inbox" />
                <span className="ib-pmi-l">All threads</span>
                <span className="ib-pc-tick">{none && <Icon name="check" />}</span>
              </Menu.RadioItem>
              {LIST_VIEWS.map((v) => (
                <Menu.RadioItem key={v.key} className="ib-pmi" value={v.key} closeOnClick onClick={() => pick(v.key)} data-view-peek-to={v.key}>
                  <Icon name={v.icon} />
                  <span className="ib-pmi-l">{v.label}</span>
                  {v.key === 'notSeen' && <span className="ib-pmi-n">{unseen}</span>}
                  <span className="ib-pc-tick">{on[v.key] && <Icon name="check" />}</span>
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
            <Menu.Separator className="ib-pm-sep" />
            <Menu.Item
              className="ib-pmi"
              onClick={() => {
                peek.close();
                onMore();
              }}
              data-view-peek-more=""
            >
              <FilterGlyph size={16} />
              <span className="ib-pmi-l">More filters…</span>
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
