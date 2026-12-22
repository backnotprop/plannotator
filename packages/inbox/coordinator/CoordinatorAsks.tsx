import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { TooltipProvider, TOOLTIP_SKIP_DELAY_MS } from '@plannotator/ui/components/Tooltip';
import { StepIcon } from '@plannotator/ui/components/space/icons';
import { IconFilter } from '@pierre/icons';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { gridStretch } from '../../shared/inbox/grid';
import { Icon } from '../icons';
import { titleOf } from '../components/rowParts';
import { isTextCut, Tip, TIP_DELAY_MS } from '../components/Tip';
import { useAskDetails } from './askDetails';
import type { CoordinatorLines } from './useCoordinatorLines';
import { VisibleRows, type RowPlace } from './VisibleRows';
import { goalKind, goalOrder, type GoalKind } from './goalOrder';
import type { GoalAnswer } from './goalAnswers';
import { RowGo } from './RowGo';
import { RowHide } from './RowHide';
import { titleWords } from '../listTitleFilter';
import { fold } from '../listFilterSearch';
import { matchCount, useSaidAfterPause } from '../components/saidAfterPause';

/** Said to a screen reader only: the icon says it on screen (the person, 2026-12-14). */
const labels: Record<GoalKind, string> = { doing: 'In progress', todo: 'Not started', paused: 'Paused', done: 'Shipped' };

/** Paused on purpose: a ring with two bars, grey so it never reads as the half circle (the person, 2026-12-16). */
function PausedIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="pn-space-icon ib-co-askpaused">
      <circle cx="8" cy="8" r="7.375" stroke="currentColor" strokeWidth="1.25" />
      <path d="M6.5 5.5V10.5M9.5 5.5V10.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

export function GoalIcon({ kind }: { kind: GoalKind }) {
  return kind === 'paused' ? <PausedIcon /> : <StepIcon status={kind} />;
}

interface Props {
  /** The coordinator's id: its asks' details are read by it. */
  coordinator: string;
  /** Its chat's thread id, where the asked messages are. */
  chat: string;
  asks: readonly InboxCoordinatorAsk[];
  threads: CoordinatorLines['byId'];
  onJump: (message: string, key: string) => void;
  /** When each message of the chat was written, by id: the order of the goals. */
  askedAt: ReadonlyMap<string, string>;
  /** Where each completed ask was answered, by key (goalAnswers.ts). */
  answers: ReadonlyMap<string, GoalAnswer>;
  /** Scrolls to a message: in the chat, or in the thread it is in. */
  onShow: (at: GoalAnswer) => void;
  /** Hides a goal; absent, this coordinator's Inbox is too old to. */
  onHide?: (key: string) => void;
}

/** Its workers' last move, for the order of goals in progress. A nudge alone never advances the clock. */
function lastMoved(ask: InboxCoordinatorAsk, threads: Props['threads']) {
  let moved = 0;
  for (const id of ask.threads ?? []) {
    const t = threads.get(id)?.thread;
    // A worker missing from this read could be making progress on another computer.
    if (!t) return null;
    // A row from an older linked computer may leave these out; one row must never blank the panel.
    moved = Math.max(moved, gridStretch({ created_at: t.created_at, last_agent_at: t.last_agent_at ?? null, sent: t.sent ?? null, pulls: t.pulls ?? [], steps_at: t.steps?.at ?? null, nudge: t.nudge?.last ?? null }, 0).moved);
  }
  return moved || null;
}

/** Every thread working on it is stuck. */
function allStuck(ask: InboxCoordinatorAsk, threads: Props['threads']) {
  if (ask.state === 'complete' || !ask.threads?.length) return false;
  return ask.threads.every((id) => {
    const line = threads.get(id);
    // A worker missing from this read could be making progress on another computer. One in Quiet counts nowhere.
    return line?.place.group === 'stuck' && !line.entry.quiet_at;
  });
}

/**
 * One ask: its name and state. Who works on it is on its page: a mark here said an agent was on it when none was (the
 * person, 2026-12-16: "a little confused by all these open goals and them having an assigned Claude agent"). Its tooltip is the whole name
 * and those threads, then the coordinator's details of it, which a screen reader hears as the row's description. A
 * row whose whole name shows, with neither, has none (the person, 2026-12-15: one saying the same is redundant).
 * Pointed at or focused, links to the message that asked it and, once answered, the answer follow its name, then Hide
 * (the person, 2026-12-17).
 */
const AskRow = memo(function AskRow({ coordinator, ask, threads, stuck, selected, onPress, onHide, chat, answerThread, answerMessage, onShow, place }: Pick<Props, 'coordinator' | 'threads' | 'onShow' | 'onHide'> & { ask: InboxCoordinatorAsk; stuck: boolean; selected: boolean; onPress: (ask: InboxCoordinatorAsk) => void; chat: string; answerThread?: string; answerMessage?: string; place: RowPlace }) {
  const row = useRef<HTMLButtonElement>(null);
  const { text, read } = useAskDetails(coordinator, ask, row);
  const describedBy = useId();
  const workers = (ask.threads ?? []).flatMap((id) => threads.get(id) ?? []);
  const names = workers.map((w) => titleOf(w.row)).join(', ');
  const title = names ? `${ask.name} · ${names}` : ask.name;
  const kind = goalKind(ask);
  const paused = ask.paused && `Paused ${new Date(ask.paused.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}: ${ask.paused.why}`;
  return (
    <li ref={place.ref} aria-posinset={place.at} aria-setsize={place.of}>
      {/* Only when it says more than the row does: details, the threads' names, or a name that is cut. */}
      <Tip align="start" wide={false} when={(el) => Boolean(ask.details_at || names || paused) || isTextCut(el.querySelector('.ib-co-askrow-name'))}
        content={<div className="ib-co-asktip" data-co-asktip="" dir="auto"><div className="ib-co-asktip-name">{title}</div>{paused && <div data-co-askpaused="">{paused}</div>}{text && <div className="ib-co-asktip-text">{text}</div>}</div>}>
        <button ref={row} type="button" className="ib-co-askrow" data-co-ask={ask.key} data-state={ask.state} data-kind={kind} data-stuck={stuck || undefined}
          data-selected={selected || undefined} aria-describedby={text ? describedBy : undefined}
          onPointerEnter={read} onFocus={read} onClick={() => onPress(ask)}>
          <GoalIcon kind={kind} />
          <span className="ib-co-askrow-name" dir="auto">{ask.name}</span>
          <span className="ib-co-goslot" aria-hidden="true" />
          <span className="ib-sr">{`, ${labels[kind]}`}{paused ? `, ${ask.paused!.why}` : ''}{names ? `, ${names}` : ''}</span>
          {stuck && <span className="ib-co-ask-stuck"><span className="ib-sr">All workers </span>Stuck</span>}
        </button>
      </Tip>
      <span className="ib-co-gos">
        <RowGo word="Asked" label={`Where you asked: ${ask.name}`} title="Where you asked" onPress={() => onShow({ thread_id: chat, message_id: ask.message_id })} />
        {answerThread && answerMessage && <RowGo word="Answer" label={`The answer: ${ask.name}`} title="The answer" onPress={() => onShow({ thread_id: answerThread, message_id: answerMessage })} />}
        {onHide && <RowHide name={ask.name} onPress={() => onHide(ask.key)} />}
      </span>
      {text && <span id={describedBy} hidden>{text}</span>}
    </li>
  );
});

const keyOf = (ask: InboxCoordinatorAsk) => ask.key;

const askText = new WeakMap<InboxCoordinatorAsk, string>();
/** Its name, where it stands and why it is paused: what the record holds. Its details are read only for the rows in view. */
function askMatches(ask: InboxCoordinatorAsk, words: readonly string[]) {
  let text = askText.get(ask);
  if (text === undefined) {
    text = fold([ask.name, ask.now?.text, ask.paused?.why].filter(Boolean).join('\n'));
    askText.set(ask, text);
  }
  return words.every((word) => text.includes(word));
}

/** "80/112": the ones done, of all goals and asks (the person, 2026-12-17: "It should just be 160 out of 190 with like a slash"). */
export function GoalsDone({ asks }: { asks: readonly InboxCoordinatorAsk[] }) {
  return <span className="ib-co-n">{asks.filter((ask) => ask.state === 'complete').length}/{asks.length}<span className="ib-sr"> done</span></span>;
}

/**
 * Not started, paused, in progress, shipped, each newest first and with no labels: the icon says which (goalOrder.ts;
 * the person, 2026-12-16: "Until it's shipped it's in progress. Once it's shipped, it's done. If it's paused, it's paused.
 * If it's not started, it's not started"). Each opens a goal tab. Each reads as a worker row
 * above it: one line cut with an ellipsis, its icon and no state word; the heading as Working's, folding on a press as Done does, but open at first: these are the person's own requests.
 */
export function CoordinatorAsks({ coordinator, chat, asks, threads, onJump, askedAt, answers, onShow, onHide }: Props) {
  const [selected, select] = useState<InboxCoordinatorAsk | null>(null);
  const [open, setOpen] = useState(true);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState('');
  const findButton = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  // The person's order: not started, paused, in progress, shipped; each newest first (goalOrder.ts).
  const ordered = useMemo(() => goalOrder(asks, (ask) => lastMoved(ask, threads), (id) => askedAt.get(id)), [asks, threads, askedAt]);
  const words = useMemo(() => titleWords(finding ? query : ''), [finding, query]);
  const listed = useMemo(() => (words.length ? ordered.filter((ask) => askMatches(ask, words)) : ordered), [ordered, words]);
  const said = useSaidAfterPause(words.length ? matchCount(listed.length) : '');
  const shut = (refocus: boolean) => {
    setFinding(false);
    setQuery('');
    if (refocus) findButton.current?.focus({ preventScroll: true });
  };
  useEffect(() => { if (finding) field.current?.focus({ preventScroll: true }); }, [finding]);
  // The same function for every row and draw, so a change of one ask draws that row alone.
  const jump = useRef(onJump);
  useEffect(() => { jump.current = onJump; }, [onJump]);
  const press = useCallback((ask: InboxCoordinatorAsk) => { select(ask); jump.current(ask.message_id, ask.key); }, []);
  const go = useRef(onShow);
  useEffect(() => { go.current = onShow; }, [onShow]);
  const at = useCallback((to: GoalAnswer) => go.current(to), []);
  useEffect(() => {
    if (!selected) return;
    const timer = setTimeout(() => select(null), 1800);
    return () => clearTimeout(timer);
  }, [selected]);

  return (
    <section className="ib-co-asks" aria-label="Goals & asks">
      <h3 className="ib-co-gh">
        <button type="button" className="ib-co-fold" aria-expanded={open} onClick={() => { if (open) shut(false); setOpen(!open); }}>
          Goals &amp; asks <GoalsDone asks={asks} />
          <span className="ib-co-fold-ic" aria-hidden="true"><Icon name={open ? 'chevD' : 'chevR'} size={12} /></span>
          <span className="ib-co-findslot" aria-hidden="true" />
        </button>
        {/* Beside the caret, shown with it (the person, 2026-12-18: "a little filter button that shows up when I hover"). */}
        <Tip content="Filter">
          <button ref={findButton} type="button" className="ib-co-findbtn" aria-label="Filter goals and asks"
            aria-expanded={finding} aria-controls={fieldId} data-on={finding || undefined}
            onMouseDown={(event) => { if (finding) event.preventDefault(); }}
            onClick={() => { if (finding) shut(true); else { setOpen(true); setFinding(true); } }}>
            <IconFilter size={14} aria-hidden="true" />
          </button>
        </Tip>
      </h3>
      <div className="ib-co-find" data-open={finding || undefined} inert={!finding}>
        <div className="ib-co-find-in">
          <div className="ib-lflt-find">
            <Icon name="search" />
            <input ref={field} id={fieldId} type="text" value={query} placeholder="Filter" aria-label="Filter goals and asks"
              autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} dir="auto"
              onChange={(event) => setQuery(event.currentTarget.value)}
              onBlur={() => { if (!query.trim()) shut(false); }}
              onKeyDown={(event) => {
                // During IME composition Escape is the IME's.
                if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                event.stopPropagation();
                shut(true);
              }} />
          </div>
          <div className="ib-sr" role="status">{said}</div>
        </div>
      </div>
      {/* The window's tooltips close as the pointer leaves the row; these stay while it is on them, so long details scroll. */}
      <TooltipProvider delayDuration={TIP_DELAY_MS} skipDelayDuration={TOOLTIP_SKIP_DELAY_MS}>
        {open && words.length > 0 && listed.length === 0 && <p className="ib-co-empty" data-co-find-none="">No goals match</p>}
        {open && (
          <ul>
            <VisibleRows items={listed} idOf={keyOf}>
              {(ask, place) => <AskRow coordinator={coordinator} chat={chat} answerThread={answers.get(ask.key)?.thread_id} answerMessage={answers.get(ask.key)?.message_id} onShow={at} ask={ask} stuck={allStuck(ask, threads)} threads={threads} selected={selected?.key === ask.key} onPress={press} onHide={onHide} place={place} />}
            </VisibleRows>
          </ul>
        )}
      </TooltipProvider>
    </section>
  );
}
