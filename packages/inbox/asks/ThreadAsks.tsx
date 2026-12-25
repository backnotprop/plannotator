/**
 * One panel over the thread's foot, opened from one place beside Reply: Asks, Checklist, Questions (adr/decisions/008).
 * It stands in for the checklist's line and the open questions button in a thread with asks; a header shows only when
 * it has something. Its looks are threadAsks.css alone.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { Popover } from '@base-ui/react/popover';
import type { InboxAsk, InboxStepsWire } from '@plannotator/core/inbox-types';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { Icon } from '../icons';
import type { OpenActionItem, OpenQuestion } from '../openQuestions';
import { KeepHeight } from '../parts/RunSteps';
import { presenceClass, stepsAsOf, stepsCount } from '../steps/model';
import type { StepsButtonProps } from '../steps/StepsButton';
import { StepsList, StepsLists, type StepsFolds } from '../steps/StepsList';
import { useStepsFit } from '../steps/useStepsFit';
import { askCount, askOrder, asksShown, footLineOf, waitingQuestions, type FootTab } from './model';
import './threadAsks.css';

const MARK = { open: 'todo', 'in-progress': 'doing', complete: 'done' } as const;

/** Whether the panel stands in the foot. It takes the place of an older list only once that list is closed. */
export function useAsksPanel(asks: readonly InboxAsk[], threadId: string, pane: { current: HTMLElement | null }): boolean {
  const shown = useRef({ threadId, on: false });
  const [, look] = useState(0);
  if (shown.current.threadId !== threadId) shown.current = { threadId, on: false };
  const wanted = asksShown(asks);
  if (shown.current.on !== wanted && !pane.current?.querySelector('[data-foot-buttons] [aria-expanded="true"]')) shown.current.on = wanted;
  const { on } = shown.current;
  useEffect(() => {
    if (on === wanted) return;
    const timer = setInterval(() => look((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [on, wanted]);
  return on;
}

export interface FootPanelProps {
  asks: readonly InboxAsk[];
  /** The checklist, as beside Reply today. */
  steps: StepsButtonProps;
  questions: readonly OpenQuestion[];
  actions: readonly OpenActionItem[];
  /** The open questions list, drawn in its tab (components/OpenQuestions.tsx `within`), or null: nothing to list. */
  list: ((close: (jumped: boolean) => void) => ReactNode) | null;
  /** Goes to a message, or null when the thread does not hold it. */
  onMessage: (messageId: string | undefined) => (() => void) | null;
  onMark: (key: string, done: boolean) => void;
  /** The key that opens the questions: each increase opens them. */
  openRequest: number;
  keyShortcuts?: string;
  triggerRef?: Ref<HTMLButtonElement>;
}

export function FootPanel({ asks, steps, questions, actions, list, onMessage, onMark, openRequest, keyShortcuts, triggerRef }: FootPanelProps) {
  const { lists, phone } = steps;
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<FootTab>('asks');
  const [folds, setFolds] = useState<StepsFolds>({});
  const trigger = useRef<HTMLButtonElement | null>(null);
  /** The person went to a message or a card: focus goes there, not back to the line. */
  const jumped = useRef(false);
  /** The asks as the panel opened, so none moves under the pointer; `gap`: the first done one below open ones. */
  const opened = useRef<{ ids: string[]; gap: string | null }>({ ids: [], gap: null });
  useStepsFit(trigger, true);

  const line = footLineOf({ asks, lists, questions, actions, answeredSince: steps.answeredSince });
  const tabs: FootTab[] = ['asks', ...(lists.length ? ['checklist' as const] : []), ...(list ? ['questions' as const] : [])];
  const tab = tabs.includes(chosen) ? chosen : 'asks';
  const waiting = waitingQuestions(questions).length + actions.length;
  const label: Record<FootTab, string> = { asks: 'Asks', checklist: 'Checklist', questions: questions.length || !actions.length ? 'Questions' : 'Action items' };
  const count: Record<FootTab, string> = { asks: askCount(asks), checklist: lists.length === 1 ? stepsCount(lists[0]!).text : '', questions: waiting ? String(waiting) : '' };

  const show = (next: FootTab) => {
    jumped.current = false;
    const order = askOrder(asks);
    opened.current = { ids: order.map((ask) => ask.id), gap: order[0]?.state === 'complete' ? null : (order.find((ask) => ask.state === 'complete')?.id ?? null) };
    setChosen(tabs.includes(next) ? next : 'asks');
    setOpen(true);
  };
  const seenRequest = useRef(openRequest);
  useEffect(() => {
    if (openRequest === seenRequest.current) return;
    seenRequest.current = openRequest;
    if (list) show('questions');
  }, [openRequest]);

  const close = (away: boolean) => {
    jumped.current = away;
    setOpen(false);
  };
  // After the panel has closed: focus put on a card while it is still open is lost with it.
  const leaveFor = (go: (() => void) | null) => go && (() => {
    close(true);
    requestAnimationFrame(go);
  });
  const { ids, gap } = opened.current;
  const known = ids.flatMap((id) => asks.find((ask) => ask.id === id) ?? []);
  const rows = [...askOrder(asks.filter((ask) => !ids.includes(ask.id))), ...known];
  const onWaiting = (one: InboxStepsWire) => leaveFor(steps.onWaiting(one));
  const only = lists.length === 1 ? lists[0]! : null;
  const asOf = only && stepsAsOf(only);
  const card = steps.boardCard?.(lists[0]?.agent.session ?? null) ?? null;

  const arrows = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const next = tabs[(tabs.indexOf(tab) + step + tabs.length) % tabs.length]!;
    setChosen(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-ask-tab="${next}"]`)?.focus();
  };
  const body: Record<FootTab, () => ReactNode> = {
    asks: () => <ul className="ib-ask-list">{rows.map((ask) => <AskRow key={ask.id} ask={ask} gap={ask.id === gap} asked={leaveFor(onMessage(ask.message_id))} answer={ask.state === 'complete' ? leaveFor(onMessage(ask.answer_id)) : null} onMark={onMark} />)}</ul>,
    checklist: () => only
      ? <div className={presenceClass(only.presence)}><StepsList list={only} onWaiting={onWaiting(only)} /></div>
      : <StepsLists lists={lists} onWaiting={onWaiting} folds={folds} onFold={(id, next) => setFolds((was) => ({ ...was, [id]: next }))} />,
    questions: () => list?.(close),
  };
  return (
    <Popover.Root open={open} modal={phone} onOpenChange={(next) => (next ? show(line.tab) : close(false))}>
      <span className="ib-st-edge" data-steps-line="">
        <Popover.Trigger
          ref={(el: HTMLButtonElement | null) => {
            trigger.current = el;
            if (typeof triggerRef === 'function') triggerRef(el);
            else if (triggerRef) triggerRef.current = el;
          }}
          className="ib-btn ib-st-line ib-ask-line"
          data-asks-line={line.mark}
          data-phone={phone ? '' : undefined}
          aria-label={[line.mark === 'waiting' ? `Waiting on you: ${line.words}.` : `${line.words}.`, line.more ? `And ${line.more} more.` : '', `${askCount(asks).replace('/', ' of ')} asks done.`].filter(Boolean).join(' ')}
          aria-keyshortcuts={list ? keyShortcuts : undefined}
        >
          <span className="ib-st-words" aria-hidden="true">
            <StepGlyph status={line.mark} size={14} />
            {line.count && <span className="ib-ask-n">{line.count}</span>}
            <span className="ib-st-lead"><span className="ib-st-name" dir="auto">{line.words}</span></span>
            {line.more > 0 && <span className="ib-ask-n">+{line.more}</span>}
          </span>
          <span className="ib-oq-chev" aria-hidden="true"><Icon name="chevU" size={13} /></span>
        </Popover.Trigger>
      </span>
      <Popover.Portal container={trigger.current?.closest<HTMLElement>('.pn-inbox') ?? undefined}>
        {phone && <Popover.Backdrop className="ib-oq-scrim" />}
        <Popover.Positioner className="ib-oq-pos ib-st-pos" side="top" align="start" sideOffset={8} collisionPadding={16} data-phone={phone ? '' : undefined}>
          <Popover.Popup className="ib-stp ib-ask-pop" aria-label={tabs.map((id) => label[id]).join(', ')} data-asks-pop="" finalFocus={() => (jumped.current ? false : (trigger.current ?? true))}>
            <KeepHeight firm />
            {phone && <div className="ib-st-grab" aria-hidden="true" />}
            <div className="ib-ask-head">
              <div className="ib-ask-tabs" role="tablist" onKeyDown={arrows}>
                {tabs.map((id) => (
                  <button key={id} type="button" role="tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} data-ask-tab={id} onClick={() => setChosen(id)}>
                    <span className="ib-ask-tl" data-label={label[id]}>{label[id]}</span>
                    {count[id] && <span className="ib-ask-n">{count[id]}</span>}
                  </button>
                ))}
              </div>
              {tab === 'checklist' && asOf && <span className="ib-st-asof">as of {asOf}</span>}
              {tab === 'checklist' && card && (
                <button type="button" className="ib-st-card" aria-label={`Open “${card.title}” on the Board`} onClick={() => { close(true); card.onOpen(); }}>
                  <Icon name="board" size={phone ? 18 : 15} />
                </button>
              )}
              {phone && <Popover.Close className="ib-st-x" aria-label="Close"><Icon name="x" size={16} /></Popover.Close>}
            </div>
            {/* Every tab is laid out in one cell: the panel has the tallest one's height and never jumps between them. */}
            <div className="ib-ask-stack">
              {tabs.map((id) => <div key={id} role="tabpanel" aria-label={label[id]} data-on={tab === id ? '' : undefined} inert={tab !== id}>{body[id]()}</div>)}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function AskRow({ ask, gap, asked, answer, onMark }: { ask: InboxAsk; gap: boolean; asked: (() => void) | null; answer: (() => void) | null; onMark: FootPanelProps['onMark'] }) {
  const done = ask.state === 'complete';
  const words = <><span dir="auto">{ask.name}</span>{ask.now && <span className="ib-ask-now" dir="auto">{ask.now}</span>}</>;
  return (
    <li className="ib-ask-row" data-ask={ask.key} data-ask-state={ask.state} data-gap={gap ? '' : undefined}>
      <button type="button" className="ib-ask-mark" aria-label={`${done ? 'Mark not done' : 'Mark done'}: ${ask.name}`} onClick={() => onMark(ask.key, !done)}><StepGlyph status={MARK[ask.state]} size={14} /></button>
      {asked ? <button type="button" className="ib-ask-name" onClick={asked}>{words}</button> : <div className="ib-ask-name">{words}</div>}
      {answer && <button type="button" className="ib-ask-go" onClick={answer} aria-label={`Go to the answer: ${ask.name}`}><Icon name="arrowUpRight" size={13} /></button>}
    </li>
  );
}
