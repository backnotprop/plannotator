import { LineFeedbackToolsContext } from './LineFeedbackTools';
import React, { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useMentionAutocomplete } from '@plannotator/ui/hooks/useMentionAutocomplete';
import { countToolbarAction } from '@plannotator/ui/utils/usageCount';
import { MentionAutocompleteMenu, mentionActiveOptionId } from '@plannotator/ui/components/MentionAutocomplete';
import { holdCommentTags, tagsFromIds, useLiveCommentSource } from '../live/commentTags';
import { createPortal } from 'react-dom';
import { ToolbarState } from '../hooks/useAnnotationToolbar';
import { useTabIndent } from '../hooks/useTabIndent';
import { formatLineRange, formatTokenContext } from '../utils/formatLineRange';
import { AskAIInput } from './AskAIInput';
import { SuggestionDiff } from './SuggestionDiff';
import { SparklesIcon } from '@plannotator/ui/components/SparklesIcon';
import { ConventionalLabelPicker, type LabelDef } from './ConventionalLabelPicker';
import type { ConventionalLabel, ConventionalDecoration } from '@plannotator/ui/types';
import type { AIChatEntry } from '../hooks/useAIChat';
import { useDraggable } from '@plannotator/ui/hooks/useDraggable';
import { useConfigValue } from '@plannotator/ui/config';
import { isCommentSubmitKey, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import {
  hasPrimaryCoarsePointer,
  useVisibleViewportBounds,
  type VisibleViewportBounds,
} from '@plannotator/ui/hooks/useViewportEnvironment';

interface AnnotationToolbarProps {
  voiceTarget?: string;
  toolbarState: ToolbarState;
  toolbarRef: React.RefObject<HTMLDivElement | null>;
  commentText: string;
  setCommentText: (text: string) => void;
  suggestedCode: string;
  setSuggestedCode: React.Dispatch<React.SetStateAction<string>>;
  showSuggestedCode: boolean;
  setShowSuggestedCode: (show: boolean) => void;
  selectedOriginalCode?: string;
  isEditing?: boolean;
  askAIMode: boolean;
  setAskAIMode: (show: boolean) => void;
  setShowCodeModal: (show: boolean) => void;
  setShowCommentModal: (show: boolean) => void;
  onSubmit: () => void;
  onDismiss: () => void;
  onCancel: () => void;
  // Conventional Comments
  conventionalCommentsEnabled: boolean;
  conventionalLabel: ConventionalLabel | null;
  onConventionalLabelChange: (label: ConventionalLabel | null) => void;
  decorations: ConventionalDecoration[];
  onDecorationsChange: (decorations: ConventionalDecoration[]) => void;
  enabledLabels?: LabelDef[];
  // AI props
  aiAvailable?: boolean;
  onAskAI?: (question: string) => void;
  isAILoading?: boolean;
  onViewAIResponse?: (questionId?: string) => void;
  /** AI messages that overlap the current line selection */
  aiHistoryMessages?: AIChatEntry[];
  /**
   * A host where selected lines can only be asked about (the VS Code Guide
   * tab: no comments there): the toolbar opens on the Ask box, with no way to
   * switch to a comment.
   */
  askOnly?: boolean;
  onHostAsk?: () => void;
}

// The 338px border box contains the 320px composer, padding, and border.
const TOOLBAR_MAX_WIDTH = 338;
// Gap between the anchor and the toolbar's near edge when it flips above.
const TOOLBAR_ANCHOR_GAP = 10;
// Stand-in for the first render only, before the real height is measured.
const TOOLBAR_ESTIMATED_HEIGHT = 200;

interface ToolbarVerticalPlacement {
  top: number;
  maxHeight: number;
}

/**
 * Keeps the WHOLE toolbar — submit row included — inside the visible viewport.
 *
 * `anchorTop` is the toolbar's top when it sits below the anchor. When that
 * would push its bottom past the viewport (a selection on the last lines of a
 * file), the toolbar flips above the anchor instead of sliding up, so the
 * submit button stays on screen without scrolling (#1424). A toolbar taller
 * than the viewport has nowhere to go: it is pinned to the top edge and scrolls
 * internally, which is the only case where `maxHeight` actually binds.
 */
function computeToolbarVerticalPlacement(
  anchorTop: number,
  height: number | null,
  bounds: VisibleViewportBounds,
  { flip = false }: { flip?: boolean } = {},
): ToolbarVerticalPlacement {
  if (height !== null && height > bounds.height) {
    return { top: bounds.top, maxHeight: bounds.height };
  }

  const measured = height ?? TOOLBAR_ESTIMATED_HEIGHT;
  const preferred = flip && anchorTop + measured > bounds.bottom
    ? anchorTop - TOOLBAR_ANCHOR_GAP - measured
    : anchorTop;

  return {
    top: Math.max(bounds.top, Math.min(preferred, bounds.bottom - measured)),
    maxHeight: bounds.height,
  };
}

/** Floating comment input form that appears after line selection */
export const AnnotationToolbar: React.FC<AnnotationToolbarProps> = ({
  toolbarState,
  voiceTarget,
  toolbarRef,
  commentText,
  setCommentText,
  suggestedCode,
  setSuggestedCode,
  showSuggestedCode,
  setShowSuggestedCode,
  selectedOriginalCode,
  isEditing = false,
  askAIMode,
  setAskAIMode,
  setShowCodeModal,
  setShowCommentModal,
  onSubmit,
  onDismiss,
  onCancel,
  conventionalCommentsEnabled,
  conventionalLabel,
  onConventionalLabelChange,
  decorations,
  onDecorationsChange,
  enabledLabels,
  aiAvailable = false,
  onAskAI,
  isAILoading = false,
  onViewAIResponse,
  aiHistoryMessages = [],
  askOnly = false,
  onHostAsk,
}) => {
  const FeedbackTools = useContext(LineFeedbackToolsContext);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const coarsePointer = hasPrimaryCoarsePointer();
  const visibleBounds = useVisibleViewportBounds(coarsePointer ? 16 : 0);
  const toolbarWidth = Math.min(TOOLBAR_MAX_WIDTH, visibleBounds.width);
  const horizontalInset = toolbarWidth / 2;
  const suggestedCodeRef = useRef<HTMLTextAreaElement>(null);
  // The open suggestion box emptied over selected lines suggests removing them (#4797).
  const removingLines = showSuggestedCode && !!selectedOriginalCode && !suggestedCode.trim() && suggestedCode !== selectedOriginalCode;
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const liveSource = useLiveCommentSource();
  const mention = useMentionAutocomplete({ text: commentText, setText: setCommentText, textareaRef: commentRef, source: liveSource });
  const mentionListbox = useId();
  const submitWithTags = () => {
    if (voiceBusy) return;
    holdCommentTags(tagsFromIds(mention.mentionIds, liveSource));
    onSubmit();
  };
  const [toolbarHeight, setToolbarHeight] = useState<number | null>(null);
  const enterSavesComment = useConfigValue('enterSavesComment');
  const wrapLines = useConfigValue('diffOverflow') === 'wrap';
  const handleTabIndent = useTabIndent(setSuggestedCode);
  const { dragPosition, dragHandleProps, wasDragged, reset: resetDrag } = useDraggable(toolbarRef);

  // The clamp below needs the real box height, not a guess: a fixed reserve let
  // the expanded suggested-code section push the submit row past the viewport
  // bottom. Measured after every commit because the height changes with the
  // suggested-code toggle, Ask AI history, and a manual textarea resize;
  // setState bails out whenever the measurement is unchanged.
  // scrollHeight is the UNCLAMPED content height, so a maxHeight this effect
  // already applied can never feed back into the next measurement.
  useLayoutEffect(() => {
    const element = toolbarRef.current;
    if (!element) return;
    const measured = Math.max(element.scrollHeight, element.offsetHeight);
    setToolbarHeight((previous) => (previous === measured ? previous : measured));
  });

  // Dragged toolbars keep the user's chosen position (clamped into bounds);
  // anchored ones also flip above the anchor when they would not fit below.
  const placement = computeToolbarVerticalPlacement(
    dragPosition ? dragPosition.top : toolbarState.position.top,
    toolbarHeight,
    visibleBounds,
    { flip: !dragPosition },
  );

  // Reset drag when toolbar reopens for a new selection
  useEffect(() => {
    resetDrag();
  }, [toolbarState.range.start, toolbarState.range.end, toolbarState.range.side, resetDrag]);

  const handleAskAIClick = () => {
    // If user already typed text in the comment box, send it directly as an AI question
    if (commentText.trim()) {
      if (onAskAI) countToolbarAction('ask_ai');
      onAskAI?.(commentText.trim());
      setCommentText('');
      setAskAIMode(true); // Switch to AI mode to show history/preview
    } else {
      setAskAIMode(true);
    }
  };

  const handleAskAISubmit = (question: string) => {
    if (onAskAI) countToolbarAction('ask_ai');
    onAskAI?.(question);
    // An ask-only host answers somewhere else (a page beside): the toolbar is done.
    if (askOnly) onCancel();
    // Otherwise stay in AI mode so the history updates
  };

  const handleAskAIClose = () => {
    setAskAIMode(false);
    onCancel(); // close the whole toolbar
  };

  const content = (
    <div
      ref={toolbarRef}
      // Ctrl+C in its empty fields copies the selected lines (utils/highlightCopy).
      data-highlight-composer=""
      className="review-toolbar"
      style={dragPosition
        ? {
            position: 'fixed',
            top: placement.top,
            left: dragPosition.left,
            width: toolbarWidth,
            boxSizing: 'border-box',
            zIndex: 1000,
            maxHeight: placement.maxHeight,
            overflowY: 'auto',
          }
        : {
            position: 'fixed',
            top: placement.top,
            left: Math.max(
              visibleBounds.left + horizontalInset,
              Math.min(
                toolbarState.position.left,
                visibleBounds.right - horizontalInset,
              ),
            ),
            transform: 'translateX(-50%)',
            width: toolbarWidth,
            boxSizing: 'border-box',
            zIndex: 1000,
            maxHeight: placement.maxHeight,
            overflowY: 'auto',
          }
      }
    >
      {askAIMode || askOnly ? (
        <AskAIInput
          lineStart={toolbarState.range.start}
          lineEnd={toolbarState.range.end}
          onSubmit={handleAskAISubmit}
          onCancel={handleAskAIClose}
          isLoading={isAILoading}
          aiHistory={aiHistoryMessages}
          onViewResponse={onViewAIResponse}
          onSwitchToComment={askOnly ? undefined : () => setAskAIMode(false)}
          dragHandleProps={dragHandleProps}
        />
      ) : (
        <div
          className="w-80 max-w-full flex flex-col"
          style={{ width: Math.min(320, visibleBounds.width) }}
        >
          <div className="flex items-center justify-between mb-2" {...dragHandleProps}>
            <span className="text-xs text-muted-foreground">
              {isEditing
                ? 'Edit annotation'
                : toolbarState.tokenSelection
                  ? formatTokenContext(toolbarState.tokenSelection)
                  : formatLineRange(toolbarState.range.start, toolbarState.range.end)}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setShowCommentModal(true)}
                className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                title="Expand comment"
                aria-label="Expand comment"
              >
                <ExpandIcon />
              </button>
              <button
                onClick={onCancel}
                className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                title="Cancel"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {conventionalCommentsEnabled && (
            <ConventionalLabelPicker
              selected={conventionalLabel}
              decorations={decorations}
              onSelect={onConventionalLabelChange}
              onDecorationsChange={onDecorationsChange}
              enabledLabels={enabledLabels}
            />
          )}

          {/* The host's tools (the Inbox's mic) draw inside this box: over the field's right edge, and below it. */}
          <div className="relative">
          <textarea
            ref={commentRef}
            data-pn-mobile-editable="true"
            value={commentText}
            onChange={(e) => {
              setCommentText(e.target.value);
              mention.onSelect();
            }}
            onSelect={mention.onSelect}
            aria-controls={mention.menu ? mentionListbox : undefined}
            aria-activedescendant={mentionActiveOptionId(mentionListbox, mention.menu)}
            placeholder={liveSource ? 'Leave feedback, or @ an agent to send it now' : 'Leave feedback...'}
            className="w-full min-h-[4.5rem] max-h-[calc(var(--pn-viewport-height,100vh)-16rem)] px-3 py-2 bg-muted rounded-lg text-xs leading-6 resize-y border-0 focus:outline-none focus:ring-1 focus:ring-primary/50 placeholder:text-muted-foreground"
            rows={3}
            autoFocus={!coarsePointer}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && isImeCompositionKey(e)) {
                e.stopPropagation();
                return;
              }
              if (mention.onKeyDown(e)) return;
              if (e.key === 'Escape') {
                e.stopPropagation();
                onDismiss();
              } else if (isCommentSubmitKey(e, enterSavesComment)) {
                // Prevented so a plain Enter (the setting on) adds no newline.
                e.preventDefault();
                submitWithTags();
              }
            }}
          />
          {FeedbackTools && <FeedbackTools key={voiceTarget} textareaRef={commentRef} onBusyChange={setVoiceBusy} />}
          </div>
          <MentionAutocompleteMenu id={mentionListbox} menu={mention.menu} onSelect={mention.select} />

          {/* Optional suggested code section */}
          {showSuggestedCode ? (
            <div className="mt-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs text-muted-foreground">Suggested code</span>
                <button
                  onClick={() => setShowCodeModal(true)}
                  className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                  title="Expand editor"
                >
                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5" />
                  </svg>
                </button>
              </div>
              <textarea
                ref={suggestedCodeRef}
                value={suggestedCode}
                onChange={(e) => setSuggestedCode(e.target.value)}
                placeholder={selectedOriginalCode ? 'Remove these lines' : 'Enter code suggestion...'}
                className="suggested-code-input"
                data-wrap-lines={wrapLines || undefined}
                rows={removingLines ? 1 : 4}
                autoFocus={!coarsePointer}
                spellCheck={false}
                onKeyDown={(e) => {
                  if (e.key === 'Tab') {
                    handleTabIndent(e);
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                    submitWithTags();
                  }
                }}
              />
              {/* An emptied box over selected lines suggests removing them (#4797). */}
              {removingLines && (
                <div className="mt-1.5 suggestion-removal-preview">
                  <SuggestionDiff original={selectedOriginalCode!} suggested="" />
                </div>
              )}
            </div>
          ) : (
            <button
              onClick={() => {
                setShowSuggestedCode(true);

                const prefill = !suggestedCode && selectedOriginalCode;
                if (prefill) {
                  setSuggestedCode(selectedOriginalCode);

                  // Focus at the end of the textarea
                  requestAnimationFrame(() => {
                    const ta = suggestedCodeRef.current;
                    if (ta) {
                      ta.setSelectionRange(ta.value.length, ta.value.length);
                    }
                  });
                }
              }}
              className="mt-2 text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
            >
              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              Add suggested code
            </button>
          )}

          <div className="flex items-center gap-2 mt-3">
            {/* Ask AI button — left side */}
            {onHostAsk ? (
              <button
                type="button"
                onClick={onHostAsk}
                disabled={voiceBusy}
                className="text-xs text-muted-foreground hover:text-primary flex items-center gap-1 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                title="Ask about these lines"
                data-host-ask=""
              >
                <SparklesIcon className="w-3 h-3" />
                Ask
              </button>
            ) : aiAvailable && !isEditing && (
              <button
                onClick={handleAskAIClick}
                className="text-xs text-muted-foreground hover:text-primary flex items-center gap-1 transition-colors"
                title={commentText.trim() ? 'Ask AI this question' : 'Switch to AI mode'}
              >
                <SparklesIcon className="w-3 h-3" />
                Ask AI
                {aiHistoryMessages.length > 0 && (
                  <span className="text-xs font-mono bg-muted px-1 py-0.5 rounded">
                    {aiHistoryMessages.length}
                  </span>
                )}
              </button>
            )}

            {/* Add Comment button — right side */}
            <button
              onClick={submitWithTags}
              disabled={voiceBusy || (!commentText.trim() && !suggestedCode.trim() && !removingLines)}
              className="review-toolbar-btn primary disabled:opacity-50 disabled:cursor-not-allowed ml-auto"
            >
              {isEditing ? 'Update' : 'Add Comment'}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  if (typeof document === 'undefined') {
    return content;
  }

  return createPortal(content, document.body);
};

const ExpandIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5" />
  </svg>
);
