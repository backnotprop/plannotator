/**
 * Proposal: four designed takes on the views' bar (ViewSwitchBar.tsx), picked by `<html data-list-filters="d1|d2|d3|d4">`
 * and read when the list draws. The behaviour is the bar's: one view at most, the one on pressed again goes back.
 *  d1  words on the header's own line, the one on over a 2 px line that slides (under the header beside a thread and
 *      on a phone, where the header has no room).
 *  d2  quiet chips under the header: the one on has a soft ground and an x at its right end.
 *  d3  one word in the header that opens the views (its own line beside a thread and on a phone).
 *  d4  "All" first, as a peer: a soft ground slides to the one on.
 */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { formatCount } from '../format';
import { LIST_VIEWS, anyViewOn, switchListView, useNotSeenCount, useViewsOn, type ListViewKey } from '../listViewSwitch';
import { shownCount } from './RowBadge';
import type { ListFilterSource } from './ListFilter';

export type DesignedTake = 'd1' | 'd2' | 'd3' | 'd4';
type Slot = 'head' | 'under';

export function designedTake(): DesignedTake | null {
  const take = typeof document === 'undefined' ? undefined : document.documentElement.dataset.listFilters;
  return take === 'd1' || take === 'd2' || take === 'd3' || take === 'd4' ? take : null;
}

/** Where a take draws: on the header's line, or under it. */
const slotOf = (take: DesignedTake, narrow: boolean, phone: boolean): Slot => ((take === 'd1' || take === 'd3') && !narrow && !phone ? 'head' : 'under');

const Name = ({ text, className }: { text: string; className: string }) => (
  <span className={`ib-vsw-t ${className}`} data-t={text} aria-hidden="true">
    {text}
  </span>
);

const labelOf = (label: string, key: string, unseen: number) => (key === 'notSeen' && unseen > 0 ? `${label}, ${formatCount(unseen)}` : label);

/**
 * The mark that slides to the item on (d1's line, d4's ground): one layer the width of the set, cut to the item by
 * `clip-path` from `--l` and `--r`. It slides only for a pointer's pick between two items: a pick by keys, the first
 * draw, a resize and a pick from nothing all place it at once.
 */
function useGlide(current: string | null) {
  const set = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const byKeys = useRef(false);
  const placed = useRef<string | null | undefined>(undefined);
  const size = useRef('');
  const place = (key: string | null, glide: boolean) => {
    const host = set.current;
    const m = mark.current;
    if (!host || !m) return;
    const item = key ? host.querySelector<HTMLElement>(`[data-view-switch-to="${key}"]`) : null;
    m.toggleAttribute('data-glide', glide && !!item);
    m.toggleAttribute('data-on', !!item);
    size.current = `${host.offsetWidth} ${item?.offsetLeft} ${item?.offsetWidth}`;
    if (!item) return;
    m.style.setProperty('--l', `${item.offsetLeft}px`);
    m.style.setProperty('--r', `${host.offsetWidth - item.offsetLeft - item.offsetWidth}px`);
  };
  useLayoutEffect(() => {
    if (placed.current === current) return;
    place(current, placed.current !== undefined && placed.current !== null && current !== null && !byKeys.current);
    placed.current = current;
  });
  useEffect(() => {
    const host = set.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(() => {
      const key = placed.current ?? null;
      const item = key ? host.querySelector<HTMLElement>(`[data-view-switch-to="${key}"]`) : null;
      if (size.current !== `${host.offsetWidth} ${item?.offsetLeft} ${item?.offsetWidth}`) place(key, false);
    });
    seen.observe(host);
    return () => seen.disconnect();
  }, []);
  const onClickCapture = (event: MouseEvent) => {
    byKeys.current = event.detail === 0;
  };
  return { set, mark, onClickCapture };
}

export function DesignedViews({ take, slot, source, picking, narrow, phone }: { take: DesignedTake; slot: Slot; source: ListFilterSource; picking: boolean; narrow: boolean; phone: boolean }) {
  const on = useViewsOn(source);
  if (picking || slotOf(take, narrow, phone) !== slot) return null;
  if (take === 'd3') return <Word source={source} on={on} slot={slot} phone={phone} />;
  return <Row take={take} slot={slot} source={source} on={on} />;
}

function Row({ take, slot, source, on }: { take: 'd1' | 'd2' | 'd4'; slot: Slot; source: ListFilterSource; on: ReturnType<typeof useViewsOn> }) {
  const unseen = useNotSeenCount(source);
  const current = LIST_VIEWS.find((v) => on[v.key])?.key ?? null;
  const glide = useGlide(take === 'd4' ? (current ?? 'all') : take === 'd1' ? current : null);
  return (
    <div className={`ib-lf ib-lf-${take} ib-lf-${slot}`} data-view-bar="" data-view-switch={anyViewOn(on) ? '' : undefined}>
      <div className="ib-lf-set" ref={glide.set} onClickCapture={glide.onClickCapture}>
        {take !== 'd2' && <span className="ib-lf-mark" ref={glide.mark} aria-hidden="true" />}
        {take === 'd4' && (
          <span className="ib-lf-i">
            <button type="button" className="ib-lf-b" aria-pressed={!current} aria-label="All threads" onClick={() => switchListView(null, source, on)} data-view-switch-to="all">
              <Name text="All" className="" />
            </button>
          </span>
        )}
        {LIST_VIEWS.map((v) => (
          <span key={v.key} className="ib-lf-i" data-on={on[v.key] ? '' : undefined}>
            <button type="button" className="ib-lf-b" aria-pressed={on[v.key]} aria-label={labelOf(v.label, v.key, unseen)} onClick={() => switchListView(v.key, source, on)} data-view-switch-to={v.key}>
              {take === 'd2' && <Icon name={v.icon} />}
              <Name text={v.label} className="ib-vsw-l" />
              <Name text={v.short} className="ib-vsw-s" />
              {v.key === 'notSeen' && unseen > 0 && (
                <span className="ib-lf-n" aria-hidden="true">
                  {shownCount(unseen)}
                </span>
              )}
            </button>
            {take === 'd2' && on[v.key] && (
              <button
                type="button"
                className="ib-lf-x"
                aria-label="All threads"
                onClick={(event) => {
                  const back = event.currentTarget.previousElementSibling as HTMLElement | null;
                  switchListView(null, source, on);
                  back?.focus();
                }}
                data-view-switch-clear=""
              >
                <Icon name="x" />
              </button>
            )}
          </span>
        ))}
      </div>
    </div>
  );
}

function Word({ source, on, slot, phone }: { source: ListFilterSource; on: ReturnType<typeof useViewsOn>; slot: Slot; phone: boolean }) {
  const unseen = useNotSeenCount(source);
  const trigger = useRef<HTMLButtonElement>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  const view = LIST_VIEWS.find((v) => on[v.key]);
  const current = view?.key ?? 'all';
  const pick = (key: ListViewKey | null) => () => void switchListView(key, source, on);
  const tick = (shown: boolean) => <span className="ib-pc-tick">{shown && <Icon name="check" />}</span>;
  return (
    <div className={`ib-lf ib-lf-d3 ib-lf-${slot}`} data-view-bar="" data-view-switch={view ? '' : undefined}>
      <Menu.Root modal={phone}>
        <Menu.Trigger ref={trigger} className="ib-lf-w" data-on={view ? '' : undefined} aria-label={view ? `View: ${labelOf(view.label, view.key, unseen)}` : 'View: All threads'} data-view-word="">
          {view ? (
            <>
              <Name text={view.label} className="ib-vsw-l" />
              <Name text={view.short} className="ib-vsw-s" />
              {view.key === 'notSeen' && unseen > 0 && (
                <span className="ib-lf-n" aria-hidden="true">
                  {shownCount(unseen)}
                </span>
              )}
            </>
          ) : (
            <span aria-hidden="true">All threads</span>
          )}
          <Icon name="chevD" size={12} />
        </Menu.Trigger>
        <Menu.Portal container={portal ?? undefined}>
          {phone && <Menu.Backdrop className="ib-pm-scrim" />}
          <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={6} alignOffset={-8} data-phone={phone ? '' : undefined}>
            <Menu.Popup className="ib-pm ib-pc-menu ib-lf-wm" aria-label="View" data-view-word-menu="">
              <Menu.RadioGroup value={current}>
                <Menu.RadioItem value="all" className="ib-pmi" closeOnClick onClick={pick(null)} data-view-switch-to="all">
                  <Icon name="inbox" />
                  <span className="ib-pmi-l">All threads</span>
                  {tick(current === 'all')}
                </Menu.RadioItem>
                {LIST_VIEWS.map((v) => (
                  <Menu.RadioItem key={v.key} value={v.key} className="ib-pmi" closeOnClick onClick={pick(v.key)} data-view-switch-to={v.key}>
                    <Icon name={v.icon} />
                    <span className="ib-pmi-l">{v.label}</span>
                    {v.key === 'notSeen' && unseen > 0 && <span className="ib-pmi-n">{formatCount(unseen)}</span>}
                    {tick(on[v.key])}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
