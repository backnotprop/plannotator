import { useEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxConversationCounts, InboxConversationFilter } from '@plannotator/core/inbox-conversations';
import { agentName } from '../tags';
import { Icon } from '../icons';

const CHIPS: ReadonlyArray<{ value: InboxConversationFilter; label: string; count: (counts: InboxConversationCounts) => number }> = [
  { value: 'all', label: 'All', count: (counts) => counts.all },
  { value: 'unread', label: 'Unread', count: (counts) => counts.unread },
  { value: 'attention', label: 'Needs attention', count: (counts) => counts.attention },
];

export interface ConversationBarProps {
  filter: InboxConversationFilter;
  onFilter: (filter: InboxConversationFilter) => void;
  /** The whole set's counters; null before the first read. */
  counts: InboxConversationCounts | null;
  project: string | null;
  onProject: (project: string | null) => void;
  agent: string | null;
  onAgent: (agent: string | null) => void;
}

interface PickOption {
  value: string;
  label: string;
  count: number;
}

/** A compact menu of one filter group (Project or Agent): a radio list with the counts, and its clear. */
function PickMenu({ label, value, options, onChange }: { label: string; value: string | null; options: readonly PickOption[]; onChange: (value: string | null) => void }) {
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  const picked = options.find((option) => option.value === value);
  // A pick of a project or agent that has no conversation now stays visible so it can be cleared.
  const shown = value && !picked ? picked : picked;
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger ref={trigger} className="ib-cchip ib-cmenu" data-active={value ? '' : undefined} data-conv-menu={label.toLowerCase()} aria-label={value ? `${label}: ${shown?.label ?? value}` : label}>
        <span className="ib-cchip-l">{value ? (shown?.label ?? value) : label}</span>
        <Icon name="chevD" size={13} />
      </Menu.Trigger>
      <Menu.Portal container={portal ?? undefined}>
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="start" sideOffset={4}>
          <Menu.Popup className="ib-pm ib-cpop" aria-label={label}>
            <Menu.RadioGroup value={value ?? ''} onValueChange={(next: string) => onChange(next === '' ? null : next)} aria-label={label}>
              <Menu.RadioItem value="" closeOnClick className="ib-pmi" label={`Any ${label.toLowerCase()}`}>
                Any {label.toLowerCase()}
                {value === null && <Icon name="check" size={15} className="ib-pmi-check" />}
              </Menu.RadioItem>
              {options.map((option) => (
                <Menu.RadioItem key={option.value} value={option.value} closeOnClick className="ib-pmi" label={option.label} data-conv-option={option.value}>
                  <span className="ib-cpop-l">{option.label}</span>
                  <span className="ib-cpop-n">{option.count}</span>
                  {value === option.value && <Icon name="check" size={15} className="ib-pmi-check" />}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/**
 * The unified list's filter bar (approval-free: a presentation of the existing rows): All, Unread and Needs attention
 * with the whole set's counts, then optional Project and Agent filters. Every filter is read on the server over all
 * conversations; the active ones show and Clear removes them. A filter never changes the order.
 */
export function ConversationBar(props: ConversationBarProps) {
  const counts = props.counts;
  const active = props.filter !== 'all' || props.project !== null || props.agent !== null;
  return (
    <div className="ib-cbar" role="toolbar" aria-label="Filter conversations" data-conv-bar="">
      <div className="ib-cchips" role="group" aria-label="Show">
        {CHIPS.map((chip) => (
          <button key={chip.value} type="button" className="ib-cchip" aria-pressed={props.filter === chip.value} data-conv-filter={chip.value} onClick={() => props.onFilter(chip.value)}>
            {chip.label}
            {counts !== null && chip.value !== 'all' && <span className="ib-cchip-n">{chip.count(counts)}</span>}
          </button>
        ))}
      </div>
      <div className="ib-cmenus">
        <PickMenu label="Project" value={props.project} options={(counts?.projects ?? []).map((p) => ({ value: p.id, label: p.name, count: p.count }))} onChange={props.onProject} />
        <PickMenu label="Agent" value={props.agent} options={(counts?.agents ?? []).map((a) => ({ value: a.host, label: agentName(a.host), count: a.count }))} onChange={props.onAgent} />
        {active && (
          <button
            type="button"
            className="ib-cclear"
            data-conv-clear=""
            onClick={() => {
              props.onFilter('all');
              props.onProject(null);
              props.onAgent(null);
            }}
          >
            Clear
          </button>
        )}
      </div>
    </div>
  );
}
