import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../icons';
import { titleOf } from '../components/rowParts';
import { GROUP_WORDS } from './CoordinatorMark';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';
import { VisibleRows } from './VisibleRows';

type Group = CoordinatorLines['groups'][number];
type Open = (id: string) => void;
const idOf = (line: CoordinatorLine) => line.id;

// Compare the facts a person can act on, independent of messages, steps, names and list order.
// Keep one key per waiting decision so answering one of two doesn't make the other look new.
function facts({ id, entry, thread, place, row }: CoordinatorLine): string[] {
  if (place.group === 'needs_you') {
    const waiting = entry.passed_up?.filter(p => p.now?.state === 'waiting');
    if (waiting?.length) return waiting.map(p => JSON.stringify([id, 'waiting', p.id]));
    return [JSON.stringify([id, place.group, thread.waiting_since, thread.terminal])];
  }
  if (place.group === 'stuck') return [JSON.stringify([id, place.group, place.why, place.pr])];
  if (place.group === 'in_review') return [JSON.stringify([id, place.group, place.pr])];
  return [JSON.stringify([id, place.mark, entry.done_at, row.resolved_at])];
}

function previous(key: string): Set<string> | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    if (Array.isArray(saved) && saved.every(s => typeof s === 'string')) return new Set(saved);
  } catch { /* Storage unavailable. Keep the live links. */ }
  return null;
}

function RecapGroup({ group, lines, fresh, onOpen }: Group & { fresh: Set<string>; onOpen: Open }) {
  const [open, setOpen] = useState(false);
  const added = lines.filter(line => fresh.has(line.id));
  const ordered = added.length ? added.concat(lines.filter(line => !fresh.has(line.id))) : lines;
  return (
    <details data-co-recap-group={group} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>
        <span>{GROUP_WORDS[group]}{!!added.length && <b> · {added.length} new</b>}</span>
        <span className="ib-co-n">{lines.length}</span>
        <Icon name={open ? 'chevD' : 'chevR'} size={12} />
      </summary>
      {open && (
        <div className="ib-co-scroll"><div className="ib-co-rows">
          <ul>
            <VisibleRows items={ordered} idOf={idOf}>
              {(line, place) => (
                <li key={line.id} ref={place.ref} aria-posinset={place.at} aria-setsize={place.of}>
                  <button type="button" data-co-recap-thread={line.id} onClick={() => onOpen(line.id)}>
                    {fresh.has(line.id) && <b>New · </b>}<bdi>{titleOf(line.row)}</bdi>
                    <small dir="auto">{[line.row.project?.name, line.machine, line.place.pr, line.place.why].filter(Boolean).join(' · ')}</small>
                  </button>
                </li>
              )}
            </VisibleRows>
          </ul>
        </div></div>
      )}
    </details>
  );
}

/** Mounted for one opening of Recap, after the worker list arrives. The comparison stays fixed
 * while the dialog is open, even as the live counts and the next visit's baseline change. */
export function RecapThreads({ id, groups, onOpen }: { id: string; groups: Group[]; onOpen: Open }) {
  const key = 'plannotator-inbox-recap:' + id;
  const [last] = useState(() => previous(key));
  const { shown, fresh, snapshot } = useMemo(() => {
    const shown = groups.filter(g => g.group !== 'working' && g.group !== 'quiet');
    const fresh = new Set<string>();
    const now: string[] = [];
    for (const group of shown) for (const line of group.lines) {
      for (const fact of facts(line)) {
        now.push(fact);
        if (last && !last.has(fact)) fresh.add(line.id);
      }
    }
    return { shown, fresh, snapshot: JSON.stringify(now.sort()) };
  }, [groups, last]);
  useEffect(() => {
    try { window.localStorage.setItem(key, snapshot); } catch { /* Storage unavailable or full. */ }
  }, [key, snapshot]);
  if (!shown.length) return null;
  return (
    <div className="ib-co-recap-threads">
      {!!fresh.size && <div data-co-recap-new={fresh.size}>{fresh.size} new since your last Recap in this browser</div>}
      {shown.map(g => <RecapGroup key={g.group} {...g} fresh={fresh} onOpen={onOpen} />)}
    </div>
  );
}
