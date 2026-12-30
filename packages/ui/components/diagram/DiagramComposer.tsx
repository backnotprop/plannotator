import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { diagramTargetName, diagramTargetText } from '@plannotator/core/diagram-anchor';
import { cn } from '../../lib/utils';
import type { ScreenRect } from '../../utils/diagram-projection';
import { SparklesIcon } from '../SparklesIcon';
import { Button } from '../ui/button';
import { holdsImeEscape, isCommentSubmitKey } from '../../utils/commentSubmitKey';
import type { DiagramComposerDraft } from './useDiagramComments';
import { getCommentCardEnabled } from '../../utils/commentCardPolicy';
import { PlanIcon } from '../inbox-thread/planIcons';
import { CommentDraftScopeContext } from '../../utils/commentDraftScope';
import { commentDraftEpoch, diagramCardDrafts, onCommentDraftsReset } from '../../utils/commentDraftStore';

// The comment card (opt-in): the words typed on a part outlive a close, one draft per part of one document (the
// Viewer's draft scope, the part's id and ends, and the diagram's line), as the text box's draft store keeps them.
// The bin, a Comment that went, and a question Ask AI took drop them. (`utils/commentDraftStore`: this window's
// memory, or the host's `commentDraftStore`; cleared by `resetCommentDrafts()`.)
const cardDrafts = diagramCardDrafts;

/**
 * The inline composer beside the ring: the part's label as the context
 * line, a textarea, Cancel and Comment. Enter saves, Shift+Enter breaks a
 * line and Esc discards, and none of the three is spelled on screen (owner
 * ruling; the markdown composer shows no hint either). It lives here
 * because the markdown composer is bound to web-highlighter's selection and
 * the html composer to the sandbox bridge; neither reaches an app-owned svg.
 *
 * With `onAskAI` it also offers the markdown composer's "Ask AI": the typed
 * text is asked as a question about the part instead of saved as a comment.
 * Disabled until there is text, never bound to a key (Enter stays Comment,
 * as Mod+Enter stays Save in the markdown composer), and the composer closes
 * once the host accepts the question.
 */

/** The composer's width; it sits to the right of the ring and flips left
 * when the host is too narrow there. */
const COMPOSER_WIDTH_PX = 288;

export function DiagramComposer({
  draft,
  anchorRect,
  hostWidth,
  hostHeight = 0,
  sourceDirty,
  submitting,
  error,
  disabledReason,
  onSubmit,
  onCancel,
  onAskAI,
  initialText,
  autoFocus = true,
}: {
  draft: DiagramComposerDraft;
  anchorRect: ScreenRect;
  hostWidth: number;
  /** The canvas's height, to keep the composer inside it. */
  hostHeight?: number;
  sourceDirty: boolean;
  submitting: boolean;
  /** The last submit's failure, shown under the textarea. */
  error: string | null;
  /** When set, commenting is off for this viewer and the composer says
   * why instead of offering a textarea. */
  disabledReason?: string;
  onSubmit: (body: string) => void;
  onCancel: () => void;
  /** Ask the typed text as a question about this part. Resolves true when
   * the host took it (the composer then closes), false to keep the draft.
   * Absent: no Ask AI button. */
  onAskAI?: (question: string) => Promise<boolean>;
  /** Opt-in: the words it opens with (a comment the host kept and put back). Absent: empty, as always. */
  initialText?: string;
  /** Opt-out: it opens without taking the focus. */
  autoFocus?: boolean;
}) {
  // The comment card (opt-in, `configurePlannotatorUI({ commentCard })`): read once, so a box never changes look open.
  const [card] = useState(getCommentCardEnabled);
  const scope = useContext(CommentDraftScopeContext);
  const part = draft.primary.target;
  const cardKey = [scope, draft.sourceLine?.[0] ?? '', part.id ?? '', part.from ?? '', part.to ?? '', part.kind ?? '', diagramTargetText(part)].join('\u0000');
  // Words the host put back (a comment kept as the file's draft) win over the card's own draft, and become it: the
  // card then has one store, so a chevron after a reopen keeps them as any other draft.
  const [openedAt, setOpenedAt] = useState(commentDraftEpoch);
  // `resetCommentDrafts()` (a host's change of person) while the card is open: the last person's words go from the
  // screen, and what is typed next is kept as the new session's.
  useEffect(() => onCommentDraftsReset(() => {
    setTextState('');
    setOpenedAt(commentDraftEpoch());
  }), []);
  const [text, setTextState] = useState(() => initialText ?? (card ? cardDrafts.get(cardKey) ?? '' : ''));
  useEffect(() => {
    if (card && initialText !== undefined && initialText.trim() !== '') cardDrafts.set(cardKey, initialText, openedAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setText = (value: string) => {
    setTextState(value);
    if (!card) return;
    if (value.trim() !== '') cardDrafts.set(cardKey, value, openedAt);
    else cardDrafts.delete(cardKey);
  };
  const [asking, setAsking] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (autoFocus) textareaRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A refused question hands the keyboard back to the textarea, once it is
  // enabled again (it is disabled while the question is pending).
  const [refocus, setRefocus] = useState(0);
  useEffect(() => {
    if (refocus > 0) textareaRef.current?.focus();
  }, [refocus]);

  const target = draft.primary.target;
  const unsavedPart = draft.sourceLine === null && sourceDirty;
  const canWrite = disabledReason === undefined && !unsavedPart;
  const rightFits = anchorRect.left + anchorRect.width + 12 + COMPOSER_WIDTH_PX <= hostWidth;
  const left = rightFits ? anchorRect.left + anchorRect.width + 12 : Math.max(0, anchorRect.left - COMPOSER_WIDTH_PX - 12);
  // The canvas clips what overflows it: a part near the bottom of a short
  // canvas (an inline diagram on a phone) lifts the composer until it all shows.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    setHeight(rootRef.current?.offsetHeight ?? 0);
  });
  const top = Math.max(0, hostHeight > 0 && height > 0 ? Math.min(anchorRect.top, hostHeight - height) : anchorRect.top);
  // Lifted to the canvas's bottom edge, the card comes in from above: its usual entry rises 4 px from below, which would
  // start it under that edge, cut off. (The in-canvas card is at most the canvas less 16 px, so from above stays inside.)
  const lifted = top < anchorRect.top;

  const canAskAI = onAskAI !== undefined && !asking && !submitting && text.trim() !== '';
  const askAI = async () => {
    const question = text.trim();
    if (onAskAI === undefined || question === '' || asking) {
      textareaRef.current?.focus();
      return;
    }
    setAsking(true);
    let accepted = false;
    try {
      accepted = await onAskAI(question);
    } catch (error) {
      console.error('Ask AI action failed:', error);
    } finally {
      setAsking(false);
    }
    if (!accepted) setRefocus((n) => n + 1);
    else if (card) cardDrafts.delete(cardKey);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (holdsImeEscape(event)) return;
    if (event.key === 'Escape') {
      // Ours: the canvas and whatever holds it (a popout) must not also
      // act on this Escape.
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    // Enter saves here whatever the "Enter saves a comment" setting says (it
    // always has: a diagram comment is one short line); the shared check adds
    // the IME guard Safari needs (keyCode 229) and keeps Shift+Enter a newline.
    if (isCommentSubmitKey(event, true)) {
      event.preventDefault();
      if (canWrite && !asking && text.trim() !== '') submit();
    }
  };
  // A Comment drops the draft only once it went (the host unmounts the box with no error); a refused save keeps the
  // words, so the chevron still keeps them.
  const sent = useRef(false);
  const submit = () => {
    if (card) sent.current = true;
    onSubmit(text);
  };
  useEffect(() => {
    if (error !== null) sent.current = false;
  }, [error]);
  const keyRef = useRef(cardKey);
  keyRef.current = cardKey;
  useEffect(() => () => {
    if (sent.current) cardDrafts.delete(keyRef.current);
  }, []);

  if (card && disabledReason === undefined) {
    // The comment card by the ring: the part it is on, the words, then the row (Ask AI at the left, the bin, and a
    // solid "Comment" at the right end). The chevron closes it and keeps the words (comment-card.css).
    const on = diagramTargetText(target);
    return (
      <div
        ref={rootRef}
        data-diagram-composer=""
        data-comment-card=""
        data-in-canvas=""
        data-above={lifted ? '' : undefined}
        role="dialog"
        aria-label={`Comment on ${on}`}
        className="pn-cbox"
        style={{ left, top, width: COMPOSER_WIDTH_PX }}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <button type="button" className="pn-cbox-close" onClick={onCancel} aria-label="Close (your words are kept)" title="Close (your words are kept)" data-comment-card-close="">
          <PlanIcon name="chevD" size={16} />
        </button>
        <div className="pn-cbox-quote">
          On {on} ({diagramTargetName(target)}){draft.sourceLine !== null && ` · line ${draft.sourceLine[0]}`}{draft.additional.length > 0 && ` · +${draft.additional.length} more`}
        </div>
        {unsavedPart && <p className="pn-cbox-note">This part is only in your unsaved draft. Save the diagram to comment on it.</p>}
        <div className="pn-cbox-field">
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Comment…"
            rows={1}
            disabled={submitting || asking}
            className="pn-cbox-ta pn-cbox-plain"
          />
        </div>
        {error !== null && <p role="alert" className="pn-cbox-note pn-cbox-err">{error}</p>}
        <div className="pn-cbox-row">
          {onAskAI !== undefined && (
            <button type="button" data-diagram-ask-ai="" className="pn-cbox-tool pn-cbox-word" onClick={() => void askAI()} disabled={!canAskAI} title={canAskAI ? 'Ask AI this question' : 'Type a question to ask AI'}>
              <SparklesIcon className="h-3.5 w-3.5" />
              Ask AI
            </button>
          )}
          <span className="pn-cbox-mid" />
          {text !== '' && (
            <button
              type="button"
              className="pn-cbox-tool pn-cbox-bin"
              onClick={() => { cardDrafts.delete(cardKey); setTextState(''); onCancel(); }}
              aria-label="Discard this comment"
              title="Discard this comment"
              data-comment-card-discard=""
            >
              <PlanIcon name="trash" size={15} />
            </button>
          )}
          <button type="button" className="pn-cbox-save" disabled={!canWrite || submitting || asking || text.trim() === ''} onClick={submit} data-comment-card-submit="">
            Comment
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      data-diagram-composer=""
      role="dialog"
      aria-label={`Comment on ${diagramTargetText(target)}`}
      className="pointer-events-auto absolute z-10 flex w-72 max-w-full flex-col gap-1.5 rounded-md border border-border bg-card p-2 shadow-lg"
      style={{ left, top }}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        // Keys inside the composer never reach the canvas's zoom keys.
        event.stopPropagation();
      }}
    >
      <div className="text-[10px] text-muted-foreground">
        On <span className="font-medium text-foreground">{diagramTargetText(target)}</span> ({diagramTargetName(target)})
        {draft.sourceLine !== null && ` · line ${draft.sourceLine[0]}`}
        {draft.additional.length > 0 && ` · +${draft.additional.length} more`}
      </div>
      {disabledReason === undefined ? (
        <>
          {unsavedPart && (
            <p className="text-[10px] text-warning">This part is only in your unsaved draft. Save the diagram to comment on it.</p>
          )}
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Add a comment..."
            rows={3}
            disabled={submitting || asking}
            className={cn(
              'w-full resize-none rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground placeholder:text-muted-foreground',
              'outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
            )}
          />
          {error !== null && (
            <p role="alert" className="text-[10px] text-destructive">
              {error}
            </p>
          )}
          <div className="flex items-center justify-end gap-1">
            {onAskAI !== undefined && (
              <button
                type="button"
                data-diagram-ask-ai=""
                onClick={() => void askAI()}
                disabled={!canAskAI}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
                title={canAskAI ? 'Ask AI this question' : 'Type a question to ask AI'}
              >
                <SparklesIcon className="h-3 w-3" />
                Ask AI
              </button>
            )}
            <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="button" size="xs" disabled={!canWrite || submitting || asking || text.trim() === ''} onClick={submit}>
              Comment
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">{disabledReason}</p>
          <div className="flex justify-end">
            <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
              Close
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
