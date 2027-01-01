/**
 * The thread foot's checklist (approval "inbox-thread-steps", A1), drawn as the edge line (the owner's pick "D · Edge
 * line", 2026-12-13): one line of text at the row's right edge, "◉ Step 3 of 6 · Back off 2s, 8s… · 5 min ⌃", a pill
 * only under the pointer or focus. Pressing it opens the steps in a popover on a desktop and a sheet from the bottom
 * edge on a phone, by the open-questions list's rules (its positioner and scrim classes; 44 px targets on a phone).
 * Base UI's Popover carries the keys (Escape closes, focus back to the line) and `aria-expanded`. No keyboard shortcut.
 *
 * It shows the list that waits on the person, else the newest (one list per agent session; the panel shows them
 * all). It moves when the step changes (the words rise once), when the session starts or stops (the dot fills or
 * empties), and while the session works on the step (a band sweeps its name); an idle session's line is still.
 * A polite live region says the new step.
 */

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Popover } from '@base-ui/react/popover';
import type { InboxMessageWire, InboxStep, InboxStepsWire } from '@plannotator/core/inbox-types';
import { agentName } from '../format';
import { drawStepsFit, fitFootRow, laidOutChildren, markFootClose } from '../footFit';
import { pageAttentive } from '../idleClock';
import { pollWhileShown } from '../data/shownPoll';
import { Icon } from '../icons';
import { Tip } from '../components/Tip';
import { presenceClass, stepsButtonList, stepsName, stepsUnderWay, type StepsAnsweredSince } from './model';
import { shimmerSpread, stepsEdgeLine, type EdgeMark } from './edgeLine';
import { StepGlyph } from '@plannotator/ui/components/inbox-thread/StepsMarks';
import { StepsLists, type StepsFolds } from './StepsList';
import { ChatSteps } from '../parts/ChatWork';
import { KeepHeight } from '../parts/RunSteps';
import { ListCheckGlyph } from '../threadPane/ListCheckGlyph';

export interface StepsButtonProps {
  work?: {
    content: React.ReactNode;
    description: string;
    /** A coordinator's chat: now and before, with the checklist between them. */
    panel?: (list: React.ReactNode) => React.ReactNode;
    /** The panel opened or closed. */
    onOpen?: (open: boolean) => void;
  };
  /** A coordinator's chat: it opens the plain-words panel (parts/ChatWork.tsx), over the line on a phone too. */
  chat?: boolean;
  /** The lists with steps, newest first (model.ts `shownStepLists`). Empty: no button. */
  lists: readonly InboxStepsWire[];
  phone: boolean;
  /** Where a waiting step's "Waiting on you ›" goes (the open ask it names, else its session's), or null: the words stay, with no link. */
  onWaiting: (list: InboxStepsWire, step?: InboxStep) => (() => void) | null;
  /**
   * The Board card of a checklist's session (approval part 4: "the small Board button in the head opens it"), for the
   * first list's head, while the Board is on and such a card links the thread; null: no icon.
   */
  boardCard?: ((session: string | null) => { title: string; onOpen: () => void } | null) | null;
  /**
   * The person answered in the thread since a time (a reply or a 👍; `inboxPersonAnsweredSince` over its messages):
   * a list they answered no longer waits, by the row's rule, so the button and the row agree.
   */
  answeredSince?: StepsAnsweredSince;
  /** Opens the thread pane on Working on (threadPane/), when the thread offers it: an icon in the head, beside the Board's. */
  onPane?: (() => void) | null;
  /** The thread's messages: an idle session is "quiet" since the later of its list's last write and its last message here. */
  messages?: readonly Pick<InboxMessageWire, 'author' | 'created_at'>[];
  /** Its subagents (parts/SubagentWords.tsx): what one does now, after the step and quieter; who they are, under the steps. */
  also?: { words: React.ReactNode; said: string; panel: React.ReactNode } | null;
  /** What stands here while it draws nothing: outside a chat, lists that are all over (`stepsUnderWay`). */
  otherwise?: React.ReactNode;
}

/** When a session last wrote in the thread, or null. */
function lastHeardOf(messages: StepsButtonProps['messages'], session: string | null | undefined): string | null {
  if (!messages || !session) return null;
  return messages.reduce<string | null>((last, m) => (m.author.kind === 'agent' && m.author.session === session && (!last || m.created_at > last) ? m.created_at : last), null);
}

/** Pause only the live name's paint. A new step still arrives and is announced while the window is away. */
function watchShimmer(name: HTMLSpanElement | null) {
  if (!name) return;
  let visible = true;
  const pause = () => { name.style.animationPlayState = 'paused'; };
  const sync = () => {
    name.style.animationPlayState = visible && pageAttentive() ? '' : 'paused';
  };
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
    // The name can wrap onto a clipped second line. Touching the edge counts as
    // intersecting in Chromium, so observe the transition to positive area too.
    visible = entries[entries.length - 1]!.intersectionRatio > 0;
    sync();
  }, { threshold: Number.EPSILON });
  observer?.observe(name);
  window.addEventListener('blur', pause);
  window.addEventListener('focus', sync);
  document.addEventListener('visibilitychange', sync);
  sync();
  return () => {
    observer?.disconnect();
    window.removeEventListener('blur', pause);
    window.removeEventListener('focus', sync);
    document.removeEventListener('visibilitychange', sync);
    name.style.animationPlayState = '';
  };
}

export function StepsButton({ work, chat = false, lists, phone, onWaiting, boardCard: cardOf = null, answeredSince, onPane = null, messages, also = null, otherwise = null }: StepsButtonProps) {
  const [open, setOpen] = useState(false);
  const show = (next: boolean) => {
    setOpen(next);
    work?.onOpen?.(next);
  };
  // Outside a chat only a checklist under way shows; one that ends while the person reads it stays until they close it.
  const underWay = lists.filter(stepsUnderWay);
  const first = stepsButtonList(chat || (open && !underWay.length) ? lists : underWay, answeredSince);
  const panel = useRef<HTMLDivElement>(null);
  // An ended list the person opened stays open when the popover closes and opens again, while the thread is open.
  const [folds, setFolds] = useState<StepsFolds>({});
  const trigger = useRef<HTMLButtonElement>(null);
  /** A jump to the question takes focus there, not back to the button. */
  const jumped = useRef(false);
  // Drawn inside the window's root, so its styles and theme reach it.
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  // The row's fit: read only, this button gives way first (its chevron goes). Beside the open questions button,
  // that button's fit does it (before its own words shorten); alone, this one fits itself, on each render and resize.
  const fittedFor = useRef('');
  /** The step the line shows, and whether it came by a change (not the first render): a change moves the words once and is said. */
  const shown = useRef<{ key: string; moved: boolean } | null>(null);
  const fitRef = useRef<() => void>(() => {});
  fitRef.current = () => {
    const buttons = trigger.current?.closest<HTMLElement>('[data-foot-buttons]');
    if (work || !buttons || buttons.querySelector('[data-open-questions]')) return;
    const key = `${buttons.getBoundingClientRect().width}|${laidOutChildren(buttons).map((el) => el.textContent ?? '').join('|')}`;
    if (key === fittedFor.current) return;
    fittedFor.current = key;
    markFootClose(buttons);
    drawStepsFit(buttons, fitFootRow(buttons, [false, true], (narrow) => drawStepsFit(buttons, narrow)) ?? false);
  };
  useLayoutEffect(() => fitRef.current());
  useLayoutEffect(() => {
    const buttons = trigger.current?.closest<HTMLElement>('[data-foot-buttons]');
    if (!buttons || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fitRef.current());
    observer.observe(buttons);
    return () => observer.disconnect();
  }, [!!first]);
  // The line gone (with the checklist, or no list to show): nothing else clears the marks its fit left on the row.
  useLayoutEffect(() => {
    const buttons = trigger.current?.closest<HTMLElement>('[data-foot-buttons]');
    return () => ['data-foot-close', 'data-steps-fit'].forEach((mark) => buttons?.removeAttribute(mark));
  }, [!!first]);
  // Read at each render; the minute tick below draws it again while its words follow the clock.
  const line = first ? stepsEdgeLine(first, { answeredSince, lastHeard: lastHeardOf(messages, first.agent.session) }) : null;
  const ticks = !work && !!line?.ticks;
  // The time on the step or "quiet 2 hours" moves with the clock alone, and the minute steps read draws nothing when
  // the lists come back the same: so a tick here, and only here (not the thread). None while the tab is hidden; drawn
  // at once when it is shown again; none at all when the line has no time.
  const [, setTick] = useState(0);
  useEffect(() => (ticks ? pollWhileShown(() => setTick((n) => n + 1), 60_000) : undefined), [ticks]);
  if (!first || !line) return otherwise;
  // The icon sits in the first list's head, so it opens that list's session's card (#3113).
  const boardCard = cardOf?.(lists[0]!.agent.session ?? null) ?? null;
  // Another session's list too: "+1" says it is there (the panel shows them all).
  const more = lists.length - 1;
  // Any change of the step after the first render (back to an earlier one too) moves the words once and is said.
  if (shown.current === null) shown.current = { key: line.key, moved: false };
  else if (shown.current.key !== line.key) shown.current = { key: line.key, moved: true };
  const moved = shown.current.moved;
  const name = [`${stepsName(agentName(first.agent), first)}.`, line.said, line.spokenTail, more > 0 ? `And ${more} more checklist${more === 1 ? '' : 's'}.` : '', also?.said].filter(Boolean).join(' ');
  const waitingFor = (list: InboxStepsWire, step?: InboxStep) => {
    const go = onWaiting(list, step);
    return go
      ? () => {
          jumped.current = true;
          show(false);
          go();
        }
      : null;
  };
  return (
    <Popover.Root
      open={open}
      modal={phone && !chat}
      onOpenChangeComplete={(shown) => trigger.current?.toggleAttribute('data-steps-settled', shown)}
      onOpenChange={(next) => {
        if (next) jumped.current = false;
        show(next);
      }}
    >
      <span className={work ? "ib-work-edge" : "ib-st-edge"} data-steps-line="">
        <Popover.Trigger
          ref={trigger}
          className={work ? "ib-work-button" : `ib-btn ib-st-line ${presenceClass(first.presence)}`}
          data-steps-button=""
          data-steps-state={line.mark}
          data-phone={phone ? '' : undefined}
          aria-label={name}
          aria-description={work?.description}
          data-run-steps-reel={work ? '' : undefined}
        >
          {work ? work.content : <>
          {/* Keyed by the step: a new step draws new words, which rise once (`data-moved`); the first one never moves. */}
          <span className="ib-st-words" key={line.key} data-moved={moved ? '' : undefined} aria-hidden="true">
            <EdgeMarkGlyph mark={line.mark} />
            {line.position && !phone && <span className="ib-st-at">{line.position}</span>}
            {/* The name with its "·", and the tail with its own: each stays or leaves the line whole (inbox.css). */}
            <span className="ib-st-lead">
              {line.position && !phone && <span className="ib-st-dot ib-st-at">·</span>}
              {/* The name first, whole if it can be; its subagents' words only after a whole name, else on the hidden line. */}
              <span className="ib-st-namewrap">
              <span
                ref={line.live ? watchShimmer : undefined}
                className="ib-st-name"
                dir="auto"
                data-steps-live={line.live ? line.words : undefined}
                style={line.live ? ({ '--ib-st-spread': shimmerSpread(line.words) } as CSSProperties) : undefined}
              >
                {line.live ? <span className="ib-st-light">{line.words}</span> : line.words}
              </span>
              {!phone && also?.words}
              </span>
            </span>
            {line.tail && (
              <span className="ib-st-trail">
                <span className="ib-st-dot">·</span>
                <span className="ib-st-tail" data-steps-tail="">
                  {line.tail}
                </span>
              </span>
            )}
            {more > 0 && (
              <span className="ib-st-more" data-steps-more="">
                +{more}
              </span>
            )}
          </span>
          {phone && also?.words}
          {!phone && (
            <span className="ib-oq-chev" aria-hidden="true">
              <Icon name="chevU" size={13} />
            </span>
          )}
          </>}
        </Popover.Trigger>
        {/* Says the step when it changes, never the time (the minute tick redraws it in silence). */}
        <span className="ib-sr" role="status" aria-live="polite" data-steps-said="">
          {moved ? line.said : ''}
        </span>
      </span>
      <Popover.Portal container={portal ?? undefined}>
        {chat ? (
          <Popover.Positioner className="ib-cw-pos" side="top" align={work ? 'start' : 'end'} alignOffset={work ? -10 : 0} sideOffset={8} collisionPadding={12}>
            <Popover.Popup className="ib-cwpop" aria-label={stepsName(agentName(first.agent), first)} data-steps-panel="" ref={panel} initialFocus={panel} finalFocus={() => (jumped.current ? false : (trigger.current ?? true))}>
              <KeepHeight />
              {(work?.panel ?? ((list) => list))(<ChatSteps lists={lists} onWaiting={waitingFor} answeredSince={answeredSince} />)}
            </Popover.Popup>
          </Popover.Positioner>
        ) : <>
        {phone && <Popover.Backdrop className="ib-oq-scrim" data-steps-scrim="" />}
        <Popover.Positioner className="ib-oq-pos ib-st-pos" side="top" align={phone ? 'start' : 'end'} sideOffset={8} collisionPadding={16} data-phone={phone ? '' : undefined}>
          <Popover.Popup className="ib-stp" aria-label={lists.length > 1 ? 'Checklist' : stepsName(agentName(first.agent), first)} data-steps-panel=""
            // With its subagents under the steps, focus starts on the panel, not in their opened row (whose Escape folds it).
            ref={also?.panel ? panel : undefined} initialFocus={also?.panel ? panel : undefined} finalFocus={() => (jumped.current ? false : (trigger.current ?? true))}>
            {phone && <div className="ib-st-grab" aria-hidden="true" />}
            <div className="ib-stp-scroll">
              <StepsLists
                lists={lists}
                onWaiting={waitingFor}
                folds={folds}
                onFold={(listId, next) => setFolds((was) => ({ ...was, [listId]: next }))}
                headExtra={
                  <>
                    {boardCard && (
                      <Tip content="Open its card on the Board">
                        <button
                          type="button"
                          className="ib-st-card"
                          aria-label={`Open “${boardCard.title}” on the Board`}
                          data-steps-card=""
                          onClick={() => {
                            // The Board takes the page: focus goes to the opened card, not back to this button.
                            jumped.current = true;
                            show(false);
                            boardCard.onOpen();
                          }}
                        >
                          <Icon name="board" size={phone ? 18 : 15} />
                        </button>
                      </Tip>
                    )}
                    {onPane && (
                      <Tip content="Work and decisions">
                        <button
                          type="button"
                          className="ib-st-card"
                          aria-label="Work and decisions"
                          data-steps-pane=""
                          onClick={() => {
                            // Focus goes into the pane, not back to this button.
                            jumped.current = true;
                            show(false);
                            onPane();
                          }}
                        >
                          <ListCheckGlyph size={phone ? 18 : 15} />
                        </button>
                      </Tip>
                    )}
                    {phone && (
                      <Popover.Close className="ib-st-x" aria-label="Close" data-steps-close="">
                        <Icon name="x" size={16} />
                      </Popover.Close>
                    )}
                  </>
                }
              />
              {also?.panel}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
        </>}
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * The line's mark: the amber pause and the done check are the list's own marks; otherwise a ring with a dot that
 * fills while the session works, empties while it is idle and turns grey once it ended (a transition, never a loop).
 */
function EdgeMarkGlyph({ mark }: { mark: EdgeMark }) {
  if (mark === 'waiting') return <StepGlyph status="waiting" size={14} />;
  if (mark === 'done') return <StepGlyph status="done" size={14} />;
  return (
    <svg className="ib-st-mark" width={14} height={14} viewBox="0 0 14 14" aria-hidden="true" data-edge-mark={mark}>
      <circle className="r" cx="7" cy="7" r="6" />
      <circle className="d" cx="7" cy="7" r="3" />
    </svg>
  );
}
