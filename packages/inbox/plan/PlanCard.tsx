import { useEffect, useMemo, useRef, useState } from 'react';
import { PageFrame, previewOf } from '../components/ArtifactsView';
import { Viewer } from '@plannotator/ui/components/Viewer';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { INBOX_PLAN_EMPHASIS_RE, INBOX_PLAN_STEPS_MAX, inboxPlanStates, parseInboxPlanBlock, type InboxPlanState, type ParsedInboxPlan } from '@plannotator/core/inbox-actions';
import { isInboxNote, readInboxAttachmentKind, type InboxAttachmentState, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { Icon, PlanBookGlyph } from '../icons';
import { iconOf, sizeLine } from '../components/AttachmentTiles';
import { FileName } from '../components/FileName';
import { useInboxFileSource } from '../fileSource';
import { readableVersion } from '../attachments';
import { drawnImageUrl, TILE_IMAGE_WIDTH } from '../images';
import { whenTime } from '../format';
import { NO_ANNOTATIONS, noop } from '../thread/helpers';
import { PlanCardFrame } from './PlanCardFrame';
import { useSharedPlanThread, type SharedPlanThread } from './planShare';
import { planCarrierOf, planCommentPlaces, planCommentWords, planDetailParts, planFiles, planFoldOf, planFoldWords, planFootOf, planProgressOf, planProgressWords, planStatusWords } from './planModel';
import { StepGlyph, StepsPie } from '../steps/StepsMarks';
import { DecisionRows, DecisionsLine, PlanGoal, useDecisionFold } from './PlanDecisions';
import { planChanges, planChangeWords, planFootActions, planShownSwitches, type PlanFootAction } from './planDecisionsModel';
import { usePlanSwitches } from './planSwitches';
import { useRepaintRevealed } from '../parts/MessageBody/revealedText';
import type { InboxStepStatus } from '@plannotator/core/inbox-types';

/** A step's checklist state, read aloud beside its number after Start. */
const STEP_STATUS_WORDS: Record<InboxStepStatus, string> = { todo: 'To do', doing: 'In progress', done: 'Done', waiting: 'Waiting on you', dropped: 'Dropped' };

/** The note on a card whose agent wrote more steps than a plan holds (the rest are drawn under it, as written). */
export const PLAN_OVER_WORDS = `Only the first ${INBOX_PLAN_STEPS_MAX} are steps; the rest follow as written.`;

/** Whether a block is the message's plan (the Viewer keeps its words commentable: `directiveBlockTextComments`). */
export const isPlanBlock = (block: { directiveKind?: string }) => block.directiveKind === 'plan';

/**
 * The plan card in an agent's message (core inbox-plan-block.ts; study `.ops/keep/plan-card-20261210`): drawn in
 * place of the message's `:::plan` block. Undefined for any other block (a second plan block reads as its text).
 */
export function planCardFor(message: InboxMessageWire, block: { startLine: number }, live: boolean) {
  const plan = parseInboxPlanBlock(message.body);
  if (!plan || plan.startLine !== block.startLine) return undefined;
  return <PlanCardSlot message={message} plan={plan} live={live} />;
}

function PlanCardSlot({ message, plan, live }: { message: InboxMessageWire; plan: ParsedInboxPlan; live: boolean }) {
  const share = useSharedPlanThread(message.thread_id);
  const state = useMemo(() => (share ? inboxPlanStates(share.messages, isInboxNote).get(message.id) : null), [share, message.id]) ?? { message_id: message.id, version: 1, state: 'open' as const, result: null, replied: false };
  const [unfolded, setUnfolded] = useState(false);
  const slotRef = useRef<HTMLDivElement>(null);
  // A version the agent replaced folds to one line ("Plan · version 1 · sent back with 3 comments"); a press opens it,
  // and the open card's band chevron folds it back. Focus follows the press: the fold-back chevron, then the line.
  const replaced = state.state === 'superseded' || (state.state === 'sent_back' && !isNewest(share, message.id));
  const turn = (next: boolean) => {
    setUnfolded(next);
    requestAnimationFrame(() => slotRef.current?.querySelector<HTMLElement>(next ? '[data-plan-fold-back]' : '[data-plan-fold]')?.focus());
  };
  if (replaced && !unfolded) {
    return (
      <div ref={slotRef} className="ib-pc-slot">
        <button type="button" className="ib-sp-band ib-pc-fold annotation-exclude" aria-expanded={false} onClick={() => turn(true)} data-plan-fold="">
          <span className="ib-sp-mark" aria-hidden="true">
            <PlanBookGlyph />
          </span>
          <span className="ib-sp-title">Plan</span>
          <span className="ib-sp-status">{planFoldWords(state)}</span>
          <Icon name="chevR" size={13} />
        </button>
      </div>
    );
  }
  return (
    <div ref={slotRef} className="ib-pc-slot">
      <PlanCard message={message} plan={plan} state={state} share={share} live={live} onFoldBack={replaced ? () => turn(false) : undefined} />
    </div>
  );
}

/** The thread holds a newer plan than this one (its sent-back card then folds to one line). */
function isNewest(share: SharedPlanThread | null, id: string): boolean {
  if (!share) return true;
  const plans = share.messages.filter((m) => m.author.kind === 'agent' && parseInboxPlanBlock(m.body));
  return plans.at(-1)?.id === id;
}

export function PlanCard({ message, plan, state, share, live, onFoldBack }: { message: InboxMessageWire; plan: ParsedInboxPlan; state: InboxPlanState; share: SharedPlanThread | null; live: boolean; onFoldBack?: () => void }) {
  const sectionRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const own = useMemo(() => (share?.files ?? []).filter((f) => f.message_id === message.id), [share?.files, message.id]);
  const { files, fullId } = useMemo(() => planFiles(plan, own), [plan, own]);
  const places = useMemo(() => planCommentPlaces({ messageId: message.id, plan, fileIds: files.map((f) => f.id), records: share?.records ?? [] }), [message.id, plan, files, share?.records]);
  // Key decisions (plan/PlanDecisions.tsx): the person's switches, a draft until a Start or Send back carries them.
  const answerable = state.state === 'open' && live && share !== null && onFoldBack === undefined;
  const drafts = usePlanSwitches(message.thread_id, message.id, plan, answerable, state.state === 'started' || state.state === 'sent_back');
  const switches = planShownSwitches(state, drafts.switches);
  const changes = planChanges(plan.decisions, switches);
  const sentChanges = changes.map((c) => ({ key: c.key, title: c.title, from: c.from, to: c.to }));
  const dfold = useDecisionFold();
  const foot = planFootOf(state, places.total, live && share !== null, onFoldBack !== undefined, changes.length);
  const actions = planFootActions(places.total, changes.length);
  const run = (action: PlanFootAction) => {
    if (action.kind === 'change') return share!.change(message);
    const decisions = sentChanges.length > 0 ? sentChanges : undefined;
    void press(() => (action.outcome === 'start' ? share!.start(message.id, decisions) : share!.sendWith(message.id, action.outcome, decisions)), true);
  };
  const footButton = (action: PlanFootAction, primary: boolean) => (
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
  // After Start: each step's mark from the checklist of the agent carrying it out (its author, or the one the Start
  // was sent to) while it still is the plan's steps (planProgressOf).
  const progress = useMemo(() => (state.state === 'started' ? planProgressOf(plan, planCarrierOf(message, share?.messages ?? []), share?.steps ?? []) : null), [state.state, plan, message, share?.messages, share?.steps]);
  // A decision or a step that opened shows words that were out of the page when the comments were drawn (decisions
  // are folded at load): the comments on them are drawn again (parts/MessageBody/revealedText.ts).
  const repaintRevealed = useRepaintRevealed();
  useEffect(() => {
    if (sectionRef.current) repaintRevealed(sectionRef.current);
  }, [repaintRevealed, dfold.listed, dfold.open, openSteps]);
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
  const press = async (run: () => Promise<void>, focusCard: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await run();
      // The foot's buttons are gone once it went: focus stays in the card.
      if (focusCard) requestAnimationFrame(() => sectionRef.current?.querySelector<HTMLElement>('[data-plan-card-focus]')?.focus());
    } finally {
      setBusy(false);
    }
  };
  const nameOf = (id: string) => files.find((f) => f.id === id)?.name ?? 'a file';
  return (
    <div ref={sectionRef} className="ib-pc" data-plan-card={message.id} data-plan-state={state.state}>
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
                      <span className="ib-pc-where-w">{planCommentWords(places, fullId, nameOf, (plan.decisions ?? []).map((d) => d.title))}</span>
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
        {files.length > 0 && <PlanTiles files={files} fullId={fullId} counts={places.files} openId={share?.openId ?? null} onOpen={share?.open} />}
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
                <DecisionRows plan={plan} switches={switches} onSwitch={answerable ? drafts.set : undefined} counts={places.decisions} open={dfold.open} onToggle={dfold.toggleRow} renderText={(markdown) => <StepDetail markdown={markdown} />} />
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
export function titleParts(title: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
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

const codeParts = (text: string, key: number): React.ReactNode[] =>
  text.split(/(`[^`]+`)/).filter((part) => part !== '').map((part, i) => (/^`[^`]+`$/.test(part) ? <code key={`${key}-${i}`}>{part.slice(1, -1)}</code> : part));

/** An html file's tile: its page drawn small, as the Artifacts page draws it (no script, no pointer); its kind icon until read or when it cannot be. */
function HtmlThumb({ file }: { file: InboxAttachmentState }) {
  const source = useInboxFileSource();
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    previewOf(source, file).then(
      (preview) => !cancelled && setHtml(preview.html ?? preview.text),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [source, file]);
  return html ? <PageFrame html={html} /> : <Icon name={iconOf(file)} size={16} />;
}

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

/** Markdown in a step's detail: the message's renderer (text, a fenced mermaid or html, code), read-only; its words take the message's comments. */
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

/** The plan's files as compact tiles sized to their words, wrapping: the full plan first, with its quiet line. */
function PlanTiles({ files, fullId, counts, openId, onOpen }: { files: readonly InboxAttachmentState[]; fullId: string | null; counts: ReadonlyMap<string, number>; openId: string | null; onOpen?: (file: InboxAttachmentState) => void }) {
  const source = useInboxFileSource();
  return (
    <div className="ib-pc-files annotation-exclude" data-plan-files="">
      {files.map((file) => {
        const full = file.id === fullId;
        const count = counts.get(file.id) ?? 0;
        // Comments waiting on a file: "Full plan · 2 comments", "720 × 400, 6 KB, 1 comment"; a narrow card shows the count alone.
        const base = full ? 'Full plan' : sizeLine(file);
        const countWords = count > 0 ? `${count} ${count === 1 ? 'comment' : 'comments'}` : '';
        const line = countWords ? `${base}${full ? ' · ' : ', '}${countWords}` : base;
        const image = readInboxAttachmentKind(file.kind) === 'image';
        const html = !full && readInboxAttachmentKind(file.kind) === 'html';
        return (
          <button
            key={file.id}
            type="button"
            className="ib-pc-file"
            aria-current={openId === file.id ? 'true' : undefined}
            aria-label={`Open ${file.name}, ${line}`}
            onClick={() => onOpen?.(file)}
            disabled={!onOpen}
            data-plan-file={file.name}
            data-plan-full={full ? '' : undefined}
            data-plan-commented={count > 0 ? '' : undefined}
          >
            <span className={image || html ? 'ib-pc-fi ib-pc-thumb' : 'ib-pc-fi'} aria-hidden="true">
              {full ? <PlanBookGlyph /> : image ? <img src={drawnImageUrl(source.imageUrl(file, readableVersion(file)), file.width, TILE_IMAGE_WIDTH)} alt="" loading="lazy" draggable={false} /> : html ? <HtmlThumb file={file} /> : <Icon name={iconOf(file)} size={16} />}
            </span>
            <span className="ib-pc-ft">
              <FileName name={file.name} className="ib-pc-fn" ext />
              <span className="ib-pc-fl">
                {countWords ? (
                  <>
                    <span className="ib-pc-fb">{`${base}${full ? ' · ' : ', '}`}</span>
                    <span className="ib-pc-fc">{countWords}</span>
                  </>
                ) : (
                  base
                )}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
