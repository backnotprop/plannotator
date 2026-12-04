/**
 * The funnel's hover list (approval "inbox-list-view-switch", 2026-12-04; listViewSwitch.ts): the pointer resting on
 * the funnel (useViewPeek.ts) opens a short list under it: All threads, Recent activity, Not seen (its count, as the
 * filter menu's row counts it), Last sent, then "More filters…", which opens the whole Filter menu. One click switches
 * and closes the list. A click on the funnel, or Enter on it, still opens the whole menu, whose view rows switch the
 * same way: the keyboard's and a touch screen's path. Opened by the pointer, the list takes no focus, a hover highlights
 * a row without focusing it (recentView.css's `.ib-vpeek .ib-pmi:hover`), and a click on a row gives focus back to where it
 * was; Escape closes it.
 */
import type { RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { formatCount } from '../format';
import { LIST_VIEWS, switchListView, useViewsOn, type ListViewKey } from '../listViewSwitch';
import { FilterGlyph, type ListFilterSource } from './ListFilter';
import type { ViewPeek } from './useViewPeek';

// `initialFocus` is absent from Base UI's public types (MenuPopup still passes it on), as ListFilter.tsx's menu notes.
const NO_FOCUS_IN = { initialFocus: false } as Record<string, unknown>;
const tick = (on: boolean) => <span className="ib-pc-tick">{on && <Icon name="check" />}</span>;

export function ViewPeekMenu({
  source,
  anchor,
  portal,
  peek,
  unseen,
  onMore,
}: {
  source: ListFilterSource;
  anchor: RefObject<HTMLElement | null>;
  portal: HTMLElement | null;
  peek: ViewPeek;
  /** Not seen's count, the filter menu's. */
  unseen: number;
  onMore: () => void;
}) {
  const on = useViewsOn(source);
  const current = LIST_VIEWS.find((v) => on[v.key])?.key ?? 'all';
  // Each row's click switches (the one on goes back to All threads): a radio group alone never hears a re-pick.
  const pick = (key: ListViewKey | null) => () => {
    peek.close();
    switchListView(key, source, on);
  };
  // Focus goes back where it was as the list opened, only if a click on a row took it (a row takes focus on press), or
  // the close left it on the page itself; focus the person moved elsewhere stays there.
  const focusBack = () => {
    const now = document.activeElement;
    return (now === document.body || !!now?.closest('[data-view-peek]')) && (peek.focusBack() ?? false);
  };
  return (
    // Never a highlight that takes focus on hover: the person may be typing a reply under the pointer.
    <Menu.Root open={peek.open} onOpenChange={(next) => !next && peek.close()} modal={false} highlightItemOnHover={false}>
      <Menu.Portal container={portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" anchor={anchor} side="bottom" align="end" sideOffset={6}>
          {/* No focus in: opened by a resting pointer, focus stays where the person left it. */}
          <Menu.Popup className="ib-pm ib-pc-menu ib-vpeek" aria-label="Filter" {...NO_FOCUS_IN} finalFocus={focusBack} data-view-peek="" {...peek.popup}>
            {/* One of four: All threads or one view (the whole Filter menu keeps its tick boxes). */}
            <Menu.RadioGroup value={current}>
              <Menu.RadioItem value="all" className="ib-pmi" onClick={pick(null)} closeOnClick data-view-peek-to="all">
                <Icon name="inbox" />
                <span className="ib-pmi-l">All threads</span>
                {tick(current === 'all')}
              </Menu.RadioItem>
              {LIST_VIEWS.map((v) => (
                <Menu.RadioItem key={v.key} value={v.key} className="ib-pmi" onClick={pick(v.key)} closeOnClick data-view-peek-to={v.key}>
                  <Icon name={v.icon} />
                  <span className="ib-pmi-l">{v.label}</span>
                  {v.key === 'notSeen' && <span className="ib-pmi-n">{formatCount(unseen)}</span>}
                  {tick(on[v.key])}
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
