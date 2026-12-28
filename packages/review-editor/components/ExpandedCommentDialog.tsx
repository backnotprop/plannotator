import { LineFeedbackToolsContext } from './LineFeedbackTools';
import React, { useContext, useRef, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { SparklesIcon } from '@plannotator/ui/components/SparklesIcon';
import { useReviewAnnotationToolbarShortcuts } from '@plannotator/ui/shortcuts';
import { useConfigValue } from '@plannotator/ui/config';
import { isCommentSubmitKey } from '@plannotator/ui/utils/commentSubmitKey';

interface ExpandedCommentDialogProps {
  voiceTarget?: string;
  title: string;
  commentText: string;
  setCommentText: (text: string) => void;
  isEditing: boolean;
  canSubmit: boolean;
  aiAvailable?: boolean;
  onAskAI?: (question: string) => void;
  onHostAsk?: () => void;
  onSubmit: () => void;
  onCollapse: () => void;
  onCancel: () => void;
  autoFocus?: boolean;
  collapsible?: boolean;
  onEditSuggestion?: () => void;
  hasSuggestedCode?: boolean;
}

export const ExpandedCommentDialog: React.FC<ExpandedCommentDialogProps> = ({
  title,
  voiceTarget,
  commentText,
  setCommentText,
  isEditing,
  canSubmit: hasContent,
  aiAvailable = false,
  onAskAI,
  onHostAsk,
  onSubmit,
  onCollapse,
  onCancel,
  autoFocus = true,
  collapsible = true,
  onEditSuggestion,
  hasSuggestedCode = false,
}) => {
  const FeedbackTools = useContext(LineFeedbackToolsContext);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const canSubmit = hasContent && !voiceBusy;
  const dialogRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const askAIEnabled = aiAvailable && !!onAskAI && commentText.trim().length > 0;
  const submitLabel = isEditing ? 'Update' : 'Add Comment';
  const enterSavesComment = useConfigValue('enterSavesComment');

  useReviewAnnotationToolbarShortcuts({
    target: 'document',
    handlers: {
      submitComment: {
        when: (event) => canSubmit && !event.isComposing && event.target instanceof Node && !!dialogRef.current?.contains(event.target),
        handle: (event) => {
          event.preventDefault();
          event.stopPropagation();
          onSubmit();
        },
      },
      cancel: {
        when: (event) => event.target instanceof Node && !!dialogRef.current?.contains(event.target),
        handle: (event) => {
          event.preventDefault();
          event.stopPropagation();
          onCollapse();
        },
      },
    },
  });

  const handleAskAI = () => {
    if (!askAIEnabled) return;
    onAskAI?.(commentText.trim());
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onCollapse();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-[1999] bg-background/80 backdrop-blur-sm" />
        <div className="pn-visible-viewport-overlay z-[2000] pointer-events-none flex items-center justify-center">
          <Dialog.Popup
            ref={dialogRef}
            data-highlight-composer=""
            aria-modal="true"
            initialFocus={autoFocus
              ? () => {
                  const textarea = textareaRef.current;
                  if (textarea) {
                    textarea.selectionStart = textarea.selectionEnd = textarea.value.length;
                  }
                  return textarea;
                }
              : false
            }
            finalFocus={false}
            className="pn-responsive-composer-dialog pn-review-composer-dialog relative pointer-events-auto overflow-hidden bg-popover border border-border rounded-xl shadow-2xl flex flex-col"
          >
          <div className="shrink-0 flex items-center justify-between px-4 py-3 border-b border-border/50">
            <Dialog.Title className="text-xs font-normal text-muted-foreground truncate">{title}</Dialog.Title>
            <div className="flex items-center gap-1">
              {collapsible && (
                <button
                  type="button"
                  onClick={onCollapse}
                  className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                  title="Collapse"
                  aria-label="Collapse expanded comment"
                >
                  <CollapseIcon />
                </button>
              )}
              <button
                type="button"
                onClick={onCancel}
                className="p-1 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                title="Close"
                aria-label="Close expanded comment"
              >
                <CloseIcon />
              </button>
            </div>
          </div>

          <div className="px-4 py-3 min-h-0 flex-1 flex">
            {/* The host's tools (the Inbox's mic) draw inside this box: over the field's right edge, and below it. */}
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <textarea
              data-pn-mobile-editable="true"
              ref={textareaRef}
              value={commentText}
              onChange={(event) => setCommentText(event.target.value)}
              onKeyDown={(event) => {
                // Mod+Enter is the shortcut scope's (above). A plain Enter saves
                // only with "Enter saves a comment" on; Shift+Enter stays a newline.
                if (event.metaKey || event.ctrlKey) return;
                if (!isCommentSubmitKey(event, enterSavesComment)) return;
                event.preventDefault();
                if (canSubmit) onSubmit();
              }}
              placeholder="Leave feedback..."
              className="w-full h-full min-h-0 max-h-full bg-muted text-sm leading-relaxed placeholder:text-muted-foreground resize-y focus:outline-none rounded-lg border-0 px-3 py-2"
            />
            {FeedbackTools && <FeedbackTools key={voiceTarget} textareaRef={textareaRef} onBusyChange={setVoiceBusy} />}
            </div>
          </div>

          <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-border/50">
            <div className="flex flex-wrap items-center gap-3">
              {onHostAsk ? (
                <button
                  type="button"
                  onClick={onHostAsk}
                  disabled={voiceBusy}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  title="Ask about these lines"
                  data-host-ask=""
                >
                  <SparklesIcon className="w-3 h-3" />
                  Ask
                </button>
              ) : aiAvailable && (
                <button
                  type="button"
                  onClick={handleAskAI}
                  disabled={!askAIEnabled}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  title={askAIEnabled ? 'Ask AI this question' : 'Type a question to ask AI'}
                >
                  <SparklesIcon className="w-3 h-3" />
                  Ask AI
                </button>
              )}
              {onEditSuggestion && (
                <button
                  type="button"
                  onClick={onEditSuggestion}
                  className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                >
                  {hasSuggestedCode ? 'Edit suggestion' : 'Suggest code'}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              {collapsible && (
                <button
                  type="button"
                  onClick={onCollapse}
                  className="review-toolbar-btn"
                >
                  Collapse
                </button>
              )}
              <button
                type="button"
                onClick={onSubmit}
                disabled={!canSubmit}
                className="review-toolbar-btn primary disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {submitLabel}
              </button>
            </div>
          </div>
          </Dialog.Popup>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

const CollapseIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25" />
  </svg>
);

const CloseIcon = () => (
  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
  </svg>
);
