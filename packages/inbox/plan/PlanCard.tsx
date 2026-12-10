import { useMemo, useRef, useState } from 'react';
import { Viewer } from '@plannotator/ui/components/Viewer';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { inboxPlanStates, parseInboxPlanBlock, type InboxPlanState, type ParsedInboxPlan } from '@plannotator/core/inbox-actions';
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
import { planCommentPlaces, planCommentWords, planFiles, planFoldWords, planFootOf, planStatusWords } from './planModel';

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
  // A version the agent replaced folds to one line ("Plan · version 1 · sent back with 3 comments"); a press opens it.
  const replaced = state.state === 'superseded' || (state.state === 'sent_back' && !isNewest(share, message.id));
  if (replaced && !unfolded) {
    return (
      <button type="button" className="ib-sp-band ib-pc-fold annotation-exclude" aria-expanded={false} onClick={() => setUnfolded(true)} data-plan-fold="">
        <span className="ib-sp-mark" aria-hidden="true">
          <PlanBookGlyph />
        </span>
        <span className="ib-sp-title">Plan</span>
        <span className="ib-sp-status">{planFoldWords(state)}</span>
        <Icon name="chevR" size={13} />
      </button>
    );
  }
  return <PlanCard message={message} plan={plan} state={state} share={share} live={live} />;
}

/** The thread holds a newer plan than this one (its sent-back card then folds to one line). */
function isNewest(share: SharedPlanThread | null, id: string): boolean {
  if (!share) return true;
  const plans = share.messages.filter((m) => m.author.kind === 'agent' && parseInboxPlanBlock(m.body));
  return plans.at(-1)?.id === id;
}

export function PlanCard({ message, plan, state, share, live }: { message: InboxMessageWire; plan: ParsedInboxPlan; state: InboxPlanState; share: SharedPlanThread | null; live: boolean }) {
  const sectionRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const own = useMemo(() => (share?.files ?? []).filter((f) => f.message_id === message.id), [share?.files, message.id]);
  const { files, fullId } = useMemo(() => planFiles(plan, own), [plan, own]);
  const places = useMemo(() => planCommentPlaces({ messageId: message.id, plan, fileIds: files.map((f) => f.id), records: share?.records ?? [] }), [message.id, plan, files, share?.records]);
  const foot = planFootOf(state, places.total, live && share !== null);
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
          </span>
        }
        statusProps={{ 'data-plan-status': '' }}
        count={state.state === 'open' || state.state === 'sent_back' ? `${plan.steps.length} ${plan.steps.length === 1 ? 'step' : 'steps'}` : null}
        countProps={{ 'data-plan-count': '' }}
        summary={plan.summary}
        summaryProps={{ 'data-plan-summary': '' }}
        foot={
          foot === 'start' ? (
            <div className="ib-sp-foot ib-pc-foot annotation-exclude" data-plan-foot="start">
              <span className="ib-pc-hint">Select words in a step to comment on it</span>
              <button type="button" className="ib-btn ib-ghost" disabled={busy} onClick={() => share!.change(message)} data-plan-change="">
                Change something
              </button>
              <button type="button" className="ib-btn ib-pri" disabled={busy} onClick={() => void press(() => share!.start(message.id), true)} data-plan-start="">
                Start
              </button>
            </div>
          ) : foot === 'send_back' ? (
            <div className="ib-sp-foot ib-pc-foot annotation-exclude" data-plan-foot="send_back">
              <span className="ib-pc-hint ib-pc-where" data-plan-comments="">
                <Icon name="comment" size={14} />
                {planCommentWords(places, fullId, nameOf)}
              </span>
              <button type="button" className="ib-btn ib-ghost" disabled={busy} onClick={() => void press(() => share!.sendWith(message.id, 'start_anyway'), true)} data-plan-start-anyway="">
                Start anyway
              </button>
              <button type="button" className="ib-btn ib-pri" disabled={busy} onClick={() => void press(() => share!.sendWith(message.id, 'send_back'), true)} data-plan-send-back="">
                {`Send back ${places.total} ${places.total === 1 ? 'comment' : 'comments'}`}
              </button>
            </div>
          ) : foot === 'waiting_version' ? (
            <div className="ib-sp-foot ib-pc-foot ib-pc-quiet annotation-exclude" data-plan-foot="waiting">
              Waiting for a new version
            </div>
          ) : null
        }
      >
        {files.length > 0 && <PlanTiles files={files} fullId={fullId} counts={places.files} openId={share?.openId ?? null} onOpen={share?.open} />}
        <ol className="ib-pc-steps">
          {plan.steps.map((step, i) => (
            <li key={i} className="ib-pc-step" data-plan-step={i + 1}>
              <span className="ib-pc-n annotation-exclude" aria-hidden="true">
                {i + 1}
              </span>
              <div className="ib-pc-body">
                <div className="ib-pc-title" dir="auto">
                  {step.title}
                </div>
                {step.detail && <StepDetail markdown={step.detail} />}
              </div>
            </li>
          ))}
        </ol>
      </PlanCardFrame>
    </div>
  );
}

/** A step's detail: the message's markdown renderer (text, a fenced mermaid or html, code), read-only; its words take the message's comments. */
function StepDetail({ markdown }: { markdown: string }) {
  const blocks = useMemo(() => parseMarkdownToBlocks(markdown, { frontmatter: false }), [markdown]);
  return (
    <div className="ib-pc-detail">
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
        const line = `${full ? 'Full plan' : sizeLine(file)}${count > 0 ? ` · ${count} ${count === 1 ? 'comment' : 'comments'}` : ''}`;
        const image = readInboxAttachmentKind(file.kind) === 'image';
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
          >
            <span className={image ? 'ib-pc-fi ib-pc-thumb' : 'ib-pc-fi'} aria-hidden="true">
              {full ? <PlanBookGlyph /> : image ? <img src={drawnImageUrl(source.imageUrl(file, readableVersion(file)), file.width, TILE_IMAGE_WIDTH)} alt="" loading="lazy" draggable={false} /> : <Icon name={iconOf(file)} size={16} />}
            </span>
            <span className="ib-pc-ft">
              <FileName name={file.name} className="ib-pc-fn" />
              <span className="ib-pc-fl">{line}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
