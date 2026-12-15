import { useEffect, useMemo, useRef, useState } from 'react';
import { StepIcon } from '@plannotator/ui/components/space/icons';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { HostMark, Icon } from '../icons';
import { titleOf } from '../components/rowParts';
import { CoordinatorMark } from './CoordinatorMark';
import { useLinkRow, type AskLinks } from './askLinks';
import type { CoordinatorLines } from './useCoordinatorLines';

/** Said to a screen reader only: the icon says it on screen (the person, 2026-12-14). */
const labels = { 'in-progress': 'In progress', open: 'Open', complete: 'Complete' };
const icons = { 'in-progress': 'doing', open: 'todo', complete: 'done' } as const;

interface Props {
  asks: readonly InboxCoordinatorAsk[];
  threads: CoordinatorLines['byId'];
  links: AskLinks;
  onJump: (message: string) => void;
}

/** DESIGN ONLY (not for merge): where an ask really stands, from its linked threads. */
type Stand = 'needs_you' | 'stuck' | 'working' | 'in_review' | 'idle' | 'merged' | 'not_started' | 'done';
const STAND_WORDS: Record<Stand, string> = { needs_you: 'Needs you', stuck: 'Stuck', working: 'Working', in_review: 'In review', idle: 'Idle', merged: 'Merged', not_started: 'Not started', done: 'Done' };
const STAND_ORDER: Stand[] = ['needs_you', 'stuck', 'working', 'in_review', 'idle', 'merged', 'not_started'];
const STAND_MARK = { needs_you: 'question', stuck: 'stuck', working: 'working', in_review: 'review', idle: 'idle', merged: 'merged' } as const;
type Line = NonNullable<ReturnType<CoordinatorLines['byId']['get']>>;
const standOfLine = (l: Line): Stand => {
  if (l.place.group === 'needs_you' || l.place.group === 'stuck' || l.place.group === 'in_review' || l.place.group === 'merged') return l.place.group;
  if (!l.thread.last_agent_at) return 'not_started';
  return l.place.mark === 'working' ? 'working' : 'idle';
};
const look = () => (globalThis as { __askLook?: 'today' | 'a' | 'b' }).__askLook ?? 'today';

/** One ask, ending with the agent of the first thread working on it (askLinks.ts lights them). */
function AskRow({ ask, threads, links, selected, onPress }: Pick<Props, 'threads' | 'links'> & { ask: InboxCoordinatorAsk; selected: boolean; onPress: () => void }) {
  const row = useRef<HTMLButtonElement>(null);
  const link = useLinkRow(links, 'ask', ask.key, row);
  const workers = (ask.threads ?? []).flatMap((id) => threads.get(id) ?? []);
  const as = look();
  const lead = [...workers].sort((a, b) => STAND_ORDER.indexOf(standOfLine(a)) - STAND_ORDER.indexOf(standOfLine(b)))[0];
  const stand: Stand = ask.state === 'complete' ? 'done' : lead ? standOfLine(lead) : 'not_started';
  const host = (as === 'today' ? workers[0] : lead)?.thread.agent?.host;
  const names = workers.map((w) => titleOf(w.row)).join(', ');
  return (
    <button ref={row} type="button" className="ib-co-askrow" data-co-ask={ask.key} data-co-link={link} data-state={ask.state}
      data-selected={selected || undefined}
      title={[as !== 'today' && STAND_WORDS[stand], ask.name, names].filter(Boolean).join(' · ')}
      onClick={onPress}>
      {as === 'today' || stand === 'done' ? <StepIcon status={icons[ask.state]} />
        : stand === 'not_started' ? <span className="ib-co-mark"><span className="ib-co-unstarted" /></span>
        : <CoordinatorMark mark={STAND_MARK[stand]} seed={lead!.id} />}
      <span className="ib-co-askrow-name" dir="auto">{ask.name}</span>
      <span className="ib-sr">{`, ${labels[ask.state]}`}{names ? `, ${names}` : ''}</span>
      {as === 'b' && <span className="ib-co-stand" aria-hidden="true">{STAND_WORDS[stand]}</span>}
      <span className="ib-co-agent" aria-hidden="true">{host && <HostMark host={host} />}</span>
    </button>
  );
}

/**
 * Newest first, by when the person asked (the person, 2026-12-14: "top-down, new to old"), whatever the state, so a row
 * keeps its place when its state changes. These are links to chat, never task toggles. Each reads as a worker row
 * above it: one line cut with an ellipsis, its icon and no state word; the heading as Working's, folding on a press as Done does, but open at first: these are the person's own requests.
 */
export function CoordinatorAsks({ asks, threads, links, onJump }: Props) {
  const [selected, select] = useState<InboxCoordinatorAsk | null>(null);
  const [open, setOpen] = useState(true);
  // A message id is `msg_<ulid>`: its order is the order the messages were written. Requests of one message keep log order.
  const newest = useMemo(() => [...asks].sort((a, b) => (a.message_id < b.message_id ? 1 : a.message_id > b.message_id ? -1 : 0)), [asks]);
  useEffect(() => {
    if (!selected) return;
    const timer = setTimeout(() => select(null), 1800);
    return () => clearTimeout(timer);
  }, [selected]);

  return (
    <section className="ib-co-asks" aria-label="Asks">
      <h3 className="ib-co-gh">
        <button type="button" className="ib-co-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
          Asks <span className="ib-co-n">{asks.length}</span>
          <span className="ib-co-fold-ic" aria-hidden="true"><Icon name={open ? 'chevD' : 'chevR'} size={12} /></span>
        </button>
      </h3>
      {open && newest.map((ask) => (
        <AskRow key={ask.key} ask={ask} threads={threads} links={links} selected={selected?.key === ask.key} onPress={() => { select(ask); onJump(ask.message_id); }} />
      ))}
    </section>
  );
}
