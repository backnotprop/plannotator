import { memo, useId, useRef } from 'react';
import type { InboxSubagentView, InboxSubagentWork } from '@plannotator/core/inbox-subagents';
import type { CoordinatorPlace } from '../../shared/inbox/coordinator-groups';
import { CoordinatorMark } from '../coordinator/CoordinatorMark';
import type { RowPlace } from '../coordinator/VisibleRows';
import type { ThreadSubagents } from '../data/subagents';
import { HostMark } from '../icons';
import { StepsList } from '../steps/StepsList';
import { StepList, stepTime, useSecondClock } from './RunSteps';

/** A subagent as a worker row: placed in the groups a thread is placed in (coordinator-groups.ts). */
export interface SubagentLine {
  id: string;
  sub: InboxSubagentView;
  /** The subagent that started it, by name; null when the session itself did. */
  of: string | null;
  place: CoordinatorPlace;
}

const STATE_WORDS: Record<InboxSubagentView['state'], string> = { working: 'Working', waiting: 'Waiting', paused: 'Paused', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
/** Opened, how it stands and for how long: "working for 35 s", "finished in 4 min". */
const PEEK_WORDS: Record<InboxSubagentView['state'], string> = { working: 'working for', waiting: 'waiting after', paused: 'paused', done: 'finished in', failed: 'failed after', stopped: 'stopped after' };

/** "Subagent", "Explore subagent", "Subagent of Check the links": what it is, said plainly where it opens. */
function whoseWords({ sub, of }: SubagentLine): string {
  const kind = sub.type && sub.type !== 'general-purpose' ? `${sub.type} subagent` : 'Subagent';
  return of ? `${kind} of ${of}` : kind;
}

/** Where a thread in the same state stands. One told to stop is over, as a finished one is: nobody waits on it. */
function placeOf(one: InboxSubagentView): CoordinatorPlace {
  const { checklist } = one;
  const base = { steps: checklist ? { done: checklist.done, total: checklist.total } : null, pr: null, why: null, at: one.ended_at ?? one.started_at };
  if (one.asked) return { ...base, group: 'needs_you', mark: 'question' };
  if (one.state === 'paused' || one.state === 'failed') return { ...base, group: 'stuck', mark: 'stuck' };
  if (one.state === 'working' || one.state === 'waiting') return { ...base, group: 'working', mark: one.state === 'working' ? 'working' : 'idle' };
  return { ...base, group: 'done', mark: 'done' };
}

export function subagentLines(all: readonly InboxSubagentView[]): SubagentLine[] {
  const names = new Map(all.map((one) => [one.key, one.name]));
  return all.map((sub) => ({ id: sub.key, sub, of: (sub.parent && names.get(sub.parent)) || null, place: placeOf(sub) }));
}

const filesWords = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

/** What it made of its own: its checklist, then each message it wrote, a press from its place in the thread. */
function Work({ work, onJump }: { work: InboxSubagentWork; onJump: (messageId: string) => void }) {
  return (
    <>
      {work.report && <div className="ib-sub-report" dir="auto">{work.report}</div>}
      {work.checklist.length > 0 && <StepsList list={{ steps: work.checklist }} />}
      {work.sent.map((sent) => (
        <button key={sent.message_id} type="button" className="ib-sub-sent" onClick={() => onJump(sent.message_id)}>
          <span dir="auto">{sent.words || (sent.open ? 'A question' : 'A message')}</span>
          {sent.files ? <i>{filesWords(sent.files)}</i> : null}
        </button>
      ))}
    </>
  );
}

/** Opened: what it does now and for how long, what it made, its steps. */
function Peek({ id, line, held, onJump }: { id: string; line: SubagentLine; held: ThreadSubagents; onJump: (messageId: string) => void }) {
  const one = line.sub;
  useSecondClock(one.state === 'working' || one.state === 'waiting');
  const now = Date.now() - held.ahead;
  const steps = held.open?.launch_id === one.key ? held.open : null;
  // A paused one's last step was cut off when it was last heard, and is not going on now.
  const cut = steps && one.state === 'paused' && steps.ended_at === undefined ? steps.heard_at : null;
  // What it does now, only while its steps are not listed below (the last of them says it).
  const doing = (one.state === 'working' || one.state === 'waiting') && !steps?.steps.length ? one.doing : undefined;
  // Paused, no clock runs: nothing does.
  const said = [whoseWords(line), `${PEEK_WORDS[one.state]}${one.state === 'paused' ? '' : ` ${stepTime((one.ended_at ?? now) - one.started_at)}`}`, doing?.label, doing?.detail].filter(Boolean);
  // Its name, what it was asked, is the row's line above, whole while open: said once.
  return (
    <div className="ib-co-peek" id={id}>
      <div className="ib-sub-now" dir="auto">{said.join(' · ')}</div>
      {one.asked && <button type="button" className="ib-sub-asked" onClick={() => onJump(one.asked!)}>Waiting on you ›</button>}
      {held.work && <Work work={held.work} onJump={onJump} />}
      {steps && steps.steps.length > 0 && <StepList steps={cut === null ? steps : { ...steps, ended_at: cut }} now={cut ?? now} id={`ib-sub-${one.key}`} />}
    </div>
  );
}

const WHOLE: RowPlace = {};

/**
 * One line, with a thread row's marks and columns (coordinator/CoordinatorList.tsx); all else is in what it opens to.
 * `held`: given only to the open one, so a step draws no other row. `sign`: beside threads, the small mark of a subagent.
 */
export const SubagentRow = memo(function SubagentRow({ line, held, sign = false, place = WHOLE, onPeek, onJump }: {
  line: SubagentLine;
  held: ThreadSubagents | null;
  sign?: boolean;
  place?: RowPlace;
  onPeek: (id: string | null) => void;
  onJump: (messageId: string) => void;
}) {
  const peekId = `ib-sub-peek-${useId()}`;
  const main = useRef<HTMLButtonElement>(null);
  const { steps, group, mark } = line.place;
  const whose = line.of ? `Subagent of ${line.of}` : 'Subagent';
  return (
    <li
      ref={place.ref}
      aria-posinset={place.at}
      aria-setsize={place.of}
      className="ib-co-li"
      data-subagent={line.sub.id}
      data-co-open={held ? '' : undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !held) return;
        e.stopPropagation();
        onPeek(null);
        main.current?.focus();
      }}
    >
      <button
        ref={main}
        type="button"
        className="ib-co-row"
        data-co-group={group}
        title={`${line.sub.name} · ${whose}`}
        aria-expanded={!!held}
        aria-controls={held ? peekId : undefined}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          onPeek(held ? null : line.id);
        }}
      >
        <span className="ib-co-l1">
          <CoordinatorMark mark={mark} seed={line.id} />
          <span className="ib-co-name" dir="auto">{line.sub.name}</span>
          {group === 'stuck' && <span className="ib-co-status">{STATE_WORDS[line.sub.state]}</span>}
          {(sign || line.of) && (
            <span className="ib-sub-sign">
              <span aria-hidden="true">↳</span>
              <span className="ib-sr">{whose}</span>
              {line.of && <span aria-hidden="true" dir="auto">{line.of}</span>}
            </span>
          )}
          <span className="ib-co-agent"><HostMark host="claude-code" /></span>
          <span className="ib-co-steps">{steps ? `${steps.done}/${steps.total}` : ''}</span>
        </span>
      </button>
      {held && <Peek id={peekId} line={line} held={held} onJump={onJump} />}
    </li>
  );
});
