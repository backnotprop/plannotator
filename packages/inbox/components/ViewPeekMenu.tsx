/**
 * The funnel's hover list (approval "inbox-list-view-switch", 2026-12-04; listViewSwitch.ts): the pointer resting on
 * the funnel (useViewPeek.ts) opens a short list under it: All threads, Recent activity, Not seen (its count, as the
 * filter menu's row counts it), Last sent, then "More filters…", which opens the whole Filter menu. One click switches
 * and closes the list. A click on the funnel, or Enter on it, still opens the whole menu, whose view rows switch the
 * same way: the keyboard's and a touch screen's path. Opened by the pointer, the list never takes focus: a hover
 * highlights a row without focusing it (recentView.css's `.ib-vpeek .ib-pmi:hover`), and a press anywhere on it keeps
 * focus where it was (`keepFocus`), as does a click on a row (`choose`), so a reply being typed goes on with no blur and
 * its caret in place, and the close moves no focus. "More filters…" too: the whole Filter menu it opens takes focus itself, as any open of it does.
 * Escape closes it.
 */
import type { MouseEvent, RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Icon } from '../icons';
import { formatCount } from '../format';
import { DRAFTS_LABEL, LIST_VIEWS, draftsOffered, switchListView, useViewsOn, type ListViewKey } from '../listViewSwitch';
import { FilterGlyph, type ListFilterSource } from './ListFilter';
import type { ViewPeek } from './useViewPeek';

// `initialFocus` is absent from Base UI's public types (MenuPopup still passes it on), as ListFilter.tsx's menu notes.
const NO_FOCUS_IN = { initialFocus: false } as Record<string, unknown>;
const tick = (on: boolean) => <span className="ib-pc-tick">{on && <Icon name="check" />}</span>;
/** A press's default moves focus to the row (or the list): never here. */
const keepFocus = (event: MouseEvent) => event.preventDefault();
type RowClick = MouseEvent & { preventBaseUIHandler?: () => void };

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
  const current = LIST_VIEWS.find((v) => on[v.key])?.key ?? (on.priority ? 'priority' : on.drafts ? 'drafts' : 'all');
  // A row's click is ours alone: Base UI's own focuses the row (its list navigation, for Safari), which the close would
  // leave on the page itself. The close is ours too.
  const choose = (run: () => void) => (event: RowClick) => {
    event.preventBaseUIHandler?.();
    peek.close();
    run();
  };
  // Each row's click switches (the one on goes back to All threads): a radio group alone never hears a re-pick.
  const pick = (key: ListViewKey | null) => choose(() => switchListView(key, source, on));
  return (
    // Never a highlight that takes focus on hover: the person may be typing a reply under the pointer.
    <Menu.Root open={peek.open} onOpenChange={(next) => !next && peek.close()} modal={false} highlightItemOnHover={false}>
      <Menu.Portal container={portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" anchor={anchor} side="bottom" align="end" sideOffset={6}>
          {/* No focus in, none out: opened by a resting pointer, focus stays where the person left it throughout. */}
          <Menu.Popup className="ib-pm ib-pc-menu ib-vpeek" aria-label="Filter" {...NO_FOCUS_IN} finalFocus={false} onMouseDown={keepFocus} data-view-peek="" {...peek.popup}>
            {/* One of four: All threads or one view (the whole Filter menu keeps its tick boxes). */}
            <Menu.RadioGroup value={current}>
              <Menu.RadioItem value="all" className="ib-pmi" onClick={pick(null)} data-view-peek-to="all">
                <Icon name="inbox" />
                <span className="ib-pmi-l">All threads</span>
                {tick(current === 'all')}
              </Menu.RadioItem>
              {LIST_VIEWS.map((v) => (
                <Menu.RadioItem key={v.key} value={v.key} className="ib-pmi" onClick={pick(v.key)} data-view-peek-to={v.key}>
                  <Icon name={v.icon} />
                  <span className="ib-pmi-l">{v.label}</span>
                  {v.key === 'notSeen' && <span className="ib-pmi-n">{formatCount(unseen)}</span>}
                  {tick(on[v.key])}
                </Menu.RadioItem>
              ))}
              {draftsOffered(source, on) && (
                <Menu.RadioItem value="drafts" className="ib-pmi" onClick={pick('drafts')} data-view-peek-to="drafts">
                  <Icon name="doc" />
                  <span className="ib-pmi-l">{DRAFTS_LABEL}</span>
                  {tick(on.drafts)}
                </Menu.RadioItem>
              )}
            </Menu.RadioGroup>
            <Menu.Separator className="ib-pm-sep" />
            <Menu.Item className="ib-pmi" onClick={choose(onMore)} data-view-peek-more="">
              <FilterGlyph size={16} />
              <span className="ib-pmi-l">More filters…</span>
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
