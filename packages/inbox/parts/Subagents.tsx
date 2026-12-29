import { isWorking } from './sharedActivity';
import { Popover } from '@base-ui/react/popover';
import { Icon } from '../icons';
import { GROUP_WORDS } from '../coordinator/CoordinatorMark';
import { stepTime } from './RunSteps';
import { useCallback, useMemo, useRef, useState } from 'react';
import type { InboxSubagentView } from '@plannotator/core/inbox-subagents';
import { useListPlace } from '../coordinator/listPlace';
import { VisibleRows } from '../coordinator/VisibleRows';
import { useThreadSubagents } from '../data/subagents';
import { SubagentRow, subagentLines, type SubagentLine } from './SubagentRow';

const plural = (n: number) => `${n} ${n === 1 ? 'subagent' : 'subagents'}`;

/** "3 subagents working · 1 paused · 12 finished · 1 waiting on you": only the parts there are. */
export function subagentsSummary(all: readonly InboxSubagentView[], moreFinished = 0): string {
  const working = all.filter((one) => one.state === 'working' || one.state === 'waiting').length;
  const paused = all.filter((one) => one.state === 'paused').length;
  const failed = all.filter(one => one.state === 'failed').length;
  const stopped = all.filter(one => one.state === 'stopped').length;
  const ended = all.length - working - paused - failed - stopped + moreFinished;
  const counts: [number, string][] = [[working, 'working'], [paused, 'paused'], [failed, 'failed'], [stopped, 'stopped'], [ended, 'finished']];
  const parts = counts.filter(([n]) => n > 0);
  const asking = all.filter((one) => one.asked).length;
  return [...parts.map(([n, word], i) => (i === 0 ? `${plural(n)} ${word}` : `${n} ${word}`)), ...(asking ? [`${asking} waiting on you`] : [])].join(' · ');
}

/** The ones a subagent started come right after it. */
export function nestedSubagents(all: readonly InboxSubagentView[]): InboxSubagentView[] {
  const keys = new Set(all.map((one) => one.key));
  const under = new Map<string | null, InboxSubagentView[]>();
  for (const one of all) {
    const parent = one.parent && keys.has(one.parent) ? one.parent : null;
    const there = under.get(parent);
    if (there) there.push(one);
    else under.set(parent, [one]);
  }
  const out = new Set<InboxSubagentView>();
  const add = (one: InboxSubagentView) => {
    if (out.has(one)) return;
    out.add(one);
    for (const child of under.get(one.key) ?? []) add(child);
  };
  for (const one of under.get(null) ?? []) add(one);
  // Two that name each other as parent: shown all the same.
  for (const one of all) add(one);
  return [...out];
}

const idOf = (line: SubagentLine) => line.id;
const groups = ['needs_you', 'stuck', 'working', 'done'] as const;

/** Claude Code reports a start time and a parent, never an originating message.
 * A marker belongs between messages. Starts by the same session in that gap
 * share a marker, including children. No step updates move it. */
export function handoffs(messages: readonly { created_at: string }[], all: readonly InboxSubagentView[]) {
  const at = new Map<number, Map<string, InboxSubagentView[]>>();
  const times = messages.map(m => Date.parse(m.created_at));
  for (const one of all) {
    let i = times.length;
    while (i > 0 && times[i - 1]! > one.started_at) i--;
    const gap = at.get(i) ?? new Map<string, InboxSubagentView[]>();
    const batch = gap.get(one.session) ?? [];
    batch.push(one);
    gap.set(one.session, batch);
    at.set(i, gap);
  }
  return at;
}

function receipt(all: readonly InboxSubagentView[]) {
  const n = plural(all.length);
  if (all.some(isWorking)) return `Started ${n}`;
  if (all.some(one => one.state === 'paused')) return subagentsSummary(all);
  const start = Math.min(...all.map(one => one.started_at));
  const end = Math.max(...all.map(one => one.ended_at ?? 0));
  const outcome = subagentsSummary(all);
  return end > start ? `${outcome} · ${stepTime(end - start)}` : outcome;
}

function Branch() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7">
    <circle cx="6" cy="5" r="2.7" /><circle cx="18" cy="5" r="2.7" /><circle cx="18" cy="18" r="2.7" />
    <path d="M6 8v6q0 4 4 4h5M6 12h8q4 0 4-4" />
  </svg>;
}

interface Props {
  threadId: string;
  machine?: string | null;
  all: readonly InboxSubagentView[];
  marker?: boolean;
  onJump: (id: string) => void;
  onPanel?: () => void;
  /** Drawn as the trigger in place of the count: what they do now, where a checklist would stand (SubagentWords.tsx). */
  line?: React.ReactNode;
}

/** The list of a thread's subagents. `inside`: within another panel (the checklist's), which has its own close, and a
 * group's heading only when there are two; `first` opens with that one's steps. */
export function Workers({ threadId, machine, all, marker, onJump, line, inside = false, first = null }: Props & { inside?: boolean; first?: string | null }) {
  const [open, setOpen] = useState<string | null>(first);
  const [query, setQuery] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  useListPlace(scroller);
  // An ordinary thread's (the checklist's panel, or the words in its place) are read for everyone.
  const held = useThreadSubagents(threadId, machine ?? null, { rows: true, open, every: true, ordinary: inside || !!line });
  const lines = useMemo(() => {
    const batch = marker ? new Set(all.map(one => one.key)) : null;
    const rows = subagentLines(nestedSubagents(held?.subagents ?? all));
    return batch ? rows.filter(row => batch.has(row.id)) : rows;
  }, [all, held?.subagents, marker]);
  const term = query.trim().toLocaleLowerCase();
  const found = term ? lines.filter(({ sub, of }) => [sub.name, sub.type, of].some(t => t?.toLocaleLowerCase().includes(term))) : lines;
  const kindOf = useCallback((line: SubagentLine) => line.id === open ? 'open' : 'one', [open]);
  return (
    <>
      <div className="ib-sub-head">
        <strong>Subagents</strong> {lines.length}
        {!inside && <Popover.Close className="ib-sub-close" aria-label="Close subagents"><Icon name="x" size={15} /></Popover.Close>}
      </div>
      {(lines.length > 5 || query) && <input className="ib-sub-search" type="search" aria-label="Find a subagent" placeholder="Find a subagent"
        value={query} onChange={e => setQuery(e.target.value)} />}
      <div className="ib-co-scroll" ref={scroller}>
        <div className="ib-co-rows">
          {!found.length && <p>No matching subagents</p>}
          {groups.map(group => {
            const rows = found.filter(line => line.place.group === group);
            if (!rows.length) return null;
            return <section key={group} className="ib-co-group" data-co-group-of={group}>
              {!(inside && rows.length === found.length) && <h3 className="ib-co-gh">{GROUP_WORDS[group]} <span className="ib-co-n">{rows.length}</span></h3>}
              <ul><VisibleRows items={rows} idOf={idOf} kindOf={kindOf} keep={[open]}>
                {(line, place) => <SubagentRow line={line} held={line.id === open ? held : null} place={place} onPeek={setOpen} onJump={onJump} />}
              </VisibleRows></ul>
            </section>;
          })}
        </div>
      </div>
    </>
  );
}

export function Subagents(props: Props) {
  const { all, marker, onPanel, line } = props;
  const [shown, setShown] = useState(false);
  const [button, setButton] = useState<HTMLElement | null>(null);
  const attention = all.filter(one => one.asked || one.state === 'paused' || one.state === 'failed').length;
  const label = marker ? receipt(all) : subagentsSummary(all);
  const contents = line ?? <>
    <Branch />
    {marker ? <>{label}<Icon name="chevR" size={12} /></> : <>
      <span>{all.length}<span className="ib-sub-word">{all.length === 1 ? ' subagent' : ' subagents'}</span></span>
      {attention > 0 && <span aria-hidden="true">!</span>}
    </>}
  </>;
  const trigger = {
    className: line ? 'ib-btn ib-st-line ib-sub-words' : marker ? 'ib-sub-receipt' : 'ib-sub-sum',
    'aria-label': label, title: line ? undefined : label, 'data-sub-attention': !marker && !line && attention ? '' : undefined,
  };
  if (onPanel && !marker) return <button type="button" {...trigger} onClick={onPanel}>{contents}</button>;
  return (
    <Popover.Root open={shown} onOpenChange={setShown}>
      <Popover.Trigger ref={setButton} {...trigger}>{contents}</Popover.Trigger>
      <Popover.Portal container={button?.closest<HTMLElement>('.pn-inbox') ?? undefined}>
        <Popover.Positioner className="ib-rsl-pos" side={marker ? 'bottom' : 'top'} align={marker || line ? 'start' : 'end'} sideOffset={6} collisionPadding={8}>
          <Popover.Popup className="ib-sub ib-rsl-pop" aria-label="Subagents" initialFocus={false}>
            <Workers {...props} first={line ? [...all].filter(isWorking).sort((a, b) => b.started_at - a.started_at)[0]?.key ?? null : null} onJump={id => { setShown(false); props.onJump(id); }} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
