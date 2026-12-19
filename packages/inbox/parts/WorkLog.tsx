/**
 * A coordinator's turns, in the chat where they happened (docs/agent-guides/inbox-coordinator.md, "The work log").
 * While it works: "Working for 9 s" and at most three lines (checklist, current thought, newest step); a press opens
 * the whole log. The moment the turn ends it folds to "Worked for 30 s", which opens to the checklist and one sentence
 * per stretch of steps, each opening to its steps. Every arrow stands at the right end of its line. Finished turns are
 * kept by the Inbox that runs the agent (data/runTurns.ts); each one's steps are read when its log opens.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { InboxMessageWire, InboxStepStatus, InboxStepsWire } from '@plannotator/core/inbox-types';
import { INBOX_RUN_OUTPUT_MAX, readInboxRunSteps, type InboxRunPlanEntry, type InboxRunStep, type InboxRunSteps, type InboxRunTurnSummary } from '@plannotator/core/inbox-run-steps';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { Icon, type IconName } from '../icons';
import { apiGet } from '../api';
import { inboxUrl } from '../inboxUrl';
import { inboxNow, useRunSteps } from '../data/runSteps';
import { readRunTurn, useRunTurns } from '../data/runTurns';
import { runAction } from './runAction';
import { stepTime, useSecondClock } from './RunSteps';
import { usePaced } from './ChatWork';
import './workLog.css';

/** Which logs are open, per turn: a turn that ends starts folded, whatever its live log was. */
const opened = new Map<string, boolean>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
const setOpen = (key: string, open: boolean) => {
  opened.delete(key);
  opened.set(key, open);
  if (opened.size > 200) opened.delete(opened.keys().next().value!);
  for (const l of listeners) l();
};
const useOpen = (key: string) => useSyncExternalStore(subscribe, () => opened.get(key) ?? false);

/** Threads whose live log shows in the chat: there it stands for the line above the box (WorkLine.tsx). */
const showing = new Map<string, number>();
const addShowing = (thread: string, by: 1 | -1) => {
  const n = (showing.get(thread) ?? 0) + by;
  if (n > 0) showing.set(thread, n); else showing.delete(thread);
  for (const l of listeners) l();
};
export const useWorkLogShowing = (thread: string | undefined) => useSyncExternalStore(subscribe, () => !!thread && showing.has(thread));

type Detail = Pick<InboxRunStep, 'output' | 'diff' | 'text'>;

/** Each step's detail stays out of frames: read with `?detail=1` only while the log is open, again when there is more. */
function useDetail(launchId: string, machine: string | null, turnAt: number, on: boolean, version: string): Map<number, Detail> {
  const [held, setHeld] = useState<{ version: string; byN: Map<number, Detail> }>({ version: '', byN: new Map() });
  useEffect(() => {
    if (!on || held.version === version) return;
    let live = true;
    void apiGet<{ steps: unknown }>(inboxUrl(`/launch/${encodeURIComponent(launchId)}/steps`, `detail=1&turn=${turnAt}`, machine)).then((answer) => {
      const turn = readInboxRunSteps(answer.steps);
      if (!live || turn?.turn_at !== turnAt) return;
      setHeld({ version, byN: new Map(turn.steps.map((step) => [step.n, { output: step.output, diff: step.diff, text: step.text }])) });
    }).catch(() => {});
    return () => { live = false; };
  }, [launchId, machine, turnAt, on, version, held.version]);
  return held.byN;
}

type Kind = 'thought' | 'read' | 'search' | 'edit' | 'command' | 'agents' | 'words' | 'plan' | 'other';
const AGENT_VERB = /\bplannotator\s+inbox\s+coordinator\s+([a-z-]+)/;

function kindOf(step: InboxRunStep): { kind: Kind; verb?: string } {
  const { label } = step;
  if (label === 'Thinking') return { kind: 'thought' };
  if (label === 'Writing') return { kind: 'words' };
  // The checklist row says it: an update of it is no step of its own.
  if (label === 'Updated its checklist' || label === 'Used steps') return { kind: 'plan' };
  if (label.startsWith('Ran ')) {
    const verb = AGENT_VERB.exec(step.body ?? label)?.[1];
    return verb ? { kind: 'agents', verb } : { kind: 'command' };
  }
  if (/^(Read|Listed) /.test(label)) return { kind: 'read' };
  if (label.startsWith('Searched ')) return { kind: 'search' };
  if (/^(Edited|Wrote) /.test(label)) return { kind: 'edit' };
  return { kind: 'other' };
}

const ICON: Record<Kind, IconName> = { plan: 'todo', thought: 'comment', read: 'eye', search: 'search', edit: 'pen', command: 'terminal', agents: 'user', words: 'reply', other: 'puzzle' };

// The agent's own words for a step are an order ("Check the changelog"): said done, or under way.
const IRREGULAR: Record<string, [string, string]> = {
  run: ['Ran', 'Running'], see: ['Saw', 'Seeing'], tell: ['Told', 'Telling'], read: ['Read', 'Reading'], find: ['Found', 'Finding'],
  get: ['Got', 'Getting'], write: ['Wrote', 'Writing'], make: ['Made', 'Making'], build: ['Built', 'Building'], set: ['Set', 'Setting'],
  put: ['Put', 'Putting'], go: ['Went', 'Going'], take: ['Took', 'Taking'], give: ['Gave', 'Giving'], send: ['Sent', 'Sending'],
  begin: ['Began', 'Beginning'], show: ['Showed', 'Showing'], stop: ['Stopped', 'Stopping'], ship: ['Shipped', 'Shipping'],
  drop: ['Dropped', 'Dropping'], plan: ['Planned', 'Planning'], tag: ['Tagged', 'Tagging'], cut: ['Cut', 'Cutting'], keep: ['Kept', 'Keeping'],
  leave: ['Left', 'Leaving'], ask: ['Asked', 'Asking'], list: ['Listed', 'Listing'], open: ['Opened', 'Opening'],
};
function tensed(words: string, running: boolean): string {
  const m = /^([A-Za-z]+)(\b.*)$/s.exec(words);
  if (!m) return words;
  const [, verb, rest] = m;
  const low = verb!.toLowerCase();
  if (/(ed|ing)$/.test(low) && low.length > 4) return words;
  const known = IRREGULAR[low];
  let out: string;
  if (known) out = known[running ? 1 : 0];
  else if (running) out = low.endsWith('ie') ? `${low.slice(0, -2)}ying` : /[^e]e$/.test(low) ? `${low.slice(0, -1)}ing` : `${low}ing`;
  else out = low.endsWith('e') ? `${low}d` : /[^aeiou]y$/.test(low) ? `${low.slice(0, -1)}ied` : `${low}ed`;
  return out[0]!.toUpperCase() + out.slice(1) + rest;
}

const quoted = (body: string, flag: string) => new RegExp(`--${flag}\\s+(?:"([^"]+)"|'([^']+)'|(\\S+))`).exec(body)?.slice(1).find(Boolean);
const fileOf = (label: string) => label.replace(/^(Read|Listed|Edited|Wrote) /, '');
const firstLine = (text: string) => text.split('\n')[0]!.trim();

/** A step in its own words: present while it runs, past once done. Null for a command with no words of its own (its command shows instead). */
function stepWords(step: InboxRunStep, kind: Kind, verb: string | undefined, running: boolean): string | null {
  switch (kind) {
    case 'thought': return running ? 'Thinking' : step.title ?? 'Thought';
    case 'read': return `${running ? 'Reading' : 'Read'} ${fileOf(step.label)}`;
    case 'search': return running ? step.label.replace(/^Searched/, 'Searching') : step.label;
    case 'edit': return `${running ? 'Editing' : 'Edited'} ${fileOf(step.label)}`;
    case 'words': return running ? 'Writing the answer' : 'Wrote the answer';
    case 'agents': {
      if (step.description) return tensed(step.description, running);
      const name = quoted(step.body ?? '', 'name');
      if (verb === 'start') return `${running ? 'Starting' : 'Started'} ${name ?? 'an agent'}`;
      if (verb === 'tell') return running ? 'Telling an agent' : 'Told an agent';
      return running ? 'Checking on its agents' : 'Checked on its agents';
    }
    case 'command': return step.description ? tensed(step.description, running) : null;
    default: return tensed(step.description || runAction(step).replace(/^Using /, 'Use '), running);
  }
}

interface Group { key: number; steps: InboxRunStep[] }

/** Stretches of steps: the agent's words end one, a new thought begins one (agy's checklist updates are not steps here). */
function stretches(steps: InboxRunStep[]): Group[] {
  const out: Group[] = [];
  let open: Group | null = null;
  for (const step of steps) {
    const { kind } = kindOf(step);
    if (kind === 'plan') continue;
    if (kind === 'words') { open = null; continue; }
    if (!open || (kind === 'thought' && open.steps.length)) out.push((open = { key: step.n, steps: [] }));
    open.steps.push(step);
  }
  return out;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many.replace('#', String(n)));

/** One sentence for a stretch: each kind of thing it did, in the order it first did it. Thoughts are not counted. */
function sentence(steps: InboxRunStep[]): string {
  const counts = new Map<string, { n: number; files: Set<string>; verb?: string }>();
  for (const step of steps) {
    const { kind, verb } = kindOf(step);
    if (kind === 'thought' || kind === 'words') continue;
    const key = kind === 'agents' ? `agents:${verb === 'start' || verb === 'tell' ? verb : 'other'}` : kind;
    const held = counts.get(key) ?? { n: 0, files: new Set<string>(), verb };
    held.n += 1;
    if (kind === 'edit' || kind === 'read') held.files.add(fileOf(step.label));
    counts.set(key, held);
  }
  const parts = [...counts].map(([key, { n, files }]) => {
    switch (key) {
      case 'read': return files.size === 1 ? `read ${[...files][0]}` : `read ${files.size} files`;
      case 'search': return n === 2 ? 'searched twice' : plural(n, 'searched once', 'searched # times');
      case 'edit': return files.size === 1 ? `edited ${[...files][0]}` : `edited ${files.size} files`;
      case 'command': return plural(n, 'ran 1 command', 'ran # commands');
      case 'agents:start': return plural(n, 'started an agent', 'started # agents');
      case 'agents:tell': return plural(n, 'told an agent', 'told agents # times');
      case 'agents:other': return 'checked on its agents';
      default: return plural(n, 'used a tool', 'used # tools');
    }
  });
  if (!parts.length) return plural(steps.length, 'Thought', 'Thought # times');
  const text = parts.join(', ');
  return text[0]!.toUpperCase() + text.slice(1);
}

function counts(steps: InboxRunStep[]): string | null {
  let add = 0, del = 0;
  for (const step of steps) {
    const m = /\+(\d+)\s*[−-](\d+)/.exec(step.detail ?? '');
    if (m) { add += Number(m[1]); del += Number(m[2]); }
  }
  return add || del ? `+${add} −${del}` : null;
}

function patchLines(patch: string): { sign: ' ' | '+' | '-' | '@'; text: string }[] {
  const lines = patch.replace(/\n$/, '').split('\n').filter((line) => !/^(?:---|\+\+\+|diff |index )/.test(line));
  if (lines[0]?.startsWith('@@')) lines.shift();
  return lines.map((line) => {
    const first = line[0];
    if (first === '@') return { sign: '@' as const, text: line.replace(/^@@.*?@@\s?/, '') || '⋯' };
    if (first === '+' || first === '-') return { sign: first, text: line.slice(1) };
    return { sign: ' ' as const, text: line.startsWith(' ') ? line.slice(1) : line };
  });
}

/** A command's output reads from its newest end, as a terminal does. */
function Output({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [text]);
  const cut = text.length >= INBOX_RUN_OUTPUT_MAX - 1;
  return (
    <>
      {cut && <div className="ib-wl-cut">Earlier output not shown</div>}
      <div className="ib-wl-out" ref={ref} data-wl-out="">{cut ? text.slice(text.indexOf('\n') + 1) : text}</div>
    </>
  );
}

function Detail({ step, kind }: { step: InboxRunStep; kind: Kind }): ReactNode {
  if (kind === 'thought') {
    const text = (step.text ?? '').replace(/^\s*\*\*.+?\*\*\s*/, '').trim() || step.detail;
    return text ? <p className="ib-wl-thought" dir="auto">{text}</p> : null;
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
  if (kind === 'command' || kind === 'agents' || kind === 'search' || kind === 'other') {
    const command = (kind === 'command' || kind === 'agents') && step.description ? step.body : undefined;
    if (!command && !step.output) return null;
    return (
      <div className="ib-wl-code">
        {command && <div className="ib-wl-cmd">{command}</div>}
        {step.output && <Output text={step.output} />}
      </div>
    );
  }
  return null;
}

function hasDetail(step: InboxRunStep, kind: Kind): boolean {
  if (kind === 'thought') return !!(step.text || step.detail);
  if (kind === 'edit') return !!step.diff;
  if (kind === 'command' || kind === 'agents') return !!((step.description && step.body) || step.output);
  return !!step.output;
}

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** One line: a mark, its words, anything that belongs to the words, then at the right end its time and arrow (shown on hover). */
function Row({ icon, words, after, at, title, open, onToggle, failed, live, level, children }: {
  icon?: IconName | ReactNode; words: ReactNode; after?: ReactNode; at?: string; title?: string; open: boolean; onToggle: (() => void) | null;
  failed?: boolean; live?: boolean; level: 'group' | 'step'; children?: ReactNode;
}) {
  const id = useId();
  const inner = (
    <>
      {icon && <span className="ib-wl-mark" aria-hidden="true">{typeof icon === 'string' ? <Icon name={icon as IconName} size={16} /> : icon}</span>}
      <span className="ib-wl-words" dir="auto" data-live={live ? '' : undefined}>{words}</span>
      {after && <span className="ib-wl-after">{after}</span>}
      <span className="ib-wl-end">
        {at && <time title={title}>{at}</time>}
        {onToggle && <Icon name={open ? 'chevD' : 'chevR'} size={14} className="ib-wl-chev" />}
      </span>
    </>
  );
  return (
    <li data-wl-row={level} data-open={open ? '' : undefined} data-failed={failed ? '' : undefined}>
      {onToggle ? (
        <button type="button" className="ib-wl-row" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>{inner}</button>
      ) : <div className="ib-wl-row">{inner}</div>}
      {open && children && <div id={id} className="ib-wl-open">{children}</div>}
    </li>
  );
}

function StepRow({ step, live, isOpen, toggle }: { step: InboxRunStep; live: boolean; isOpen: (k: string) => boolean; toggle: (k: string) => void }) {
  const { kind, verb } = kindOf(step);
  const running = live && step.end === undefined;
  const words = stepWords(step, kind, verb, running);
  const key = `s${step.n}`;
  const detail = hasDetail(step, kind);
  const shown = kind === 'thought' && !running
    ? <><strong>{words}</strong>{(step.text || step.detail) && <span className="ib-wl-soft"> {firstLine((step.text ?? step.detail ?? '').replace(/^\s*\*\*.+?\*\*\s*/, ''))}</span>}</>
    : words ?? <code className="ib-wl-inline">{firstLine(step.body ?? step.label.replace(/^Ran /, ''))}</code>;
  const took = step.end !== undefined ? stepTime(step.end - step.at) : undefined;
  return (
    <Row level="step" icon={ICON[kind]} words={shown} after={kind === 'edit' ? counts([step]) : undefined} at={clock(step.at)} title={took}
      open={isOpen(key)} onToggle={detail ? () => toggle(key) : null} failed={step.failed} live={running}>
      <Detail step={step} kind={kind} />
    </Row>
  );
}

const PLAN_STATUS: Record<InboxRunPlanEntry['status'], InboxStepStatus> = { pending: 'todo', in_progress: 'doing', completed: 'done' };
type Item = { step: string; status: InboxStepStatus };

function checklistWords(items: Item[]): string {
  const done = items.filter((s) => s.status === 'done').length;
  const now = items.find((s) => s.status === 'doing') ?? items.find((s) => s.status === 'todo' || s.status === 'waiting');
  return now ? `${done} of ${items.length} · ${now.step}` : `All ${items.length} done`;
}

function Checklist({ items, at, isOpen, toggle }: { items: Item[]; at?: string; isOpen: (k: string) => boolean; toggle: (k: string) => void }) {
  return (
    <Row level="group" icon="todo" words={checklistWords(items)} at={at} open={isOpen('checklist')} onToggle={() => toggle('checklist')}>
      <ul className="ib-wl-list">
        {items.map((s, i) => <li key={i} data-step-status={s.status}><StepGlyph status={s.status} /><span dir="auto">{s.step}</span></li>)}
      </ul>
    </Row>
  );
}

/** The live log's room: it follows new rows only while the reader is at its end. */
function Follow({ children, on }: { children: ReactNode; on: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && on && atEnd.current) el.scrollTop = el.scrollHeight;
  });
  return (
    <div ref={ref} className={on ? 'ib-wl-scroll' : undefined} onScroll={(e) => {
      const el = e.currentTarget;
      atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
    }}>{children}</div>
  );
}

/** Soft sweep through the newest line's words, paused while it is off screen. */
function useSweep(on: boolean) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!on || !el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([entry]) => el.toggleAttribute('data-wl-away', !entry?.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [on]);
  return ref;
}

const PACE_MS = 1150;

/** A row someone opened or closed; otherwise a live log keeps its newest stretch open. */
function useLogState(over: boolean) {
  const [pressed, setPressed] = useState<ReadonlyMap<string, boolean>>(new Map());
  return (steps: InboxRunStep[]) => {
    const lastGroup = `g${stretches(steps).at(-1)?.key}`;
    const opens = (was: ReadonlyMap<string, boolean>, k: string) => was.get(k) ?? (!over && k === lastGroup);
    const isOpen = (k: string) => opens(pressed, k);
    const toggle = (k: string) => setPressed((was) => new Map(was).set(k, !opens(was, k)));
    return { isOpen, toggle };
  };
}

const planItems = (turn: InboxRunSteps, lists?: readonly InboxStepsWire[]): Item[] | null =>
  turn.plan?.length ? turn.plan.map((e) => ({ step: e.content, status: PLAN_STATUS[e.status] }))
    : lists?.find((l) => l.steps.length)?.steps.map((s) => ({ step: s.step, status: s.status })) ?? null;

/** A turn's checklist and its stretches, each opening to its steps. */
function Body({ turn, steps, over, items, isOpen, toggle }: {
  turn: InboxRunSteps; steps: InboxRunStep[]; over: boolean; items: Item[] | null; isOpen: (k: string) => boolean; toggle: (k: string) => void;
}) {
  const earlier = turn.count - turn.steps.length;
  return (
    <ul className="ib-wl-body">
      {items && <Checklist items={items} at={clock(turn.turn_at)} isOpen={isOpen} toggle={toggle} />}
      {earlier > 0 && <li className="ib-wl-earlier">{plural(earlier, '1 earlier step', '# earlier steps')} not kept</li>}
      {stretches(steps).map((g) => {
        const k = `g${g.key}`;
        const only = g.steps.length === 1 ? g.steps[0]! : null;
        if (only) return <StepRow key={k} step={only} live={!over} isOpen={isOpen} toggle={toggle} />;
        return (
          <Row key={k} level="group" icon="layers" words={sentence(g.steps)} at={clock(g.steps[0]!.at)} open={isOpen(k)} onToggle={() => toggle(k)}>
            <ul className="ib-wl-sub">
              {g.steps.map((step) => <StepRow key={step.n} step={step} live={!over} isOpen={isOpen} toggle={toggle} />)}
            </ul>
          </Row>
        );
      })}
    </ul>
  );
}

function Head({ words, open, onPress }: { words: string; open: boolean; onPress: () => void }) {
  return (
    <button type="button" className="ib-wl-head" aria-expanded={open} onClick={onPress}>
      <span className="ib-wl-words">{words}</span>
      <span className="ib-wl-end"><Icon name={open ? 'chevD' : 'chevR'} size={14} className="ib-wl-chev" /></span>
    </button>
  );
}

/** The turn under way: three quiet lines, only the newest moving; opened, the whole log so far, following its end. */
function LiveLog({ thread, launchId, machine, lists }: { thread: string; launchId: string; machine: string | null; lists?: readonly InboxStepsWire[] }) {
  const raw = useRunSteps(launchId, machine, true, null);
  const ticking = !!raw && raw.ended_at === undefined;
  useSecondClock(ticking);
  const second = ticking ? Math.floor(inboxNow(machine) / 1000) : 0;
  const paced = useMemo(() => ({ turn: raw, now: second * 1000 }), [raw, second]);
  const { turn, now } = usePaced<{ turn: InboxRunSteps | null; now: number }>(paced, PACE_MS);
  const key = `${thread}:${turn?.turn_at ?? 0}:live`;
  const open = useOpen(key);
  const detail = useDetail(launchId, machine, turn?.turn_at ?? 0, open && !!turn,
    turn ? `${turn.turn_at}:${turn.count}:${turn.steps.filter((s) => s.end !== undefined).length}` : '');
  const state = useLogState(false);
  const sweep = useSweep(!open);
  const shows = !!turn && turn.ended_at === undefined;
  useEffect(() => {
    if (!shows) return;
    addShowing(thread, 1);
    return () => addShowing(thread, -1);
  }, [thread, shows]);
  if (!turn || !shows) return null;
  const steps = detail.size ? turn.steps.map((step) => ({ ...step, ...detail.get(step.n) })) : turn.steps;
  const items = planItems(turn, lists);
  const head = `Working for ${stepTime(Math.max(now - turn.turn_at, 1000))}`;

  if (!open && !steps.length) return <LogHead words={head} />;
  if (!open) {
    const thought = steps.findLast((s) => s.label === 'Thinking');
    const last = steps.at(-1)!;
    const newest = last.label === 'Thinking' && last.end === undefined ? last : steps.findLast((s) => s.label !== 'Thinking' && kindOf(s).kind !== 'plan') ?? last;
    const nk = kindOf(newest);
    const running = newest.end === undefined;
    const newestWords = stepWords(newest, nk.kind, nk.verb, running) ?? `${running ? 'Running' : 'Ran'} ${firstLine(newest.body ?? '')}`;
    return (
      <section className="ib-wl" data-work-log="live" aria-label="Work">
        <button type="button" className="ib-wl-live" aria-expanded={false} onClick={() => setOpen(key, true)}>
          <span className="ib-wl-head"><span className="ib-wl-words">{head}</span><span className="ib-wl-end"><Icon name="chevR" size={14} className="ib-wl-chev" /></span></span>
          {items && <span className="ib-wl-line"><span className="ib-wl-mark"><Icon name="todo" size={16} /></span><span className="ib-wl-words">{checklistWords(items)}</span></span>}
          {thought?.title && <span className="ib-wl-line" data-quiet=""><span className="ib-wl-mark"><Icon name="comment" size={16} /></span><span className="ib-wl-words">{thought.title}</span></span>}
          {!(newest === thought && !running) && (
            <span className="ib-wl-line">
              <span className="ib-wl-mark"><Icon name={ICON[nk.kind]} size={16} /></span>
              <span className="ib-wl-words" key={newest.n}><span ref={sweep as React.RefObject<HTMLSpanElement>} className="ib-wl-sweep" data-wl-sweep={running ? '' : undefined}>{newestWords}</span></span>
            </span>
          )}
        </button>
      </section>
    );
  }
  return (
    <section className="ib-wl" data-work-log="live" data-open="" aria-label="Work">
      <Head words={head} open onPress={() => setOpen(key, false)} />
      <Follow on><Body turn={turn} steps={steps} over={false} items={items} {...state(steps)} /></Follow>
    </section>
  );
}

const LogHead = ({ words }: { words: string }) => (
  <section className="ib-wl" data-work-log="live" aria-label="Work">
    <div className="ib-wl-live"><span className="ib-wl-head"><span className="ib-wl-words">{words}</span></span></div>
  </section>
);

/** A Send is out and its turn has not begun: the log stands where it will, so the turn's start moves nothing. */
function SendLog({ machine }: { machine: string | null }) {
  const [from] = useState(() => inboxNow(machine));
  useSecondClock(true);
  return <LogHead words={`Working for ${stepTime(Math.max(inboxNow(machine) - from, 1000))}`} />;
}

const READS_AT_ONCE = 6;

/** Finished turns at one place in the chat: one "Worked for" line, their steps read when it opens. */
function DoneLog({ thread, launchId, machine, turns }: { thread: string; launchId: string; machine: string | null; turns: readonly InboxRunTurnSummary[] }) {
  const key = `${thread}:${turns[0]!.turn_at}:over`;
  const open = useOpen(key);
  const [read, setRead] = useState<{ at: string; turns: InboxRunSteps[] } | null>(null);
  const want = turns.map((t) => `${t.turn_at}-${t.count}`).join(',');
  useEffect(() => {
    if (!open || read?.at === want) return;
    let live = true;
    void (async () => {
      const got: InboxRunSteps[] = [];
      for (let i = 0; i < turns.length && live; i += READS_AT_ONCE) {
        const some = await Promise.all(turns.slice(i, i + READS_AT_ONCE).map((t) => readRunTurn(launchId, machine, t.turn_at, true)));
        got.push(...some.filter((t): t is InboxRunSteps => !!t));
      }
      if (live) setRead({ at: want, turns: got });
    })();
    return () => { live = false; };
  }, [open, want, launchId, machine]);
  const state = useLogState(true);
  const ms = turns.reduce((sum, t) => sum + Math.max((t.ended_at ?? t.turn_at) - t.turn_at, 0), 0);
  const shown = open ? read?.turns : undefined;
  return (
    <section className="ib-wl" data-work-log="over" data-open={shown ? '' : undefined} aria-label="Work">
      <Head words={`Worked for ${stepTime(Math.max(ms, 1000))}`} open={open} onPress={() => setOpen(key, !open)} />
      {shown?.map((turn) => {
        const { isOpen, toggle } = state(turn.steps);
        const scoped = (k: string) => `${turn.turn_at}:${k}`;
        return <Body key={turn.turn_at} turn={turn} steps={turn.steps} over items={planItems(turn)} isOpen={(k) => isOpen(scoped(k))} toggle={(k) => toggle(scoped(k))} />;
      })}
    </section>
  );
}

/**
 * Where a launch's turns stand in its chat: each before the first message that came after it began, the turns between two
 * messages together. `live`: its run says it works now. The newest turn comes from the live steps until the Inbox lists it.
 */
export function useWorkLogs({ thread, launchId, machine, live, sending, feed, windowed, lists }: {
  thread: string; launchId: string | null; machine: string | null; live: boolean; sending: boolean; feed: readonly InboxMessageWire[]; windowed: boolean; lists?: readonly InboxStepsWire[];
}): { at: (index: number) => ReactNode; end: ReactNode } {
  const now = useRunSteps(launchId, machine, live, live ? null : (feed.at(-1)?.id ?? null));
  const kept = useRunTurns(launchId, machine, `${now?.turn_at ?? ''}:${now?.ended_at ?? ''}`);
  return useMemo(() => {
    const none = { at: () => null, end: null };
    if (!launchId) return none;
    const turns: InboxRunTurnSummary[] = (kept ?? []).filter((t) => t.count > 0);
    const underWay = now && now.ended_at === undefined ? now : null;
    if (now && now.ended_at !== undefined && now.count > 0 && !turns.some((t) => t.turn_at === now.turn_at)) turns.push({ turn_at: now.turn_at, ended_at: now.ended_at, count: now.count });
    const times = feed.map((m) => Date.parse(m.created_at));
    const placeOf = (at: number) => {
      const i = times.findIndex((t) => t >= at);
      return i < 0 ? feed.length : i;
    };
    // The chat's earlier messages not read yet: their turns wait for them.
    const from = windowed && feed.length > 1 ? times[1]! : -Infinity;
    const byPlace = new Map<number, InboxRunTurnSummary[]>();
    for (const t of turns.sort((a, b) => a.turn_at - b.turn_at)) {
      if ((underWay && t.turn_at >= underWay.turn_at) || t.turn_at < from) continue;
      const place = placeOf(t.turn_at);
      byPlace.set(place, [...(byPlace.get(place) ?? []), t]);
    }
    const livePlace = underWay ? placeOf(underWay.turn_at) : -1;
    const sendPlace = !underWay && (sending || live) ? feed.length : -1;
    const draw = (place: number): ReactNode => {
      const done = byPlace.get(place);
      const parts = [
        done && <DoneLog key={`done-${done[0]!.turn_at}`} thread={thread} launchId={launchId} machine={machine} turns={done} />,
        place === livePlace && <LiveLog key="live" thread={thread} launchId={launchId} machine={machine} lists={lists} />,
        place === sendPlace && <SendLog key="send" machine={machine} />,
      ].filter(Boolean);
      return parts.length ? parts : null;
    };
    return { at: (index) => (index < feed.length ? draw(index) : null), end: draw(feed.length) };
  }, [launchId, machine, thread, kept, now?.turn_at, now?.ended_at, now?.count, feed, windowed, lists, sending, live]);
}
