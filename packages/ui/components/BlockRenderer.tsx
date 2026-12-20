import React from "react";
import type { Block } from "../types";
import { InlineMarkdown, SourceLikeInlineContext } from "./InlineMarkdown";
import { ListItemBody } from "./ListItemBody";
import { imageRowProps, ImageRowsContext } from "./imageRow";
import { LinkCardContext, linkLinesOf } from "./linkCard";
import { inlineHtmlDrawsNothing, opensDroppedHtmlTag } from "../utils/inlineHtmlTags";
import { CodeBlock } from "./blocks/CodeBlock";
import { HtmlBlock } from "./blocks/HtmlBlock";
import { Callout } from "./blocks/Callout";
import { AlertBlock } from "./blocks/AlertBlock";
import { BlockquoteBlock } from "./blocks/BlockquoteBlock";
import { TableBlock } from "./blocks/TableBlock";
import { MathBlock } from "./blocks/MathBlock";
import { QuestionBlock, type QuestionBlockProps } from "./blocks/QuestionBlock";
import { sourceLineAttrs } from "../utils/sourceLineAttrs";
import {
  indexQuestionBlocks,
  isQuestionDirectiveKind,
  type IndexedQuestion,
  type QuestionAnswer,
} from "@plannotator/core/question-block";

/** A question block rendered outside a Viewer's document index (plan diff,
 *  other markdown surfaces): parsed alone, unnumbered. Its contract lines
 *  show as context unless the host asks for them (`questionContractLines`). */
const standaloneQuestion = (block: Block, contractLines: boolean): IndexedQuestion | undefined => {
  const [indexed] = indexQuestionBlocks([block], { contractLines });
  return indexed ? { ...indexed, number: 0 } : undefined;
};

const BlockRendererBody: React.FC<{
  block: Block;
  onOpenLinkedDoc?: (path: string) => void;
  onOpenCodeFile?: (path: string) => void;
  imageBaseDir?: string;
  onImageClick?: (src: string, alt: string) => void;
  onToggleCheckbox?: (blockId: string, checked: boolean) => void;
  checkboxOverrides?: Map<string, boolean>;
  orderedIndex?: number | null;
  githubRepo?: string;
  repoHost?: string;
  headingAnchorId?: string;
  onNavigateAnchor?: (hash: string) => void;
  /** `:::question` blocks: this block's entry in the document's question
   *  index (numbering, key, prompt line) and the document's question count.
   *  Absent, a question block is parsed on its own and shows no "N of M". */
  question?: IndexedQuestion;
  questionTotal?: number;
  /** The answer to draw (from the annotation carrying `questionAnswer`). */
  questionAnswer?: QuestionAnswer;
  /** Absent: question blocks render read-only. */
  onAnswerQuestion?: (blockId: string, answer: QuestionAnswer | null, key: string) => void;
  /** Explicit save mode for question cards (see `QuestionBlock`). */
  onSaveQuestionAnswer?: QuestionBlockProps['onSaveAnswer'];
  /** Label of the explicit-save-mode Save button (see `QuestionBlock`). */
  saveQuestionAnswerLabel?: QuestionBlockProps['saveLabel'];
  /** Host actions in a question card's footer (see `QuestionBlock`). */
  renderQuestionFooter?: QuestionBlockProps['renderFooter'];
  /** Whether answering this question records a decision (see `QuestionBlock`). */
  questionDecisionRecording?: QuestionBlockProps['decisionRecording'];
  /** `'any'` lets a question without a decision line carry the tag (see `QuestionBlock`). */
  questionDecisionScope?: QuestionBlockProps['decisionScope'];
  /** Makes the "Records a decision" tag a toggle (see `QuestionBlock`). */
  onToggleQuestionDecisionRecording?: QuestionBlockProps['onToggleDecisionRecording'];
  /** Opens the host's decision card from the tag's words (see `QuestionBlock`). */
  onOpenQuestionDecision?: QuestionBlockProps['onOpenDecision'];
  /** `'none'` hides the card's own status tag (see `QuestionBlock`). */
  questionStatusTag?: QuestionBlockProps['statusTag'];
  /** The host's words for a question's status tag (see `QuestionBlock`). */
  questionStatusLabel?: QuestionBlockProps['statusLabel'];
  /** Host content under a question's prompt (see `QuestionBlock`). */
  renderQuestionBelowPrompt?: QuestionBlockProps['renderBelowPrompt'];
  /** Host content right after a question's choices (see `QuestionBlock` `renderAfterChoices`). */
  renderQuestionAfterChoices?: QuestionBlockProps['renderAfterChoices'];
  /** Read a standalone question's contract lines into the card (default
   *  false: context). A `question` the host passes was parsed by the host. */
  questionContractLines?: boolean;
  /** Picture choices as tiles (see `QuestionBlock` `pictureChoices`). */
  questionPictureChoices?: QuestionBlockProps['pictureChoices'];
  /** A label over each picture tile (see `QuestionBlock` `pictureBadge`). */
  questionPictureBadge?: QuestionBlockProps['pictureBadge'];
  /** A picture tile's zoom, with its question and choice (see `QuestionBlock` `onZoomChoice`). */
  onQuestionPictureZoom?: QuestionBlockProps['onZoomChoice'];
  /** A picture tile's second opener, on hover (see `QuestionBlock` `onViewChoice`). */
  onQuestionPictureView?: QuestionBlockProps['onViewChoice'];
  /** A picture choice's size before it loads (see `QuestionBlock` `pictureSize`). */
  questionPictureSize?: QuestionBlockProps['pictureSize'];
  /** Accept recommended, gentler (see `QuestionBlock` `acceptBehavior`). */
  questionAcceptBehavior?: QuestionBlockProps['acceptBehavior'];
  questionLayout?: QuestionBlockProps['layout'];
  /** The one-tap question card (see `QuestionBlock` `compact`). */
  questionCompact?: QuestionBlockProps['compact'];
}> = ({ block, onOpenLinkedDoc, onOpenCodeFile, imageBaseDir, onImageClick, onToggleCheckbox, checkboxOverrides, orderedIndex, githubRepo, repoHost, headingAnchorId, onNavigateAnchor, question, questionTotal, questionAnswer, onAnswerQuestion, onSaveQuestionAnswer, saveQuestionAnswerLabel, renderQuestionFooter, questionDecisionRecording, questionDecisionScope, onToggleQuestionDecisionRecording, onOpenQuestionDecision, questionStatusTag, questionStatusLabel, renderQuestionBelowPrompt, renderQuestionAfterChoices, questionContractLines = false, questionPictureChoices, questionPictureBadge, onQuestionPictureZoom, onQuestionPictureView, questionPictureSize, questionAcceptBehavior, questionLayout, questionCompact }) => {
  const imageRows = React.useContext(ImageRowsContext);
  const sourceLike = React.useContext(SourceLikeInlineContext);
  const linkCard = React.useContext(LinkCardContext);
  switch (block.type) {
    case 'heading': {
      const Tag = `h${block.level || 1}` as React.ElementType;
      const styles = {
        1: 'relative text-2xl font-bold mb-4 mt-6 first:mt-0 tracking-tight',
        2: 'relative text-xl font-semibold mb-3 mt-8 text-foreground/90',
        3: 'relative text-base font-semibold mb-2 mt-6 text-foreground/80',
      }[block.level || 1] || 'relative text-base font-semibold mb-2 mt-4';
      return (
        <Tag
          id={headingAnchorId}
          className={`${styles} [overflow-wrap:anywhere]`}
          dir="auto"
          data-block-id={block.id}
          data-block-type="heading"
          {...sourceLineAttrs(block)}
        >
          <InlineMarkdown imageBaseDir={imageBaseDir} onImageClick={onImageClick} text={block.content} onOpenLinkedDoc={onOpenLinkedDoc} onOpenCodeFile={onOpenCodeFile} githubRepo={githubRepo} repoHost={repoHost} onNavigateAnchor={onNavigateAnchor} />
        </Tag>
      );
    }

    case 'blockquote': {
      if (block.alertKind) {
        return (
          <AlertBlock
            blockId={block.id}
            sourceBlock={block}
            kind={block.alertKind}
            body={block.content}
            onOpenLinkedDoc={onOpenLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            githubRepo={githubRepo}
            repoHost={repoHost}
            onNavigateAnchor={onNavigateAnchor}
          />
        );
      }
      // One quote whatever it holds: its content is the quote's own markdown
      // (paragraphs, code fences, lists, nested quotes), see BlockquoteBlock.
      return (
        <BlockquoteBlock
          block={block}
          onOpenLinkedDoc={onOpenLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          imageBaseDir={imageBaseDir}
          onImageClick={onImageClick}
          githubRepo={githubRepo}
          repoHost={repoHost}
          onNavigateAnchor={onNavigateAnchor}
        />
      );
    }

    case 'list-item': {
      const indent = (block.level || 0) * 1.25; // 1.25rem per level
      const isCheckbox = block.checked !== undefined;
      const isChecked = checkboxOverrides?.has(block.id)
        ? checkboxOverrides.get(block.id)!
        : block.checked;
      const isInteractive = isCheckbox && !!onToggleCheckbox;
      const textClass = `text-sm leading-relaxed [overflow-wrap:anywhere] ${isCheckbox && isChecked ? 'text-muted-foreground line-through' : 'text-foreground/90'}`;
      const inlineProps = { imageBaseDir, onImageClick, onOpenLinkedDoc, onOpenCodeFile, githubRepo, repoHost, onNavigateAnchor };
      return (
        <div
          className="relative flex items-start gap-3 my-1.5"
          data-block-id={block.id}
          data-rich-list-level={block.level || 0}
          data-rich-list-kind={block.ordered ? 'ol' : 'ul'}
          data-rich-list-index={orderedIndex ?? undefined}
          data-rich-list-checked={isCheckbox ? String(isChecked) : undefined}
          // The item's own direction (its first letter: Hebrew or Arabic reads right to left, marker on the right),
          // so the indent is on the side it starts from.
          dir="auto"
          style={{ marginInlineStart: `${indent}rem` }}
          {...sourceLineAttrs(block)}
        >
          <ListItemBody
            level={block.level || 0}
            ordered={block.ordered}
            orderedIndex={orderedIndex}
            checked={isChecked}
            interactive={isInteractive}
            onToggle={isInteractive ? () => onToggleCheckbox!(block.id, !isChecked) : undefined}
            textClassName={textClass}
            content={block.content}
            renderInline={(text) => <InlineMarkdown {...inlineProps} text={text} />}
          />
        </div>
      );
    }

    case 'code':
      return <CodeBlock block={block} isHovered={false} />;

    case 'table':
      return (
        <TableBlock
          block={block}
          imageBaseDir={imageBaseDir}
          onImageClick={onImageClick}
          onOpenLinkedDoc={onOpenLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          githubRepo={githubRepo}
          repoHost={repoHost}
          onNavigateAnchor={onNavigateAnchor}
        />
      );

    case 'math':
      return <MathBlock block={block} />;

    case 'hr':
      return (
        <div className="relative my-8" data-block-id={block.id} {...sourceLineAttrs(block)}>
          <hr className="border-border/30" />
        </div>
      );

    case 'html':
      // In a view of the source (the rendered diff), a line opened by a tag the sanitizer drops prints as the
      // paragraph of text it was before such lines became HTML blocks.
      if (sourceLike && opensDroppedHtmlTag(block.content)) return paragraph();
      return <HtmlBlock block={block} imageBaseDir={imageBaseDir} onOpenLinkedDoc={onOpenLinkedDoc} onOpenCodeFile={onOpenCodeFile} onNavigateAnchor={onNavigateAnchor} />;

    case 'directive': {
      const kind = block.directiveKind || 'note';
      if (isQuestionDirectiveKind(kind)) {
        // An unparseable question (no prompt) falls through to the callout.
        const indexed = question ?? standaloneQuestion(block, questionContractLines);
        if (indexed) {
          return (
            <QuestionBlock
              blockId={block.id}
              sourceBlock={block}
              indexed={indexed}
              total={questionTotal ?? 0}
              answer={questionAnswer}
              onAnswer={onAnswerQuestion}
              onSaveAnswer={onSaveQuestionAnswer}
              saveLabel={saveQuestionAnswerLabel}
              renderFooter={renderQuestionFooter}
              decisionRecording={questionDecisionRecording}
              decisionScope={questionDecisionScope}
              onToggleDecisionRecording={onToggleQuestionDecisionRecording}
              onOpenDecision={onOpenQuestionDecision}
              statusTag={questionStatusTag}
              statusLabel={questionStatusLabel}
              renderBelowPrompt={renderQuestionBelowPrompt}
              renderAfterChoices={renderQuestionAfterChoices}
              pictureChoices={questionPictureChoices}
              pictureBadge={questionPictureBadge}
              onZoomChoice={onQuestionPictureZoom}
              onViewChoice={onQuestionPictureView}
              pictureSize={questionPictureSize}
              acceptBehavior={questionAcceptBehavior}
              layout={questionLayout}
              compact={questionCompact}
              onOpenLinkedDoc={onOpenLinkedDoc}
              onOpenCodeFile={onOpenCodeFile}
              imageBaseDir={imageBaseDir}
              onImageClick={onImageClick}
              githubRepo={githubRepo}
              repoHost={repoHost}
              onNavigateAnchor={onNavigateAnchor}
            />
          );
        }
      }
      return (
        <Callout
          blockId={block.id}
          sourceBlock={block}
          kind={kind}
          body={block.content}
          containerClassName={`directive directive-${kind} my-4 px-4 py-3 rounded-md border`}
          blockType="directive"
          kindAttribute={kind}
          onOpenLinkedDoc={onOpenLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          imageBaseDir={imageBaseDir}
          onImageClick={onImageClick}
          githubRepo={githubRepo}
          repoHost={repoHost}
          onNavigateAnchor={onNavigateAnchor}
        />
      );
    }

    default:
      return paragraph();
  }

  function paragraph() {
    // A line that is only a link draws as the host's card (linkCard.tsx); the lines around it stay text.
    const parts: (string | React.ReactNode)[] = [];
    for (const part of (linkCard && block.type === "paragraph" && linkLinesOf(block.content)) || []) {
      const drawn = typeof part === "string" ? part : linkCard!(part) ?? (part.label ? `[${part.label}](${part.href})` : part.href);
      const last = parts.length - 1;
      if (typeof drawn === "string" && typeof parts[last] === "string") parts[last] = `${parts[last]}\n${drawn}`;
      else parts.push(drawn);
    }
    if (parts.some((part) => typeof part !== "string")) {
      return (
        <div className="relative mb-4 flex flex-col gap-2" data-block-id={block.id} data-link-cards="" dir="auto" {...sourceLineAttrs(block)}>
          {parts.map((part, i) =>
            typeof part === "string" ? (
              <p key={i} className="leading-relaxed text-foreground/90 text-[15px] [overflow-wrap:anywhere]" dir="auto">
                <InlineMarkdown imageBaseDir={imageBaseDir} onImageClick={onImageClick} text={part as string} onOpenLinkedDoc={onOpenLinkedDoc} onOpenCodeFile={onOpenCodeFile} githubRepo={githubRepo} repoHost={repoHost} onNavigateAnchor={onNavigateAnchor} />
              </p>
            ) : (
              <React.Fragment key={i}>{part}</React.Fragment>
            ),
          )}
        </div>
      );
    }
    // Images only: one row of equal height, or one image capped in height (imageRow.tsx).
    const imageRow = imageRowProps(block.content, imageRows);
    return (
      <p
        className={`relative mb-4 leading-relaxed text-foreground/90 text-[15px] [overflow-wrap:anywhere]${imageRow.className ? ` ${imageRow.className}` : ''}`}
        // Each block takes its direction from its first letter (right to left for Hebrew or Arabic); English is unchanged.
        dir="auto"
        data-image-row={imageRow['data-image-row']}
        // Only raw HTML the sanitizer drops (`<script>…</script>` after a heading): no gap, still a `<p>`.
        // In a view of the source (the rendered diff) it prints, as it did before.
        hidden={(!sourceLike && inlineHtmlDrawsNothing(block.content)) || undefined}
        data-block-id={block.id}
        // Blank lines the person typed (parse option keepBlankLines): N lines in all. This margin collapses with the
        // previous block's bottom margin (mb-4), so the gap is max(the two), i.e. N lines, not N lines plus 1rem.
        style={block.blankLinesBefore ? { marginTop: `${block.blankLinesBefore}lh` } : undefined}
        data-blank-lines={block.blankLinesBefore}
        {...sourceLineAttrs(block)}
      >
        <InlineMarkdown imageBaseDir={imageBaseDir} onImageClick={onImageClick} text={block.content} onOpenLinkedDoc={onOpenLinkedDoc} onOpenCodeFile={onOpenCodeFile} githubRepo={githubRepo} repoHost={repoHost} onNavigateAnchor={onNavigateAnchor} />
      </p>
    );
  }
};

export const BlockRenderer = React.memo(BlockRendererBody);
