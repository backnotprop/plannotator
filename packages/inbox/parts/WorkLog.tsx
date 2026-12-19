/**
 * Proposal (not shipped): the turn's work in the chat itself, where the turn happened, and kept after it. One quiet line
 * ("Worked for 34 s · 9 steps"); open, the steps grouped by kind, each opening to what it did. The calm line above the box
 * opens it (WorkLine.tsx). `localStorage['pn-worklog']`: 'a' folded until opened, 'b' open while the turn runs.
 */
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { InboxStepsWire } from '@plannotator/core/inbox-types';
import { readInboxRunSteps, type InboxRunPlanEntry, type InboxRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { apiGet } from '../api';
import { inboxUrl } from '../inboxUrl';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { Icon } from '../icons';
import { inboxNow, useRunSteps } from '../data/runSteps';
import { chatAction } from './runAction';
import { stepCount, stepTime, useSecondClock } from './RunSteps';
import { usePaced } from './ChatWork';
import './workLog.css';

export type WorkLogLook = 'a' | 'b';
export const workLogLook = (): WorkLogLook | null => {
  try {
    const v = localStorage.getItem('pn-worklog');
    return v === 'a' || v === 'b' ? v : null;
  } catch {
    return null;
  }
};

const opened = new Map<string, boolean>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export const workLogOpen = {
  get: (thread: string) => opened.get(thread),
  /** The line above the box: open the log (or fold it when it is open and in view) and bring it into view. */
  press(thread: string, fallback: boolean) {
    const open = opened.get(thread) ?? fallback;
    const el = document.querySelector<HTMLElement>('[data-work-log]');
    const seen = el && (() => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight - 120; })();
    if (!open || !seen) this.set(thread, true);
    else this.set(thread, false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-work-log]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  },
  set(thread: string, open: boolean) {
    opened.set(thread, open);
    for (const l of listeners) l();
  },
};
const useOpen = (thread: string, fallback: boolean) => useSyncExternalStore(subscribe, () => opened.get(thread) ?? fallback);

type Detail = Pick<InboxRunStep, 'output' | 'diff' | 'text'>;

/**
 * Each step's detail stays out of frames (feat/run-step-detail): read with `?detail=1` only while the log is open, once a
 * pace while the turn runs and once when it is over. `version` changes when there is more to read.
 */
function useDetail(launchId: string, machine: string | null, on: boolean, version: string): Map<number, Detail> {
  const [held, setHeld] = useState<{ version: string; byN: Map<number, Detail> }>({ version: '', byN: new Map() });
  useEffect(() => {
    if (!on || held.version === version) return;
    let live = true;
    void apiGet<{ steps: unknown }>(inboxUrl(`/launch/${encodeURIComponent(launchId)}/steps`, 'detail=1', machine)).then((answer) => {
      const turn = readInboxRunSteps(answer.steps);
      if (!live || !turn) return;
      setHeld({ version, byN: new Map(turn.steps.map((step) => [step.n, { output: step.output, diff: step.diff, text: step.text }])) });
    }).catch(() => {});
    return () => { live = false; };
  }, [launchId, machine, on, version, held.version]);
  return held.byN;
}

type Kind = 'thought' | 'read' | 'search' | 'edit' | 'command' | 'agents' | 'words' | 'other';
const AGENT_VERB = /\bplannotator\s+inbox\s+coordinator\s+([a-z-]+)/;

function kindOf(step: InboxRunStep): { kind: Kind; verb?: string } {
  const { label } = step;
  if (label === 'Thinking') return { kind: 'thought' };
  if (label === 'Writing') return { kind: 'words' };
  if (label.startsWith('Ran ')) {
    const verb = AGENT_VERB.exec(step.body ?? label)?.[1];
    return verb ? { kind: 'agents', verb } : { kind: 'command' };
  }
  if (/^(Read|Listed) /.test(label)) return { kind: 'read' };
  if (label.startsWith('Searched for ')) return { kind: 'search' };
  if (/^(Edited|Wrote) /.test(label)) return { kind: 'edit' };
  return { kind: 'other' };
}

interface Group { key: number; kind: Kind; verb?: string; steps: InboxRunStep[] }

function groups(steps: InboxRunStep[]): Group[] {
  const out: Group[] = [];
  for (const step of steps) {
    const { kind, verb } = kindOf(step);
    if (kind === 'words') continue;
    const last = out.at(-1);
    if (last && last.kind === kind && last.verb === verb && kind !== 'thought' && kind !== 'other') last.steps.push(step);
    else out.push({ key: step.n, kind, verb, steps: [step] });
  }
  return out;
}

const PAST: [RegExp, string][] = [
  [/^Running /, 'Ran '], [/^Reading /, 'Read '], [/^Searching /, 'Searched '], [/^Checking /, 'Checked '], [/^Building /, 'Built '],
  [/^Installing /, 'Installed '], [/^Listing /, 'Listed '], [/^Saving /, 'Saved '], [/^Pushing /, 'Pushed '], [/^Getting /, 'Got '],
  [/^Working on /, 'Worked on '], [/^Looking /, 'Looked '], [/^Fetching /, 'Fetched '], [/^Editing /, 'Edited '], [/^Starting /, 'Started '],
  [/^Sending /, 'Sent '], [/^Updating /, 'Updated '], [/^Finding /, 'Found '], [/^Messaging /, 'Messaged '], [/^Using /, 'Used '],
];
const past = (words: string) => PAST.reduce((w, [from, to]) => w.replace(from, to), words);

const quoted = (body: string, flag: string) => new RegExp(`--${flag}\\s+(?:"([^"]+)"|'([^']+)'|(\\S+))`).exec(body)?.slice(1).find(Boolean);

function agentWords(verb: string | undefined, steps: InboxRunStep[]): string {
  const n = steps.length;
  const name = n === 1 ? quoted(steps[0]!.body ?? '', 'name') : undefined;
  switch (verb) {
    case 'start': return n === 1 ? `Started ${name ?? 'an agent'}` : `Started ${n} agents`;
    case 'tell': return n === 1 ? 'Told an agent' : `Told agents ${n} times`;
    case 'ask': return 'Asked you';
    case 'stop': case 'close': return n === 1 ? 'Stopped an agent' : `Stopped ${n} agents`;
    case 'review': return 'Reviewed a change';
    default: return n === 1 ? (steps[0]!.description || 'Checked on its agents') : `Checked on its agents ${n} times`;
  }
}

/** Gemini's thoughts start with a bold subject: that is the row; the rest opens. */
function thought(step: InboxRunStep): { title: string; rest: string } {
  if (step.title) return { title: step.title.replace(/[.:]$/, ''), rest: (step.text ?? '').replace(/^\s*\*\*.+?\*\*\s*/, '').trim() };
  const text = (step.text || step.body || step.detail || '').trim();
  const subject = /^\*\*(.+?)\*\*\s*/.exec(text);
  if (subject) return { title: subject[1]!.replace(/[.:]$/, ''), rest: text.slice(subject[0].length) };
  const first = /^(.{1,90}?[.!?])(\s|$)/.exec(text)?.[1] ?? text.slice(0, 90);
  return { title: first, rest: text.slice(first.length).trim() };
}

const fileOf = (label: string) => label.replace(/^(Read|Listed|Edited|Wrote) /, '');

function groupWords(g: Group, live: boolean): string {
  const n = g.steps.length;
  const one = g.steps[0]!;
  switch (g.kind) {
    case 'thought': return thought(one).title || 'Thought';
    case 'read': return n === 1 ? one.label : `Read ${n} files`;
    case 'search': return n === 1 ? one.label : `Searched ${n} times`;
    case 'edit': return n === 1 ? one.label : `Edited ${n} files`;
    case 'agents': return agentWords(g.verb, g.steps);
    case 'command': return n === 1 ? (live && one.end === undefined ? chatAction(one) : past(chatAction(one))) : `Ran ${n} commands`;
    default: return live && one.end === undefined ? chatAction(one) : past(chatAction(one));
  }
}

function counts(steps: InboxRunStep[]): string | null {
  let add = 0, del = 0;
  for (const step of steps) {
    const m = /\+(\d+)\s*[−-](\d+)/.exec(step.detail ?? '');
    if (m) { add += Number(m[1]); del += Number(m[2]); }
  }
  return add || del ? `+${add} −${del}` : null;
}

/** A unified patch's lines, without its file headers: hunks read as a quiet `@@` line. */
function patchLines(patch: string): { sign: ' ' | '+' | '-' | '@'; text: string }[] {
  return patch.replace(/\n$/, '').split('\n').filter((line) => !/^(?:---|\+\+\+|diff |index )/.test(line)).map((line) => {
    const first = line[0];
    if (first === '@') return { sign: '@' as const, text: line.replace(/^@@.*?@@\s?/, '') || '⋯' };
    if (first === '+' || first === '-') return { sign: first, text: line.slice(1) };
    return { sign: ' ' as const, text: line.startsWith(' ') ? line.slice(1) : line };
  });
}

function Detail({ step, kind }: { step: InboxRunStep; kind: Kind }): ReactNode {
  if (kind === 'thought') {
    const { rest } = thought(step);
    return rest ? <p className="ib-wl-thought" dir="auto">{rest}</p> : null;
  }
  if (kind === 'edit' && step.diff) {
    return (
      <div className="ib-wl-code ib-wl-diff" data-wl-diff="">
        {patchLines(step.diff).map((line, i) => (
          <div key={i} data-sign={line.sign === ' ' ? undefined : line.sign}><span aria-hidden="true">{line.sign === '@' ? '' : line.sign}</span>{line.text || ' '}</div>
        ))}
      </div>
    );
  }
  if (kind === 'command' || kind === 'agents') {
    if (!step.body && !step.output) return null;
    return (
      <div className="ib-wl-code" data-wl-out="">
        {step.body && <div className="ib-wl-cmd">{step.body}</div>}
        {step.output && <div className="ib-wl-output">{step.output}</div>}
      </div>
    );
  }
  if (kind === 'search' && step.output) return <div className="ib-wl-code" data-wl-out=""><div className="ib-wl-output">{step.output}</div></div>;
  return null;
}

const hasDetail = (step: InboxRunStep, kind: Kind) => kind === 'thought' ? !!thought(step).rest : kind === 'edit' ? !!step.diff
  : kind === 'command' || kind === 'agents' ? !!(step.body || step.output) : kind === 'search' ? !!step.output : false;

function Row({ open, onToggle, words, end, failed, current, quiet, children }: {
  open: boolean; onToggle: (() => void) | null; words: ReactNode; end?: ReactNode; failed?: boolean; current?: boolean; quiet?: boolean; children?: ReactNode;
}) {
  const id = useId();
  const inner = (
    <>
      <span className="ib-wl-words" dir="auto">{words}</span>
      {end && <span className="ib-wl-end">{end}</span>}
      {onToggle && <Icon name={open ? 'chevU' : 'chevD'} size={14} className="ib-wl-chev" />}
    </>
  );
  return (
    <li data-wl-row="" data-failed={failed ? '' : undefined} data-current={current ? '' : undefined} data-quiet={quiet ? '' : undefined}>
      {onToggle ? (
        <button type="button" className="ib-wl-row" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>{inner}</button>
      ) : <div className="ib-wl-row">{inner}</div>}
      {open && children && <div id={id} className="ib-wl-open">{children}</div>}
    </li>
  );
}

function took(steps: InboxRunStep[], now: number): string | null {
  const start = steps[0]!.at, end = steps.at(-1)!.end;
  const ms = (end ?? now) - start;
  return ms >= 2000 ? stepTime(ms) : null;
}

function GroupRow({ g, live, now, isOpen, toggle }: { g: Group; live: boolean; now: number; isOpen: (key: string) => boolean; toggle: (key: string) => void }) {
  const one = g.steps.length === 1 ? g.steps[0]! : null;
  const running = live && g.steps.some((s) => s.end === undefined);
  const timed = g.kind === 'command' || g.kind === 'agents' ? (running ? 'now' : took(g.steps, now)) : running ? 'now' : null;
  const end = [g.kind === 'edit' ? counts(g.steps) : null, timed].filter(Boolean).join('  ') || undefined;
  const key = `g${g.key}`;
  const failed = g.steps.some((s) => s.failed);
  if (one) {
    const detail = hasDetail(one, g.kind);
    return (
      <Row open={isOpen(key)} onToggle={detail ? () => toggle(key) : null} words={groupWords(g, live)} end={end} failed={failed} current={running} quiet={g.kind === 'thought'}>
        <Detail step={one} kind={g.kind} />
      </Row>
    );
  }
  return (
    <Row open={isOpen(key)} onToggle={() => toggle(key)} words={groupWords(g, live)} end={end} failed={failed} current={running}>
      <ul className="ib-wl-sub">
        {g.steps.map((step) => {
          const k = `s${step.n}`;
          const detail = hasDetail(step, g.kind);
          const words = g.kind === 'read' || g.kind === 'edit' ? fileOf(step.label) : g.kind === 'search' ? step.label.replace(/^Searched for /, '')
            : g.kind === 'agents' ? agentWords(g.verb, [step]) : step.description || step.label.replace(/^Ran /, '');
          const stepEnd = g.kind === 'edit' ? counts([step]) : g.kind === 'command' ? (live && step.end === undefined ? 'now' : took([step], now)) : null;
          return (
            <Row key={step.n} open={isOpen(k)} onToggle={detail ? () => toggle(k) : null} words={words} end={stepEnd ?? undefined} failed={step.failed}>
              <Detail step={step} kind={g.kind} />
            </Row>
          );
        })}
      </ul>
    </Row>
  );
}

const PLAN_STATUS = { pending: 'todo', in_progress: 'doing', completed: 'done' } as const;

function Checklist({ items }: { items: { step: string; status: InboxStepsWire['steps'][number]['status'] }[] }) {
  const done = items.filter((s) => s.status === 'done').length;
  const [open, setOpen] = useState(false);
  return (
    <Row open={open} onToggle={() => setOpen(!open)} words="Checklist" end={`${done} of ${items.length}`}>
      <ul className="ib-wl-list">
        {items.map((s, i) => (
          <li key={i} data-step-status={s.status}><StepGlyph status={s.status} /><span dir="auto">{s.step}</span></li>
        ))}
      </ul>
    </Row>
  );
}

const planItems = (plan: InboxRunPlanEntry[]) => plan.map((entry) => ({ step: entry.content, status: PLAN_STATUS[entry.status] }));

const PACE_MS = 1150;
/** Groups a long log shows before its "N steps before these" row. */
const SHOWN = 10;

/**
 * A turn's log. `live`: the turn is under way (it sits at the chat's end); otherwise it stands above the reply it led to.
 */
export function WorkLog({ thread, launchId, machine, live, reply = null, look, lists }: {
  thread: string; launchId: string; machine: string | null; live: boolean; reply?: string | null; look: WorkLogLook; lists?: readonly InboxStepsWire[];
}) {
  const raw = useRunSteps(launchId, machine, live, reply);
  const ticking = live && !!raw && raw.ended_at === undefined;
  useSecondClock(ticking);
  const second = ticking ? Math.floor(inboxNow(machine) / 1000) : 0;
  const paced = useMemo(() => ({ turn: raw, now: second * 1000 }), [raw, second]);
  const { turn, now } = usePaced<{ turn: InboxRunSteps | null; now: number }>(paced, PACE_MS);
  const open = useOpen(thread, look === 'b' && !!raw && raw.ended_at === undefined);
  const paced0 = paced.turn;
  const detail = useDetail(launchId, machine, open && !!paced0, paced0 ? `${paced0.turn_at}:${paced0.count}:${paced0.ended_at ?? ''}:${paced0.steps.filter((s) => s.end !== undefined).length}` : '');
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  if (!turn || !turn.steps.length) return null;
  const over = turn.ended_at !== undefined;
  // A: while the turn runs the line above the box speaks; the log shows here once opened, or once the turn is over.
  if (!over && !open && look === 'a') return null;
  const all = groups(detail.size ? turn.steps.map((step) => ({ ...step, ...detail.get(step.n) })) : turn.steps);
  const earlier = turn.count - turn.steps.length;
  const ms = (turn.ended_at ?? now) - turn.turn_at;
  const head = over ? `Worked for ${stepTime(ms)} · ${stepCount(turn.count)}` : `Working for ${stepTime(ms)} · ${stepCount(turn.count)}`;
  const toggle = (key: string) => setShown((was) => {
    const next = new Set(was);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const list = turn.plan?.length ? planItems(turn.plan) : lists?.find((l) => l.steps.length)?.steps.map((s) => ({ step: s.step, status: s.status }));
  // A long turn reads from its end: the newest groups, and the rest behind one row.
  const hidden = all.length > SHOWN + 2 && !shown.has('earlier') ? all.length - SHOWN : 0;
  const hiddenSteps = all.slice(0, hidden).reduce((sum, g) => sum + g.steps.length, 0) + earlier;
  return (
    <section className="ib-wl" data-work-log={over ? 'over' : 'live'} data-open={open ? '' : undefined} aria-label="Work">
      <button type="button" className="ib-wl-head" aria-expanded={open} onClick={() => workLogOpen.set(thread, !open)}>
        <span>{head}</span>
        <Icon name={open ? 'chevU' : 'chevD'} size={14} className="ib-wl-chev" />
      </button>
      {open && (
        <ul className="ib-wl-body">
          {hidden > 0 ? (
            <Row open={false} onToggle={() => toggle('earlier')} words={`${stepCount(hiddenSteps)} before these`} quiet />
          ) : earlier > 0 && <li className="ib-wl-earlier">{stepCount(earlier)} before these, not kept</li>}
          {all.slice(hidden).map((g) => <GroupRow key={g.key} g={g} live={!over} now={now} isOpen={(k) => shown.has(k)} toggle={toggle} />)}
          {list && <Checklist items={list} />}
        </ul>
      )}
    </section>
  );
}
