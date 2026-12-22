/**
 * A plan an agent proposes, as the person sees it (the Inbox's plan card; core inbox-plan-block.ts): the band, the
 * summary and goal, the key decisions, the steps and their marks after Start, and a foot that says what the person can
 * do. Data and callbacks in, no fetch and no store: the Inbox (packages/inbox/plan/PlanCard.tsx) and any other host
 * feed it. Its look is `@plannotator/ui/plan-card.css`.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { INBOX_PLAN_EMPHASIS_RE, INBOX_PLAN_STEPS_MAX, type InboxPlanDecisionChange, type InboxPlanState, type ParsedInboxPlan } from '@plannotator/core/inbox-actions';
import type { InboxStepStatus } from '@plannotator/core/inbox-types';
import { Viewer } from '../Viewer';
import { parseMarkdownToBlocks } from '../../utils/parser';
import { Icon, PlanBookGlyph } from '../inbox-thread/icons';
import { StepGlyph, StepsPie } from '../inbox-thread/StepsMarks';
import { PlanCardFrame } from './PlanCardFrame';
import { DecisionRows, DecisionsLine, PlanGoal, useDecisionFold } from './PlanDecisions';
import { planCommentWords, planDetailParts, planFoldOf, planFoldWords, planFootOf, planProgressWords, planStatusWords, type PlanCommentPlaces } from './planModel';
import { planChanges, planChangeWords, planFootActions, type PlanFootAction, type PlanSwitches } from './planDecisionsModel';

/** A step's checklist state, read aloud beside its number after Start. */
const STEP_STATUS_WORDS: Record<InboxStepStatus, string> = { todo: 'To do', doing: 'In progress', done: 'Done', waiting: 'Waiting on you', dropped: 'Dropped' };

/** The note on a card whose agent wrote more steps than a plan holds (the rest are drawn under it, as written). */
export const PLAN_OVER_WORDS = `Only the first ${INBOX_PLAN_STEPS_MAX} are steps; the rest follow as written.`;

export interface PlanCardViewProps {
  /** The plan message's id: the card's `data-plan-card`. */
  id: string;
  plan: ParsedInboxPlan;
  state: InboxPlanState;
  /** The person can answer here: the foot shows while the plan waits, or while it waits for a new version. */
  live: boolean;
  /** Where the person's comments waiting for a Send sit (planCommentPlaces); absent: none. */
  comments?: PlanCommentPlaces;
  /** The key decisions' switches the card shows (planShownSwitches). */
  switches: PlanSwitches;
  /** Absent on a card that cannot answer: no Use this instead or Switch back. */
  onSwitchDecision?: (key: number, to: string | null) => void;
  /** After Start: each step's status, or null for no marks. */
  progress: readonly InboxStepStatus[] | null;
  /** Absent: the browser's local date and time. */
  whenTime?: (iso: string) => string;
  /** The plan's file tiles, under the goal; the full plan's file id and a file's name name the foot's comments. */
  files?: ReactNode;
  fullPlanId?: string | null;
  fileName?: (id: string) => string;
  /** A foot control whose callback is absent is not drawn. */
  onStart?: (decisions?: InboxPlanDecisionChange[]) => Promise<void>;
  onSendWithComments?: (outcome: 'send_back' | 'start_anyway', decisions?: InboxPlanDecisionChange[]) => Promise<void>;
  onChangeSomething?: () => void;
  /** A replaced version, opened: its band's chevron folds it back (PlanFoldLine). */
  onFoldBack?: () => void;
  /** A decision or a step opened: words that were out of the page are on it now (the Inbox draws their comments again). */
  onReveal?: (card: HTMLElement) => void;
}

/** A replaced version folded to one line ("Plan · version 1 · sent back with 3 comments"); a press opens it. */
export function PlanFoldLine({ state, onOpen }: { state: InboxPlanState; onOpen: () => void }) {
  return (
    <button type="button" className="ib-sp-band ib-pc-fold annotation-exclude" aria-expanded={false} onClick={onOpen} data-plan-fold="">
      <span className="ib-sp-mark" aria-hidden="true">
        <PlanBookGlyph />
      </span>
      <span className="ib-sp-title">Plan</span>
      <span className="ib-sp-status">{planFoldWords(state)}</span>
      <Icon name="chevR" size={13} />
    </button>
  );
}

const localTime = (iso: string) => new Date(iso).toLocaleString();

export function PlanCardView({ id, plan, state, live, comments, switches, onSwitchDecision, progress, whenTime = localTime, files, fullPlanId = null, fileName, onStart, onSendWithComments, onChangeSomething, onFoldBack, onReveal }: PlanCardViewProps) {
  const noComments = useMemo<PlanCommentPlaces>(() => ({ total: 0, files: new Map(), steps: plan.steps.map(() => 0), decisions: (plan.decisions ?? []).map(() => 0), other: 0 }), [plan]);
  const places = comments ?? noComments;
  const sectionRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const changes = planChanges(plan.decisions, switches);
  const sentChanges = changes.map((c) => ({ key: c.key, title: c.title, from: c.from, to: c.to }));
  const dfold = useDecisionFold();
  const foot = planFootOf(state, places.total, live, onFoldBack !== undefined, changes.length);
  const actions = planFootActions(places.total, changes.length);
  const run = (action: PlanFootAction) => {
    if (action.kind === 'change') return onChangeSomething?.();
    const decisions = sentChanges.length > 0 ? sentChanges : undefined;
    void press(async () => {
      await (action.outcome === 'start' ? onStart?.(decisions) : onSendWithComments?.(action.outcome, decisions));
    });
  };
  const handled = (action: PlanFootAction) => (action.kind === 'change' ? onChangeSomething : action.outcome === 'start' ? onStart : onSendWithComments) !== undefined;
  const footButton = (action: PlanFootAction, primary: boolean) => handled(action) && (
    <button
      type="button"
      className={primary ? 'ib-btn ib-pri' : 'ib-btn ib-ghost'}
      disabled={busy}
      onClick={() => run(action)}
      {...(action.kind === 'change' ? { 'data-plan-change': '' } : { [action.outcome === 'start' ? 'data-plan-start' : action.outcome === 'start_anyway' ? 'data-plan-start-anyway' : 'data-plan-send-back']: '' })}
    >
      {action.label}
    </button>
  );
  // Long plans fold (planFoldOf): the steps open one by one, or all at once from the band.
  const fold = useMemo(() => planFoldOf(plan), [plan]);
  const foldable = fold.steps.flatMap((s, i) => (fold.folds && s.foldable ? [i] : []));
  const [openSteps, setOpenSteps] = useState<ReadonlySet<number>>(() => new Set());
  const reveal = useRef(onReveal);
  reveal.current = onReveal;
  useEffect(() => {
    if (sectionRef.current) reveal.current?.(sectionRef.current);
  }, [dfold.listed, dfold.open, openSteps]);
  const allOpen = foldable.every((i) => openSteps.has(i));
  const toggleStep = (i: number) =>
    setOpenSteps((current) => {
      const next = new Set(current);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  const bandEnd = (
    <>
      {foldable.length > 0 && (
        <button type="button" className="ib-pc-all annotation-exclude" onClick={() => setOpenSteps(allOpen ? new Set() : new Set(foldable))} data-plan-expand-all={allOpen ? 'collapse' : 'expand'}>
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      )}
      {onFoldBack && (
        <button type="button" className="ib-pc-back annotation-exclude" aria-expanded={true} aria-label={`Fold ${planFoldWords(state)}`} onClick={onFoldBack} data-plan-fold-back="">
          <Icon name="chevD" size={13} />
        </button>
      )}
    </>
  );
  const press = async (send: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await send();
      // The foot's buttons are gone once it went: focus stays in the card.
      requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLElement>('[data-plan-card-focus]')?.focus());
    } finally {
      setBusy(false);
    }
  };
  const nameOf = (fileId: string) => fileName?.(fileId) ?? 'a file';
  return (
    <div ref={sectionRef} className="ib-pc" data-plan-card={id} data-plan-state={state.state}>
      <PlanCardFrame
        label="Plan"
        className="ib-plan-card"
        mark={<PlanBookGlyph />}
        title="Plan"
        status={
          <span tabIndex={-1} data-plan-card-focus="">
            {planStatusWords(state, whenTime)}
            {state.state === 'started' ? planProgressWords(progress) : ''}
          </span>
        }
        statusProps={{ 'data-plan-status': '' }}
        count={state.state === 'open' || state.state === 'sent_back' ? `${plan.steps.length} ${plan.steps.length === 1 ? 'step' : 'steps'}` : null}
        countProps={{ 'data-plan-count': '' }}
        summary={plan.summary}
        summaryProps={{ 'data-plan-summary': '' }}
        bandEnd={bandEnd}
        foot={
          foot === 'start' || foot === 'send_back' || foot === 'changed' ? (
            <div className="ib-sp-foot ib-pc-foot annotation-exclude" data-plan-foot={foot}>
              {foot === 'start' ? (
                <span className="ib-pc-hint">Select words in a step to comment on it</span>
              ) : (
                <span className="ib-pc-hint ib-pc-where">
                  {places.total > 0 && (
                    <span className="ib-pc-where-i" data-plan-comments="">
                      <Icon name="comment" size={14} />
                      <span className="ib-pc-where-w">{planCommentWords(places, fullPlanId, nameOf, (plan.decisions ?? []).map((d) => d.title))}</span>
                    </span>
                  )}
                  {changes.length > 0 && (
                    <span className="ib-pc-where-i ib-pd-where" data-plan-changes="">
                      <Icon name="swap" size={14} />
                      <span className="ib-pc-where-w">{planChangeWords(changes)}</span>
                    </span>
                  )}
                </span>
              )}
              {footButton(actions.quiet, false)}
              {footButton(actions.primary, true)}
            </div>
          ) : foot === 'waiting_version' ? (
            <div className="ib-sp-foot ib-pc-foot ib-pc-quiet annotation-exclude" data-plan-foot="waiting">
              Waiting for a new version
            </div>
          ) : null
        }
      >
        <PlanGoal plan={plan} />
        {/* The plan's own words before step 1 that are no goal or decision (a to-do list, a paragraph): as written. */}
        {plan.intro && (
          <div className="ib-pd-intro" data-plan-intro="">
            <StepDetail markdown={plan.intro} />
          </div>
        )}
        {files}
        {/* Decision blocks with no single pick, and no decision to list them under: as written, above the steps. */}
        {!plan.decisions && plan.decisions_text && (
          <div className="ib-pc-after ib-pd-text" data-plan-decisions-text="">
            <StepDetail markdown={plan.decisions_text} />
          </div>
        )}
        <ol className="ib-pc-steps" data-plan-progress={progress ? '' : undefined}>
          {plan.decisions && (
            <>
              <DecisionsLine count={plan.decisions.length} changed={changes.length} comments={places.decisions.reduce((a, b) => a + b, 0)} listed={dfold.listed} onToggle={dfold.toggle} />
              {dfold.listed && (
                <DecisionRows plan={plan} switches={switches} onSwitch={onSwitchDecision} counts={places.decisions} open={dfold.open} onToggle={dfold.toggleRow} renderText={(markdown) => <StepDetail markdown={markdown} />} />
              )}
            </>
          )}
          {plan.steps.flatMap((step, i) => {
            const folds = fold.folds && fold.steps[i]!.foldable;
            const open = !folds || openSteps.has(i);
            const shown = open ? step.detail : fold.steps[i]!.firstLine;
            const comments = places.steps[i] ?? 0;
            const status = progress?.[i] ?? null;
            // A phase caption above its first step: quiet, as written; not a step and not numbered.
            const caption = step.caption ? [<li key={`c${i}`} className="ib-pc-cap annotation-exclude" role="presentation" data-plan-caption="">{step.caption}</li>] : [];
            return [...caption, (
              <li key={i} className="ib-pc-step" data-plan-step={i + 1} data-plan-step-open={folds ? String(open) : undefined} data-plan-step-status={status ?? undefined}>
                <span className="ib-pc-n annotation-exclude">
                  {progress && <span className="ib-pc-mark">{status === 'doing' ? <StepsPie done={1} total={2} size={14} /> : status && status !== 'todo' ? <StepGlyph status={status} /> : null}<span className="ib-sr">{status ? STEP_STATUS_WORDS[status] : ''}</span></span>}
                  <span aria-hidden="true">{i + 1}</span>
                </span>
                <div className="ib-pc-body" onClick={folds && !open ? (event) => openOnClick(event, () => toggleStep(i)) : undefined}>
                  <div className="ib-pc-title" dir="auto">
                    {titleParts(step.title)}
                  </div>
                  {shown && <StepDetail markdown={shown} oneLine={!open} />}
                </div>
                {folds && (
                  <button
                    type="button"
                    className="ib-pc-tog annotation-exclude"
                    aria-expanded={open}
                    aria-label={`Step ${i + 1}${comments > 0 ? `, ${comments} ${comments === 1 ? 'comment' : 'comments'}` : ''}`}
                    onClick={() => toggleStep(i)}
                    data-plan-step-toggle={i + 1}
                  >
                    {/* A folded step that holds a comment says so by its chevron: the words may be out of sight. */}
                    {!open && comments > 0 && (
                      <span className="ib-pc-cmark" data-plan-step-comments={comments}>
                        <Icon name="comment" size={13} />
                      </span>
                    )}
                    <Icon name={open ? 'chevD' : 'chevR'} size={14} />
                  </button>
                )}
              </li>
            )];
          })}
        </ol>
        {/* Past the 12th step, and a caption after the last: as written, under the steps; never dropped. */}
        {(plan.over > 0 || plan.after) && (
          <div className="ib-pc-after" data-plan-after="">
            {plan.over > 0 && <p className="ib-pc-note" data-plan-over={plan.over}>{PLAN_OVER_WORDS}</p>}
            {plan.after && <StepDetail markdown={plan.after} />}
          </div>
        )}
      </PlanCardFrame>
    </div>
  );
}

/** A step's title as written: its `**bold**` and `*emphasis*` drawn as such (never their marks), `code` spans as code. */
export function titleParts(title: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of title.matchAll(new RegExp(INBOX_PLAN_EMPHASIS_RE.source, 'g'))) {
    out.push(...codeParts(title.slice(at, match.index), out.length));
    const strong = match[2] !== undefined;
    const inner = codeParts(match[2] ?? match[3] ?? match[4] ?? '', 0);
    out.push(strong ? <strong key={out.length}>{inner}</strong> : <em key={out.length}>{inner}</em>);
    at = match.index! + match[0].length;
  }
  out.push(...codeParts(title.slice(at), out.length));
  return out;
}

const codeParts = (text: string, key: number): ReactNode[] =>
  text.split(/(`[^`]+`)/).filter((part) => part !== '').map((part, i) => (/^`[^`]+`$/.test(part) ? <code key={`${key}-${i}`}>{part.slice(1, -1)}</code> : part));

/** A click on a folded step opens it, unless it ended a selection of its words (a comment starts that way) or hit a link. */
function openOnClick(event: React.MouseEvent, open: () => void) {
  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  if (selection && !selection.isCollapsed) return;
  if ((event.target as HTMLElement).closest?.('a, button, input, textarea')) return;
  open();
}

/** A step's detail, its `Needs you:` lines drawn as the checklist's waiting mark and amber words (display only). */
function StepDetail({ markdown, oneLine = false }: { markdown: string; oneLine?: boolean }) {
  const parts = useMemo(() => planDetailParts(markdown), [markdown]);
  return (
    <div className={oneLine ? 'ib-pc-detail ib-pc-line' : 'ib-pc-detail'}>
      {parts.map((part, i) =>
        part.kind === 'needs' ? (
          <p key={i} className="ib-pc-needs" data-plan-needs-you="">
            <StepGlyph status="waiting" />
            <span className="ib-pc-needs-w">Needs you</span>{' '}
            <span dir="auto">{part.text}</span>
          </p>
        ) : (
          <DetailMarkdown key={i} markdown={part.text} />
        ),
      )}
    </div>
  );
}

const NO_ANNOTATIONS: never[] = [];
const noop = () => {};

/** Markdown in a step's detail: the message's renderer (text, a fenced mermaid or html, code), read-only; its words take the host's comments. */
function DetailMarkdown({ markdown }: { markdown: string }) {
  const blocks = useMemo(() => parseMarkdownToBlocks(markdown, { frontmatter: false }), [markdown]);
  return (
    <div className="ib-pc-md">
      <Viewer
        blocks={blocks}
        markdown={markdown}
        annotations={NO_ANNOTATIONS}
        onAddAnnotation={noop}
        onSelectAnnotation={noop}
        selectedAnnotationId={null}
        mode="selection"
        clickAWord={false}
        taterMode={false}
        maxWidth={null}
        stickyActions={false}
        disableCodePathValidation
        answerOnly
        readOnly
        questionDecisionLines={false}
        nativeDiagramPoster
        nativeDiagramCompactCard
      />
    </div>
  );
}
