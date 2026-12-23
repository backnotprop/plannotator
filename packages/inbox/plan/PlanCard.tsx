import { useEffect, useMemo, useRef, useState } from 'react';
import { PageFrame, previewOf } from '../components/ArtifactsView';
import { inboxPlanStates, parseInboxPlanBlock, type InboxPlanState, type ParsedInboxPlan } from '@plannotator/core/inbox-actions';
import { isInboxNote, readInboxAttachmentKind, type InboxAttachmentState, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { Icon, PlanBookGlyph } from '../icons';
import { iconOf, sizeLine } from '../components/AttachmentTiles';
import { FileName } from '../components/FileName';
import { useInboxFileSource } from '../fileSource';
import { readableVersion } from '../attachments';
import { drawnImageUrl, TILE_IMAGE_WIDTH } from '../images';
import { whenTime } from '../format';
import { useSharedPlanThread, type SharedPlanThread } from './planShare';
import { PlanCardView, PlanFoldLine, planCarrierOf, planCommentPlaces, planFiles, planProgressOf, planShownSwitches } from '@plannotator/ui/components/plan-card';
import { usePlanSwitches } from './planSwitches';
import { useRepaintRevealed } from '../parts/MessageBody/revealedText';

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
        <PlanFoldLine state={state} onOpen={() => turn(true)} />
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

/** The Inbox's plan card: the thread's facts (planShare.ts) and the person's switches (planSwitches.ts) into ui's PlanCardView. */
export function PlanCard({ message, plan, state, share, live, onFoldBack }: { message: InboxMessageWire; plan: ParsedInboxPlan; state: InboxPlanState; share: SharedPlanThread | null; live: boolean; onFoldBack?: () => void }) {
  const own = useMemo(() => (share?.files ?? []).filter((f) => f.message_id === message.id), [share?.files, message.id]);
  const { files, fullId } = useMemo(() => planFiles(plan, own), [plan, own]);
  const places = useMemo(() => planCommentPlaces({ messageId: message.id, plan, fileIds: files.map((f) => f.id), records: share?.records ?? [] }), [message.id, plan, files, share?.records]);
  // Key decisions: the person's switches, a draft until a Start or Send back carries them.
  const answerable = state.state === 'open' && live && share !== null && onFoldBack === undefined;
  const drafts = usePlanSwitches(message.thread_id, message.id, plan, answerable, state.state === 'started' || state.state === 'sent_back');
  // After Start: each step's mark from the checklist of the agent carrying it out (its author, or the one the Start
  // was sent to) while it still is the plan's steps (planProgressOf).
  const progress = useMemo(() => (state.state === 'started' ? planProgressOf(plan, planCarrierOf(message, share?.messages ?? []), share?.steps ?? []) : null), [state.state, plan, message, share?.messages, share?.steps]);
  // A decision or a step that opened shows words that were out of the page when the comments were drawn (decisions
  // are folded at load): the comments on them are drawn again (parts/MessageBody/revealedText.ts).
  const repaintRevealed = useRepaintRevealed();
  return (
    <PlanCardView
      id={message.id}
      plan={plan}
      state={state}
      live={live && share !== null}
      comments={places}
      switches={planShownSwitches(state, drafts.switches)}
      onSwitchDecision={answerable ? drafts.set : undefined}
      progress={progress}
      whenTime={whenTime}
      files={files.length > 0 ? <PlanTiles files={files} fullId={fullId} counts={places.files} openId={share?.openId ?? null} onOpen={share?.open} /> : null}
      fullPlanId={fullId}
      fileName={(id) => files.find((f) => f.id === id)?.name ?? 'a file'}
      onStart={(decisions) => share!.start(message.id, decisions)}
      onSendWithComments={(outcome, decisions) => share!.sendWith(message.id, outcome, decisions)}
      onChangeSomething={() => share!.change(message)}
      onFoldBack={onFoldBack}
      onReveal={repaintRevealed}
    />
  );
}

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
