/**
 * One message's body: its text with its question cards, action items and context notes, the person's comments on
 * it, and its pictures. Drawn inside parts/MessageView.tsx, which draws it again only when what it draws from changed.
 * Its pieces are hooks beside it, called in the order its effects always ran.
 */
import type { InboxAttachment } from '@plannotator/core/inbox-types';
import type { FileRef } from '../../fileRefs';
import { useContext, useCallback, useMemo, useRef, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { Viewer } from '@plannotator/ui/components/Viewer';
import { useRefHoverCards } from '@plannotator/ui/components/RefHoverCard';
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { useInitiativePeek } from '../../components/InitiativePeek';
import type { Block } from '@plannotator/ui/types';
import { ImageLightbox } from '../../viewerParts';
import { PicturesLightbox } from '../../choicePictures';
import { ImageResolverContext } from '@plannotator/ui/components/ImageResolverContext';
import { SoftLineBreaksContext } from '@plannotator/ui/components/InlineMarkdown';
import { ImageRowsContext } from '@plannotator/ui/components/imageRow';
import { useRefRepo } from '../../links';
import { OpenInCodeSpans } from '../../components/OpenIn';
import { readsServedFor, useLinkedReadsRev } from '../../linkedReads';
import { FileRefCodeSpans } from '../../components/FileRefSpan';
import { InlineReuseLayer } from '../../reuse';
import { SkillsLine } from '../../components/SkillsLine';
import { noteSkillOpener } from '../../skillOpener';
import { SkillChips } from './SkillChips';
import { ReceiptDetails, AsSentLink, SentFeedbackRows, SentRawText } from '../SentFeedback/SentFeedback';
import { useSentRows } from './useSentRows';
import { PullDetailsLine } from '../../pulls/PullDetailsLine';
import { HostMark } from '../../icons';
import type { MessageBodyProps } from './types';
import { noop } from '../../thread/helpers';
import { isPendingReply } from '../../thread/pendingReply';
import { sentPartViewer } from './sentPartViewer';
import { useBodyText } from './useBodyText';
import { useBodyImages } from './useBodyImages';
import { PictureRetry } from './PictureRetry';
import { useBodyLinks } from './useBodyLinks';
import { useFileRefs } from './useFileRefs';
import { useQuestionCards } from './useQuestionCards';
import { diagramFileReader } from '../../components/DiagramFileReader';
import { useDiagramQuestionRoutes } from '../../ask/DiagramThreadScope';
import { messageSideSource } from '../../ask/sideSource';
import { diagramPartActions } from '../../ask/diagramPartActions';
import { useBodyComments } from './useBodyComments';
import { useMentionLink } from '../../mentionLinks';
import { useCommentPictures } from '../../commentPictures';
import { LocalLinkMatchContext } from '@plannotator/ui/components/LocalLinkContext';
import { threadRefLinkMatch } from '../../threadRefs/text';
import { isPlanBlock } from '../../plan/PlanCard';
import { QuestionLooksHost, useLooksHost } from './looksHost';
import { QuestionLooksLead } from '@plannotator/ui/components/blocks/QuestionLooks';
import { RevealedTextContext } from './revealedText';
import { routeOf } from '../../app/route';
import { writeRoute } from '../../app/writeRoute';

/** One message's text, with its question cards (exported for its DOM test). */
export function MessageBody({
  message,
  projectRoot,
  threadAttachments,
  openInFiles = false,
  repo,
  onOpenAttachment,
  onOpenFileRef,
  onOpenSkill,
  onOpenInlineImage,
  onOpenOptionSet, onOpenChoiceFile,
  onOpenUncapturedImage,
  readOnly,
  movedThread,
  answers,
  onPick,
  footerFor,
  skipStays,
  renderReplacedCard,
  renderReplacesLine,
  renderActions,
  renderRunBlock,
  renderPlan,
  comments,
  sentAnswers,
  sentActions,
  onJumpQuestion,
  sentComments,
  onOpenSentRow,
  imageBase,
  onImage,
  pictureBadge,
  inlineRefOf,
  replyFiles,
  contextNotes,
  onTryPrototype,
  onlyQuestion, drawnAbove, hideQuestionStatus,
  openFile, looksHost,
}: MessageBodyProps) {
  const { skills, pullDetails, actionsSent, replyParts, ownReply, replyFileList, shown, noteBlocks, noteAtLine, notesRef, restShown, feedbackShown, blocks, restBlocks, feedbackBlocks } = useBodyText({ message, onlyQuestion, drawnAbove, sentActions, sentAnswers, replyFiles, projectRoot, contextNotes });
  const refRepo = useRefRepo(repo);
  const refMatch = message.author.kind === 'agent' ? threadRefLinkMatch : null;
  // A bare `@name` links by who wrote it (mentionLinks.ts): X for Grok Bot, the project's forge for everyone else.
  const refUserLink = useMentionLink(message.author, refRepo);
  const { side: diagramSide, quote: diagramQuote, threadId: diagramThreadId } = useDiagramQuestionRoutes(message.id);
  // The body's pictures are drawn whole in a box; a very long one shows its top with "Show all"
  // (images.ts fitMessageImage, inbox.css). A click on a picture still opens it in the viewer.
  const bodyRef = useRef<HTMLDivElement>(null);
  const pressSelected = useRef(false);
  // A sent tag's preview: hover or focus, or a first tap on a touch screen (InitiativePeek).
  const tagPeek = useInitiativePeek(bodyRef);
  const { tapOpens } = tagPeek;
  const openHashtag = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as Element | null;
      // The preview is portaled: its own links are plain in-app links.
      if (target?.closest?.('[data-tag-peek]')) return;
      const link = target?.closest?.('a[href^="#board&initiative="], a[href^="#tag="]');
      if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (tapOpens(link)) return;
      writeRoute(routeOf(link.getAttribute('href')!));
    },
    [tapOpens],
  );
  // Hover cards for issue, PR and MR links in the body (ui RefHoverCard).
  const refCard = useRefHoverCards(bodyRef);
  const { refsOn, openFileRefRef } = useFileRefs({ message, projectRoot, onOpenFileRef, onOpenAttachment });
  const openFullRef = useRef(onOpenAttachment);
  openFullRef.current = onOpenAttachment;
  const onOpenFull = useCallback((attachment: InboxAttachment, start?: string) => openFullRef.current(attachment, start, 'full'), []);
  const openNamed = useCallback((ref: FileRef) => openFileRefRef.current?.(ref), [openFileRefRef]);
  const threadLooks = useLooksHost(looksHost, openFile, { message, projectRoot, threadAttachments, onOpenInlineImage, onOpenFull, onOpenNamed: refsOn ? openNamed : undefined });
  const { imageBaseDir, htmlEmbeds, resolveImage, fallback, setFallback, zoomed, setZoomed, onImageClick, onZoomChoice, pictureSizeOf, refOf } = useBodyImages({ message, blocks, imageBase, bodyRef, onOpenInlineImage, inlineRefOf, onImage, onOpenOptionSet, onOpenChoiceFile, onOpenUncapturedImage, openFileRefRef });
  // A code span's hover reads on the message's own machine, under its Code review switch (one set with this
  // computer's, `capability-set`; off there, it answers nothing): none for a machine too old to serve it.
  useLinkedReadsRev();
  const codeHovers = openInFiles && readsServedFor(message.id);
  const { tagLabels, tagAgents, tagLayerRef, tagMarks, resolveLocalLink } = useBodyLinks({ message, bodyRef, skills, replyFiles, replyFileList, projectRoot, threadAttachments, openInFiles, onOpenAttachment, setFallback, refsOn, openFileRefRef });
  const { renderFooter, acceptBehavior, notePick, questionCard, belowPrompt, directiveBlock, afterChoices, answerLocked, statusLabel } = useQuestionCards({ message, projectRoot, readOnly, movedThread, footerFor, skipStays, answers, renderReplacedCard, renderReplacesLine, renderActions, renderRunBlock, renderPlan, onTryPrototype, blocks, noteAtLine, notesRef, refRepo });
  const pictures = useCommentPictures();
  const { viewerRef, commentList, selectedBadge, selectBadge, commentsRef, addComment, restoreReport, sideButton, side, answerQuestion, embedAnnotate, repaintRevealed } = useBodyComments({ comments, message, blocks, onPick: (key, answer) => { notePick(key, answer); onPick(key, answer); }, pictures });
  // The message's live html blocks take comments on their elements where its text takes them (the pen under a block).
  const annotatableEmbeds = useMemo(() => (embedAnnotate ? { ...htmlEmbeds, annotate: embedAnnotate } : htmlEmbeds), [htmlEmbeds, embedAnnotate]);
  // The person's own reply: what it carried as the quiet list (parts/SentFeedback), null to draw it as before.
  const receipt = useContext(ReceiptDetails);
  const { sent, raw, toggleRaw, openRow } = useSentRows({ ownReply, replyParts, actionsSent, feedbackShown, sentAnswers, sentActions, sentComments, onOpenSentRow, onJumpQuestion });

  /** The sent reply's parts after the words (the rest, the feedback): read-only text (sentPartViewer.tsx). */
  const readOnlyViewer = (parts: Block[], markdown: string) =>
    sentPartViewer({ imageBaseDir, onImageClick, resolveLocalLink, refRepo, refUserLink, htmlEmbeds }, parts, markdown);

  // A sent message's skill opens its file beside the thread; focus comes back to what opened it (skillOpener.ts).
  const openSkill = onOpenSkill
    ? (name: string, from: HTMLElement) => {
        noteSkillOpener(from, message.thread_id);
        onOpenSkill(name);
      }
    : undefined;

  const openHighlight = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    const mark = target.closest?.<HTMLElement>('[data-bind-id], [data-highlight-id]');
    const id = mark?.getAttribute('data-bind-id') ?? mark?.getAttribute('data-highlight-id');
    // A link in the highlight stays a link. A comment not sent yet (its draft mark) is the Viewer's: it opens the box.
    if (!id || target.closest('a, button') || mark?.classList.contains('comment-draft')) return;
    const option = target.closest('[data-question-option]');
    if (option && !event.defaultPrevented && !option.querySelector('input:disabled')) return;
    // A press that ended in a selection (a drag, a double or triple click) is the comment toolbar's.
    commentsRef.current?.onOpen?.(pressSelected.current || event.detail > 1 ? null : id);
  };
  // Read on the way down: the highlighter takes the selection away at this mouseup, so the click finds none.
  const readPress = () => {
    pressSelected.current = window.getSelection()?.isCollapsed === false;
  };

  return (
    <ImageResolverContext.Provider value={resolveImage}>
    {/* A picture named before it was written shows once it is there (PictureRetry). */}
    <PictureRetry bodyRef={bodyRef} message={message} retries={(src) => refOf(src) !== null}>
    {/* The body fits its pictures itself (images.ts, `.ib-body img[data-ib-fit]`): no image rows from ui. */}
    <ImageRowsContext.Provider value={false}>
    <SoftLineBreaksContext.Provider value={ownReply}>
    {/* An agent's links to threads come to the link resolver too (threadRefs/). */}
    <LocalLinkMatchContext.Provider value={refMatch}>
    <OpenInCodeSpans scope={{ thread: message.thread_id, message: message.id }} on={codeHovers}>
    <FileRefCodeSpans on={refsOn} hover={codeHovers} scope={{ thread: message.thread_id, message: message.id }} openRef={openFileRefRef}>
    <div className="ib-body" data-message-id={isPendingReply(message) ? undefined : message.id} data-text-comments={comments ? '' : undefined} data-sent-reply={replyParts ? '' : undefined} ref={bodyRef} onMouseUpCapture={comments?.onOpen ? readPress : undefined} onClickCapture={openHashtag} onClick={comments?.onOpen ? openHighlight : undefined}>
      {refCard}
      {tagPeek.node}
      {/* "What <agent> got": the stored text in place of everything drawn; the link below stays the same button. */}
      {raw ? <SentRawText body={message.body} /> : <>
      {(!(replyParts || actionsSent || feedbackShown) || shown !== '') && (
      <QuestionLooksLead.Provider value>
      <QuestionLooksHost.Provider value={threadLooks}>
      <RevealedTextContext.Provider value={repaintRevealed}>
      <Viewer
        ref={viewerRef}
        blocks={blocks}
        markdown={shown}
        annotations={commentList}
        onAddAnnotation={comments ? addComment : noop} onDeleteAnnotation={comments?.onDelete}
        onEditAnnotation={comments ? (id, changes) => {
          const original = commentList.find(a => a.id === id);
          return original ? addComment({ ...original, ...changes }) : false;
        } : undefined}
        onSelectAnnotation={comments ? selectBadge : noop}
        selectedAnnotationId={comments ? (comments.revealed ?? comments.openId ?? selectedBadge) : null}
        textComments={comments !== undefined}
        textDeletions={comments !== undefined && message.author.kind === 'agent'}
        questionTextComments={comments !== undefined}
        suggestComment={comments?.suggest}
        // In a thread a drawing is a poster that opens large, where its parts' cards are small (the owner, 2026-12-02).
        nativeDiagramPoster nativeDiagramCompactCard
        diagramPartActions={diagramPartActions('', { quote: diagramQuote, side: comments?.onSide ?? diagramSide, sideButton },
          // As before: the source names the person's comments on the part's words (main's diagramAsk, context.text).
          scope => messageSideSource(message, { selected: scope.text, blockId: '', blocks, annotations: commentList }))}
        renderExpandedDiagramFile={diagramFileReader(diagramThreadId, message.id)}
        onOpenDiagramFile={refsOn ? (ref) => openFileRefRef.current?.({ from: 'root', path: ref.path, line: ref.start, lineEnd: ref.end }) : undefined}
        onSide={comments?.onSide ? side : undefined}
        sideButton={sideButton}
        allowImages={pictures}
        onRestoreReport={comments ? restoreReport : undefined}
        mode="selection"
        // A click on a word of a message makes nothing (the owner, 2026-11-10): a thread is read and clicked
        // through. Dragging over words still offers the comment; files and documents keep the click.
        clickAWord={false}
        taterMode={false}
        maxWidth={null}
        stickyActions={false}
        disableCodePathValidation
        imageBaseDir={imageBaseDir}
        onImageClick={onImageClick}
        onQuestionPictureZoom={onZoomChoice}
        resolveLocalLink={resolveLocalLink}
        refRepo={refRepo}
        refUserLink={refUserLink}
        answerOnly
        htmlEmbeds={annotatableEmbeds}
        // `readOnly` is about the question cards (answerLocked locks them); with comments on, the text still takes them.
        readOnly={readOnly && !comments}
        questionAnswers={answers}
        onlyQuestionKey={onlyQuestion}
        onAnswerQuestion={answerQuestion}
        renderQuestionFooter={renderFooter}
        // The Inbox records no decisions: a `Decision:` line an older agent wrote is context.
        questionDecisionLines={false}
        // The Inbox draws the contract lines (Stakes, Shows, Why, Can't be undone), approval "inbox-decision-mode".
        questionContractLines
        questionLayout="ledger"
        // Option lines (`Pros:`, `Cons:`, `Prototype:`) are read, not shown in the meaning line: the card draws the
        // Trade-offs table and the Try prototype tab (approval "inbox-question-tradeoffs").
        questionOptionLines
        // Change lines (`Where:`, `Before:`, `After:`): the card draws the place and each version (approval "before-after").
        questionChangeLines
        renderQuestionAfterChoices={onTryPrototype ? afterChoices : undefined}
        questionReadOnly={answerLocked}
        questionStatusLabel={statusLabel}
        questionStatusTag={hideQuestionStatus ? 'none' : undefined}
        questionPictureBadge={pictureBadge}
        questionPictureSize={pictureSizeOf}
        questionAcceptBehavior={acceptBehavior}
        renderQuestionCard={renderReplacedCard ? questionCard : undefined}
        renderQuestionBelowPrompt={renderReplacesLine ? belowPrompt : undefined}
        renderDirectiveBlock={renderActions || renderRunBlock || renderPlan || noteBlocks.length > 0 ? directiveBlock : undefined}
        // A plan's steps take comments like the message's other words (the card marks its own chrome excluded).
        directiveBlockTextComments={renderPlan ? isPlanBlock : undefined}
      />
      </RevealedTextContext.Provider>
      </QuestionLooksHost.Provider>
      </QuestionLooksLead.Provider>
      )}
      {/* Right after the words: the chips' buttons come in the words' order, before the names on the skills line. */}
      {skills && openSkill && <SkillChips bodyRef={bodyRef} messageId={message.id} skills={skills.skills} onOpen={openSkill} />}
      {replyParts && restShown && <div data-sent-rest="">{readOnlyViewer(restBlocks, restShown)}</div>}
      {/* The answers, action items and comments it carried, one row each (useSentRows); comments not drawn from their records stay text, whole. */}
      {sent && <SentFeedbackRows groups={sent.groups} onOpen={openRow} />}
      {!sent?.commentsAsRows && feedbackShown && <div data-reply-feedback="">{readOnlyViewer(feedbackBlocks, feedbackShown)}</div>}
      </>}
      {receipt !== null && (receipt || sent) ? (
        <details className="ib-co-receipt" onToggle={(e) => { if (raw && !e.currentTarget.open) toggleRaw(); }}>
          <summary data-fold-row="">Message details<FoldChev /></summary>
          {receipt && <span>{receipt}</span>}
          {sent && <AsSentLink agent={sent.agent} raw={raw} onToggle={toggleRaw} />}
        </details>
      ) : sent && <AsSentLink agent={sent.agent} raw={raw} onToggle={toggleRaw} />}
      {!raw && pullDetails && <PullDetailsLine details={pullDetails} />}
      {!raw && skills && <SkillsLine split={skills} onOpen={openSkill} />}
      {!raw && tagLabels && (
        <div className="ib-tg-marks" ref={tagLayerRef} aria-hidden="true" data-tag-marks="">
          {tagMarks.map((mark, index) => (
            <span key={index} className="ib-tg-mark" style={{ left: mark.left, top: mark.top, width: mark.size, height: mark.size }}>
              <HostMark host={tagAgents.get(mark.label)?.host} agent={tagAgents.get(mark.label)?.session} noStatus />
            </span>
          ))}
        </div>
      )}
      <InlineReuseLayer bodyRef={bodyRef} />
      {fallback && createPortal(<ImageLightbox src={fallback.src} alt={fallback.alt} onClose={() => setFallback(null)} />, document.body)}
      {zoomed && createPortal(<PicturesLightbox {...zoomed} onClose={() => setZoomed(null)} />, document.body)}
    </div>
    </FileRefCodeSpans>
    </OpenInCodeSpans>
    </LocalLinkMatchContext.Provider>
    </SoftLineBreaksContext.Provider>
    </ImageRowsContext.Provider>
    </PictureRetry>
    </ImageResolverContext.Provider>
  );
}
