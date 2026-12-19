/**
 * A turn's steps in a coordinator's panel (ChatWork.tsx): one sentence per stretch of steps, newest first, each opening
 * to its steps; a command opens to its command and output (from its newest end), an edit to its patch. Every arrow
 * stands at the right end of its line. Detail (output, patch, a thought's text) is read only while the panel is open.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { InboxStepStatus } from '@plannotator/core/inbox-types';
import { INBOX_RUN_OUTPUT_MAX, readInboxRunSteps, type InboxRunPlanEntry, type InboxRunStep, type InboxRunSteps } from '@plannotator/core/inbox-run-steps';
import { Icon, type IconName } from '../icons';
import { apiGet } from '../api';
import { inboxUrl } from '../inboxUrl';
import { runAction } from './runAction';
import { stepTime } from './RunSteps';
import './stepStretches.css';

type Detail = Pick<InboxRunStep, 'output' | 'diff' | 'text'>;

/** The turn with each step's detail, read with `?detail=1` while `on`, again when a step ends or one is added. */
export function useStepDetail(turn: InboxRunSteps | null, machine: string | null, on: boolean): InboxRunSteps | null {
  const version = turn ? `${turn.turn_at}:${turn.count}:${turn.steps.filter((s) => s.end !== undefined).length}` : '';
  const [held, setHeld] = useState<{ version: string; turnAt: number; byN: Map<number, Detail> }>({ version: '', turnAt: 0, byN: new Map() });
  const launchId = turn?.launch_id;
  useEffect(() => {
    if (!on || !launchId || held.version === version) return;
    let live = true;
    void apiGet<{ steps: unknown }>(inboxUrl(`/launch/${encodeURIComponent(launchId)}/steps`, 'detail=1', machine)).then((answer) => {
      const read = readInboxRunSteps(answer.steps);
      if (!live || !read) return;
      setHeld({ version, turnAt: read.turn_at, byN: new Map(read.steps.map((step) => [step.n, { output: step.output, diff: step.diff, text: step.text }])) });
    }).catch(() => {});
    return () => { live = false; };
  }, [launchId, machine, on, version, held.version]);
  if (!turn || held.turnAt !== turn.turn_at || !held.byN.size) return turn;
  return { ...turn, steps: turn.steps.map((step) => ({ ...step, ...held.byN.get(step.n) })) };
}

type Kind = 'thought' | 'read' | 'search' | 'edit' | 'command' | 'agents' | 'words' | 'plan' | 'other';
const AGENT_VERB = /\bplannotator\s+inbox\s+coordinator\s+([a-z-]+)/;

function kindOf(step: InboxRunStep): { kind: Kind; verb?: string } {
  const { label } = step;
  if (label === 'Thinking') return { kind: 'thought' };
  if (label === 'Writing') return { kind: 'words' };
  // The checklist says it: an update of it is no step of its own.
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
const thoughtText = (step: InboxRunStep) => (step.text ?? step.detail ?? '').replace(/^\s*\*\*.+?\*\*\s*/, '').trim();

/** A step in its own words: under way while it runs, done once it ended. Null for a command with no words of its own (its command shows instead). */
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

/** Stretches of steps, oldest first: the agent's words end one, a new thought begins one. */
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
  const counts = new Map<string, { n: number; files: Set<string> }>();
  for (const step of steps) {
    const { kind, verb } = kindOf(step);
    if (kind === 'thought' || kind === 'words') continue;
    const key = kind === 'agents' ? `agents:${verb === 'start' || verb === 'tell' ? verb : 'other'}` : kind;
    const held = counts.get(key) ?? { n: 0, files: new Set<string>() };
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

function lineCounts(steps: InboxRunStep[]): string | null {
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
      {cut && <div className="ib-wst-cut">Earlier output not shown</div>}
      <div className="ib-wst-out" ref={ref} data-ss-out="">{cut ? text.slice(text.indexOf('\n') + 1) : text}</div>
    </>
  );
}

function Detail({ step, kind }: { step: InboxRunStep; kind: Kind }): ReactNode {
  if (kind === 'thought') {
    const text = thoughtText(step);
    return text ? <p className="ib-wst-thought" dir="auto">{text}</p> : null;
  }
  if (kind === 'edit' && step.diff) {
    return (
      <div className="ib-wst-code ib-wst-diff" data-ss-diff="">
        {patchLines(step.diff).map((line, i) => (
          <div key={i} data-sign={line.sign === ' ' ? undefined : line.sign}><span aria-hidden="true">{line.sign === '@' ? '' : line.sign}</span>{line.text || ' '}</div>
        ))}
      </div>
    );
  }
  const command = (kind === 'command' || kind === 'agents') && step.description ? step.body : undefined;
  if (!command && !step.output) return null;
  return (
    <div className="ib-wst-code">
      {command && <div className="ib-wst-cmd" data-ss-cmd="">{command}</div>}
      {step.output && <Output text={step.output} />}
    </div>
  );
}

function hasDetail(step: InboxRunStep, kind: Kind): boolean {
  if (kind === 'thought') return !!(step.text || step.detail);
  if (kind === 'edit') return !!step.diff;
  if (kind === 'command' || kind === 'agents') return !!((step.description && step.body) || step.output);
  return !!step.output;
}

/** One line: a mark, its words, what belongs to the words, then at the right end its time and arrow. */
function Row({ icon, words, after, at, title, open, onToggle, failed, level, children }: {
  icon: IconName; words: ReactNode; after?: ReactNode; at?: string; title?: string; open: boolean; onToggle: (() => void) | null;
  failed?: boolean; level: 'group' | 'step'; children?: ReactNode;
}) {
  const id = useId();
  const inner = (
    <>
      <span className="ib-wst-mark" aria-hidden="true"><Icon name={icon} size={16} /></span>
      <span className="ib-wst-words" dir="auto">{words}</span>
      {after && <span className="ib-wst-after">{after}</span>}
      <span className="ib-wst-end">
        {at && <time title={title}>{at}</time>}
        {onToggle && <Icon name={open ? 'chevD' : 'chevR'} size={14} className="ib-wst-chev" />}
      </span>
    </>
  );
  return (
    <li data-ss-row={level} data-open={open ? '' : undefined} data-failed={failed ? '' : undefined}>
      {onToggle ? (
        <button type="button" className="ib-wst-row" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>{inner}</button>
      ) : <div className="ib-wst-row">{inner}</div>}
      {open && children && <div id={id} className="ib-wst-open">{children}</div>}
    </li>
  );
}

/** One step as a row of the panel; `since` is when the turn ended, or now. */
export function StepRow({ step, live, since, open, onToggle }: { step: InboxRunStep; live: boolean; since: number; open: boolean; onToggle: () => void }) {
  const { kind, verb } = kindOf(step);
  const running = live && step.end === undefined;
  const words = stepWords(step, kind, verb, running);
  const shown = kind === 'thought' && !running
    ? <><strong>{words}</strong>{thoughtText(step) && <span className="ib-wst-soft"> {firstLine(thoughtText(step))}</span>}</>
    : words ?? <code className="ib-wst-inline">{firstLine(step.body ?? step.label.replace(/^Ran /, ''))}</code>;
  return (
    <Row level="step" icon={ICON[kind]} words={shown} after={kind === 'edit' ? lineCounts([step]) : undefined}
      at={running ? 'now' : stepTime(since - (step.end ?? step.at))} title={new Date(step.at).toLocaleTimeString()}
      open={open} onToggle={hasDetail(step, kind) ? onToggle : null} failed={step.failed}>
      <Detail step={step} kind={kind} />
    </Row>
  );
}

/**
 * The turn's stretches, newest first, each opening to its steps (newest first too). `skip`: the step "Now" shows.
 * Every row starts closed; the person's presses are kept while the panel is open.
 */
export function Stretches({ turn, skip, live, since }: { turn: InboxRunSteps; skip?: number; live: boolean; since: number }) {
  const [pressed, setPressed] = useState<ReadonlyMap<string, boolean>>(new Map());
  const groups = stretches(turn.steps.filter((step) => step.n !== skip)).reverse();
  if (!groups.length) return null;
  const newest = `g${groups[0]!.key}`;
  const opens = (was: ReadonlyMap<string, boolean>, k: string) => was.get(k) ?? false;
  const toggle = (k: string) => setPressed((was) => new Map(was).set(k, !opens(was, k)));
  const earlier = turn.count - turn.steps.length;
  return (
    <section className="ib-cw-before" data-cw-before="">
      <h4>Before</h4>
      {/* While the turn runs, room grows five rows at a time: the panel rises from the line, so each growth moves its top. */}
      <ul className="ib-wst" data-ss="" style={live ? { minHeight: `calc(var(--wst-row) * ${Math.ceil((groups.length + (earlier > 0 ? 1 : 0)) / 5) * 5})` } : undefined}>
        {groups.map((group) => {
          const key = `g${group.key}`;
          const open = opens(pressed, key);
          const last = group.steps.at(-1)!;
          const groupLive = live && key === newest && last.end === undefined;
          const at = groupLive ? 'now' : stepTime(since - (last.end ?? last.at));
          if (group.steps.length === 1) return <StepRow key={key} step={last} live={live} since={since} open={opens(pressed, `s${last.n}`)} onToggle={() => toggle(`s${last.n}`)} />;
          return (
            <Row key={key} level="group" icon="layers" words={sentence(group.steps)} after={lineCounts(group.steps)} at={at}
              open={open} onToggle={() => toggle(key)}>
              <ul className="ib-wst-sub">
                {[...group.steps].reverse().map((step) => <StepRow key={step.n} step={step} live={live} since={since} open={opens(pressed, `s${step.n}`)} onToggle={() => toggle(`s${step.n}`)} />)}
              </ul>
            </Row>
          );
        })}
        {earlier > 0 && <li className="ib-wst-earlier">{plural(earlier, '1 earlier step', '# earlier steps')} not kept</li>}
      </ul>
    </section>
  );
}

const PLAN_STATUS: Record<InboxRunPlanEntry['status'], InboxStepStatus> = { pending: 'todo', in_progress: 'doing', completed: 'done' };

/** The agent's own checklist when the Inbox has none for it (Antigravity's `update_steps`, a plan over ACP), as Inbox steps. */
export const planSteps = (turn: InboxRunSteps | null): { step: string; status: InboxStepStatus }[] =>
  turn?.plan?.map((entry) => ({ step: entry.content, status: PLAN_STATUS[entry.status] })) ?? [];
