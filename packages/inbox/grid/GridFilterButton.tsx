/**
 * Grid's filter in its header: the list's own funnel and menu (ListFilter.tsx, FilterMenuRows), with the picks Grid
 * needs (gridFilter.ts): Needs you and Not moving, then the list's Pull request picks. Each row shows how many lines
 * it would leave and a tick when picked, Clear filters at the top right; with picks the funnel takes the accent colour and a count.
 * A phone draws it as the bottom sheet titled "Filter". No shortcut of its own.
 */
import { useEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { GridLine } from '../../shared/inbox/grid';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { RefMarkIcon } from '../board/RefMark';
import { CountBadge } from '../components/CountBadge';
import { FilterGlyph } from '../components/ListFilter';
import { FilterMenuRows, rowKeyToField, type FilterSection } from '../components/ListFilterSections';
import { PULL_OPTIONS, toggled, type PullPick } from '../listFilter';
import { GRID_STATE_OPTIONS, NO_GRID_FILTER, gridLineMatches, gridPickCount, gridPullMatches, gridStateMatches, type GridFilter, type GridStatePick } from './gridFilter';

const NO_LONG: ReadonlySet<string> = new Set();

export function GridFilterButton({ lines, filter, onChange, phone }: { lines: readonly GridLine[]; filter: GridFilter; onChange: (next: GridFilter) => void; phone: boolean }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  const [handle] = useState(() => Menu.createHandle());
  const count = gridPickCount(filter);
  const countOf = (skip: 'states' | 'pulls', test: (line: GridLine) => boolean) => lines.filter((line) => test(line) && gridLineMatches(line, filter, skip)).length;
  const sections: FilterSection[] = [
    {
      id: 'states',
      title: null,
      rows: GRID_STATE_OPTIONS.map((o) => ({
        key: o.value,
        label: o.label,
        on: filter.states.includes(o.value),
        count: countOf('states', (line) => gridStateMatches(line, o.value)),
        onToggle: () => onChange({ ...filter, states: toggled(filter.states, o.value) as GridStatePick[] }),
        mark: <Icon name={o.value === 'you' ? 'bell' : 'clock'} />,
        data: { 'data-grid-filter-state': o.value },
      })),
    },
    {
      id: 'pulls',
      title: 'Pull request',
      rows: PULL_OPTIONS.map((o) => ({
        key: o.value,
        label: o.label,
        on: filter.pulls.includes(o.value),
        count: countOf('pulls', (line) => gridPullMatches(line, o.value)),
        onToggle: () => onChange({ ...filter, pulls: toggled(filter.pulls, o.value) as PullPick[] }),
        mark: o.value === 'none' ? <Icon name="minus" /> : <RefMarkIcon kind="pr" state={o.value === 'any' ? 'unknown' : o.value} size={16} />,
        data: { 'data-grid-filter-pull': o.value },
      })),
    },
  ];
  return (
    <>
      <Tip content={count > 0 ? `Filter · ${count} active` : 'Filter'}>
        <Menu.Trigger handle={handle} ref={trigger} className="ib-lflt" aria-label="Filter" data-set={count > 0 ? '' : undefined} data-grid-filter="">
          <span className="ib-lflt-g ib-cnt-host">
            <FilterGlyph size={phone ? 20 : 16} />
            {count > 0 && <CountBadge count={count} data={{ 'data-grid-filter-count': '' }} />}
          </span>
        </Menu.Trigger>
      </Tip>
      <Menu.Root handle={handle} open={open} onOpenChange={setOpen} modal={phone}>
        <Menu.Portal container={portal ?? undefined}>
          {phone && <Menu.Backdrop className="ib-pm-scrim" />}
          <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={6} data-phone={phone ? '' : undefined}>
            <Menu.Popup className="ib-pm ib-pc-menu ib-lflt-menu" aria-label="Filter" onKeyDown={rowKeyToField} data-list-filter-menu="" data-grid-filter-menu="">
              <div className="ib-pm-title" aria-hidden="true">
                Filter
              </div>
              <FilterMenuRows sections={sections} long={NO_LONG} onClear={count > 0 ? () => onChange(NO_GRID_FILTER) : null} phone={phone} onTyping={() => {}} />
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}
