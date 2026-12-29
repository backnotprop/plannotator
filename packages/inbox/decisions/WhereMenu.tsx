import type { ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import { HostMark, Icon } from '../icons';

export interface WhereRow {
  id: string;
  title: string;
  sub?: string | null;
  mark?: { host: string | null; session: string | null } | null;
  done?: boolean;
  /** Done and gone from the queue: listed, not opened. */
  gone?: boolean;
}

/** "3 of 7" opens every item of the sitting, by group: the open one lit and checked, a done one faded. `lead` sits before the count (Review: its progress dots). The popup is portalled outside `.pn-inbox`. */
export function WhereMenu({ where, label, lead, groups, current, pick, align = 'start' }: {
  where: string;
  align?: 'start' | 'end';
  label?: string;
  lead?: ReactNode;
  groups: readonly { title: string; rows: readonly WhereRow[] }[];
  current: string | null;
  pick: (id: string) => void;
}) {
  return <Menu.Root onOpenChange={open => {
    if (open) requestAnimationFrame(() => document.querySelector('.ib-decide-list [data-here]')?.scrollIntoView({ block: 'nearest' }));
  }}>
    <Menu.Trigger className="ib-decide-act ib-decide-where" aria-label={label} data-review-where="">{lead}{where}<Icon name="chevD" size={13} /></Menu.Trigger>
    <Menu.Portal><Menu.Positioner className="ib-pm-pos" side="bottom" align={align} sideOffset={6}>
      <Menu.Popup className="ib-pm ib-decide-list" data-review-list="">
        {groups.filter(group => group.rows.length).map(group => <Menu.Group key={group.title}>
          <Menu.GroupLabel className="ib-decide-group">{group.title}</Menu.GroupLabel>
          {group.rows.map(row => {
            const here = row.id === current || undefined;
            return <Menu.Item key={row.id} className="ib-pmi ib-decide-row" aria-current={here} data-here={here} data-done={row.done || undefined}
              disabled={row.gone} onClick={() => pick(row.id)}>
              <span>{row.mark && <HostMark host={row.mark.host} agent={row.mark.session} />}</span>
              <b dir="auto">{row.title}</b>
              {row.sub && <small dir="auto">{row.sub}</small>}
              {here && <Icon name="check" size={17} />}
            </Menu.Item>;
          })}
        </Menu.Group>)}
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>;
}
