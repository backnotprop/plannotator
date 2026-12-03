// The comment card: one plan annotation, its header, words, pictures and the
// host's slots. Moved out of AnnotationPanel.tsx unchanged so a host can lay
// cards out itself (in a margin beside the text, say); `AnnotationPanel` draws
// every plan-annotation card with this same component.
//
// Host-fed: the annotation, the selected state and every callback come in as
// props. The card fetches nothing, never scrolls, and keeps no module-level
// state; several cards and panels can share a page. Without `onEdit` it reads
// and writes no browser storage. With `onEdit`, opening the edit box reads the
// `enterSavesComment` setting from the shared settings store (configStore),
// which on its first use writes every missing setting, a generated name
// included, to the live storage: cookies on an unconfigured page, the host's
// own backend once `configurePlannotatorUI` installs one. Its look is
// Tailwind classes on its own elements only.
import React, { createContext, forwardRef, memo, useContext, useEffect, useId, useRef, useState } from 'react';
import { AnnotationType, type Annotation } from '../types';
import type { MentionSource } from '../utils/mentions';
import { useMentionAutocomplete } from '../hooks/useMentionAutocomplete';
import { MentionAutocompleteMenu, mentionActiveOptionId } from './MentionAutocomplete';
import { parseSectionRefs } from '../utils/sectionRefs';
import { ImageThumbnail } from './ImageThumbnail';
import { Button } from './ui/button';
import { cn } from '../lib/utils';
import { HostTitle } from './HostTitle';
import { holdsImeEscape, isCommentSubmitKey } from '../utils/commentSubmitKey';
import { hasUnsavedCommentContent } from '../utils/commentContent';
import { useConfigValue } from '../config/useConfig';
import { RegionCardInfo, RegionNumber, regionOf } from './ImageRegions';
import {
  ANNOTATION_QUOTE_CLASS,
  ANNOTATION_TEXT_CLASS,
  ANNOTATION_TYPE_COLOR,
  annotationTypeLabel,
  AnnotationCardByline,
} from './AnnotationCardParts';
import { PencilIcon, TrashCardIcon } from '../icons/AnnotationCardIcons';
import { CHECKBOX_ANNOTATION_PREFIX } from '../utils/annotationOwnsHighlight';
import { PASSAGE_BODY_ATTRIBUTE, passageRanges, selectionWithin, splitByRanges, type PassageMark } from '../utils/passageSelection';

const ReplyCardIcon = () => (
  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3" />
  </svg>
);

/** What a region card (#2100) needs from its panel: each region's number on
 *  its image, and how to load the image for the crop thumbnail.
 *  `AnnotationPanel` provides it; a card outside a panel reads the default
 *  (no number, no crop; the file, size and line still show). */
export const RegionCardContext = createContext<{ numbers: ReadonlyMap<string, number>; thumbSrc?: (src: string) => string | null }>({
  numbers: new Map(),
});

/** Comment text, with each `#Heading text` as a link that scrolls to that heading. */
const AnnotationText: React.FC<{
  text: string;
  className: string;
  sectionRefs?: Map<string, string>;
  onNavigateAnchor?: (hash: string) => void;
  /** The card whose words a passage can be selected in (`onCommentPassage`): marks the element as that card's body. */
  passageBodyOf?: string;
  /** Passages to mark in the words (`cardPassages`). */
  passages?: readonly PassageMark[];
}> = ({ text, className, sectionRefs, onNavigateAnchor, passageBodyOf, passages }) => {
  const parts = React.useMemo(
    () => (sectionRefs && onNavigateAnchor ? parseSectionRefs(text, sectionRefs) : [text]),
    [text, sectionRefs, onNavigateAnchor],
  );
  // The passages' places in the words as drawn (a link draws its label).
  const drawn = React.useMemo(() => parts.map((part) => (typeof part === 'string' ? part : part.label)), [parts]);
  const ranges = React.useMemo(() => (passages && passages.length > 0 ? passageRanges(drawn.join(''), passages) : []), [drawn, passages]);
  let base = 0;

  return (
    <p className={className} {...(passageBodyOf !== undefined ? { [PASSAGE_BODY_ATTRIBUTE]: passageBodyOf } : {})}>
      {parts.map((part, i) => {
        const start = base;
        base += drawn[i]!.length;
        if (typeof part === 'string') {
          if (ranges.length === 0) return part;
          return splitByRanges(part, start, ranges).map((piece, j) =>
            piece.marked ? (
              <mark
                key={`${i}-${j}`}
                data-passage-mark="true"
                data-passage-deletion={piece.deletion ? 'true' : undefined}
                data-passage-good={piece.good ? 'true' : undefined}
                className={piece.deletion ? 'rounded-[2px] bg-destructive/20 text-inherit line-through decoration-destructive' : piece.good ? 'rounded-[2px] text-inherit' : 'rounded-[2px] bg-annotation-comment/20 text-inherit'}
                // A 👍 Looks good's passage in the green the boxes mark it with (inbox.css `[data-passage-good]`).
                style={piece.good ? { background: 'oklch(0.8 0.12 150 / 0.25)' } : undefined}
              >
                {piece.text}
              </mark>
            ) : (
              <React.Fragment key={`${i}-${j}`}>{piece.text}</React.Fragment>
            ),
          );
        }
        return (
          <a
            key={i}
            href={`#${part.anchor}`}
            className="rounded-sm font-medium text-primary underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={(e) => {
              // The host scrolls; the card's own onSelect would scroll to the
              // annotation instead, and the URL hash stays as it was.
              e.preventDefault();
              e.stopPropagation();
              onNavigateAnchor!(`#${part.anchor}`);
            }}
          >
            {part.label}
          </a>
        );
      })}
    </p>
  );
};

/**
 * The plan-annotation card's edit box, and `AnnotationPanel`'s reply box (the
 * same box with its own placeholder, name and button, and the caret at the
 * end of the words).
 *
 * Mounted only while a card is in edit mode, which is also what scopes an
 * `@` pick to ONE edit session: `useMentionAutocomplete`'s tagged-people
 * state lives and dies with this component, so reopening the editor starts
 * with nobody picked and a pick-less save is `{ text }` again.
 *
 * Without a `mentionSource` every mention path here is inert — no listener,
 * no menu state, no picker DOM, and the textarea's attributes are exactly
 * the ones it rendered before the prop existed (all five mention-related
 * ARIA attributes resolve to `undefined`).
 *
 * KNOWN DIFFERENCE from `CommentPopover`: no chip overlay. The token stays
 * plain text here. Chips live in `ComposerTextarea` (mirrored overlay behind
 * a transparent-text textarea) and duplicating that layer is not the way to
 * get them — the follow-up is to make this box use `ComposerTextarea`.
 */
export const AnnotationEditComposer: React.FC<{
  value: string;
  onChange: (text: string) => void;
  /** Save with the mention ids the body still tags (empty without a source). */
  onSave: (mentions: readonly string[]) => void;
  onCancel: () => void;
  mentionSource?: MentionSource;
  /** Words put back (`reopenEdit`): the caret after them instead of selecting them all. */
  caretAtEnd?: boolean;
  /** The comment's pictures: with one, Save takes the comment with no words. */
  images?: Annotation['images'];
  placeholder?: string;
  /** The field's accessible name. */
  label?: string;
  submitLabel?: string;
}> = ({ value, onChange, onSave, onCancel, mentionSource, caretAtEnd = false, images, placeholder = 'Add your comment...', label = 'Annotation comment', submitLabel = 'Save' }) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mention = useMentionAutocomplete({ text: value, setText: onChange, textareaRef, source: mentionSource });
  const listboxId = `annotation-card-mentions-${useId().replace(/:/g, '')}`;
  const menuOpen = mention.menu !== null;
  const enterSavesComment = useConfigValue('enterSavesComment');

  // Focus-on-open: this component mounts exactly when editing (or a reply) starts.
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.focus();
      if (caretAtEnd) textareaRef.current.setSelectionRange(textareaRef.current.value.length, textareaRef.current.value.length);
      else textareaRef.current.select();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // The menu is offered the key FIRST: while it is open Escape closes it
    // (and only a second Escape cancels the edit), and an arrowed-to row
    // takes Enter. Mod+Enter is never consumed by the menu.
    if (holdsImeEscape(e) || mention.onKeyDown(e)) return;
    if (isCommentSubmitKey(e, enterSavesComment)) {
      e.preventDefault();
      onSave(mention.mentionIds);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };

  return (
    <div onClick={(e: React.MouseEvent) => e.stopPropagation()}>
      <textarea
        data-pn-mobile-editable="true"
        ref={textareaRef}
        value={value}
        onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => { onChange(e.target.value); mention.onSelect(); }}
        onSelect={mention.onSelect}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        aria-label={label}
        aria-autocomplete={mentionSource ? 'list' : undefined}
        aria-haspopup={mentionSource ? 'listbox' : undefined}
        aria-controls={menuOpen ? listboxId : undefined}
        aria-owns={menuOpen ? listboxId : undefined}
        aria-activedescendant={mentionActiveOptionId(listboxId, mention.menu)}
        className="w-full resize-none rounded-lg border border-border/50 bg-card px-2.5 py-2 text-base leading-relaxed text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/40 focus:ring-1 focus:ring-primary/20"
        style={{ fieldSizing: 'content', minHeight: 44 } as React.CSSProperties}
      />
      <div className="mt-1.5 flex justify-end gap-1.5">
        <Button variant="ghost" size="xxs" onClick={onCancel}>Cancel</Button>
        <Button size="xxs" disabled={!hasUnsavedCommentContent(value, images)} onClick={() => onSave(mention.mentionIds)}>{submitLabel}</Button>
      </div>
      <MentionAutocompleteMenu id={listboxId} menu={mention.menu} onSelect={mention.select} />
    </div>
  );
};

/** Which built-in parts a card draws (`AnnotationPanel`'s `cardParts`). Each is drawn unless it is `false`. */
export interface AnnotationCardShownParts {
  /** The quoted text, or a region's crop, file, size and line. */
  quote?: boolean;
  /** The row of attached pictures and files under the comment. */
  images?: boolean;
  /** The comment's words. `false`: the stored text is the host's stand-in, not drawn, and the edit box starts empty. */
  text?: boolean;
  /** The edit and delete buttons. `false`: drawn without them, as `readOnly` does (the Inbox's comments already sent); the Reply stays. */
  actions?: boolean;
  /** The Reply button (`onReply`). `false`: none on this card (a draft nobody can answer yet). */
  reply?: boolean;
  /** The offer to comment on a passage of the words (`passageBody`). `false`: none on this card. */
  passage?: boolean;
  /** An agent's message in a comment thread: on the agent's ground (theme.css `--thread-agent`), as ui's `SentThreads` boxes draw it. */
  agent?: boolean;
}

export interface AnnotationCardProps {
  annotation: Annotation;
  /** Drawn as selected (a raised fill and a ring). The host decides; default false. */
  isSelected?: boolean;
  /** Shows " (me)" after the author. The host decides; default false. `AnnotationPanel` passes `isCurrentUser(author)`. */
  isMe?: boolean;
  /** A click on the card, or Enter / Space on it. Absent: a click does nothing. */
  onSelect?: () => void;
  /** Absent: no delete button. */
  onDelete?: () => void;
  /** Absent: no edit pencil and no edit box. */
  onEdit?: (updates: Partial<Annotation>) => void;
  /** Open `AnnotationPanel`'s reply box under this card's thread (its `onReply`). Absent: no Reply button. */
  onReply?: () => void;
  /** Words selected in this card's text offer a comment on that passage (`AnnotationPanel`'s `onCommentPassage`). */
  passageBody?: boolean;
  /** Passages to mark in the card's text (`AnnotationPanel`'s `cardPassages`, a deletion's struck through). */
  passages?: readonly PassageMark[];
  /** No edit pencil and no delete button. The host's header and footer still draw. */
  readOnly?: boolean;
  /** The host's own part of the header row, after "author · time" and before the edit and delete buttons
   *  (`[data-annotation-card-header]`). A click or key inside it does not select the card. */
  header?: React.ReactNode;
  /** A small mark before the author's name in "author · time" (`AnnotationCardByline`'s `lead`): 12 px, hidden from
   *  screen readers. Wins over `configurePlannotatorUI({ commentCard: { bylineMark } })`. Not drawn without an author. */
  bylineLead?: React.ReactNode;
  /** The host's own body, drawn where the comment's words go, inside the card (a click on it selects the card).
   *  Not drawn on a Global comment, whose words are drawn instead, unless `bodyOnGlobal`. */
  body?: React.ReactNode;
  /** On a Global comment (no quoted text), draw `body` in place of the words, and let `parts.text: false` hide
   *  the words. Default false: a Global comment draws its words, never `body`, whatever `parts.text` says
   *  (`AnnotationPanel` does not pass it). The edit box still opens only with `onEdit`, and replaces both. */
  bodyOnGlobal?: boolean;
  /** The host's own foot (`[data-annotation-card-footer]`): replies, Reply, Resolve. A click or key inside it does
   *  not select the card. */
  footer?: React.ReactNode;
  /** Which built-in parts to draw (see `AnnotationCardShownParts`). Absent: all of them. */
  parts?: AnnotationCardShownParts;
  /** An `@` mention source for the edit box (`AnnotationPanel`'s `mentionSource`). */
  mentionSource?: MentionSource;
  /** Shows the "Unanchored" chip: the comment no longer matches a place in the document. */
  unanchored?: boolean;
  /** `#Heading` links in the words: heading text to anchor (`buildSectionRefIndex`). Needs `onNavigateAnchor`. */
  sectionRefs?: Map<string, string>;
  onNavigateAnchor?: (hash: string) => void;
  /** An edit the host kept and puts back: each new object with this card's id opens the edit box once, holding
   *  those words (`AnnotationPanel`'s `reopenEdit`). Needs `onEdit`. */
  reopenEdit?: { id: string; text: string } | null;
  /** The outer element's role. Default "button" (the card selects on click). `null`: no role attribute. */
  role?: React.AriaRole | null;
  /** The outer element's tabIndex. Default 0. `null`: no tabindex attribute. */
  tabIndex?: number | null;
  /** More aria attributes for the outer element (`aria-label`, `aria-current`, …). */
  rootAria?: React.AriaAttributes;
}

const AnnotationCardView = forwardRef<HTMLDivElement, AnnotationCardProps>(function AnnotationCard(
  {
    annotation,
    isSelected = false,
    isMe = false,
    onSelect,
    onDelete,
    onEdit,
    onReply,
    passageBody = false,
    passages,
    readOnly = false,
    footer,
    header,
    bylineLead,
    mentionSource,
    unanchored = false,
    parts,
    body,
    bodyOnGlobal = false,
    sectionRefs,
    onNavigateAnchor,
    reopenEdit,
    role = 'button',
    tabIndex = 0,
    rootAria,
  },
  ref,
) {
  // `text: false`: the stored text is the host's stand-in, never the person's words; the edit box starts empty.
  const shownText = parts?.text === false ? '' : annotation.text || '';
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState(shownText);
  // A comment on part of an image (#2100): numbered like its box, with the
  // crop, file, size and line in place of the quote.
  const regionCards = useContext(RegionCardContext);
  const region = regionOf(annotation);
  const regionNumber = region ? regionCards.numbers.get(annotation.id) : undefined;
  // A card whose place is not a text highlight (a region of an image, a
  // checkbox toggle, a question's answer) takes no reply: the reply would
  // carry a text anchor its parent does not have. `reply: false` (cardParts)
  // turns it off; `actions: false` does not, so a card can take replies
  // without edit or delete (the Inbox's comments already sent).
  // Its words take a comment on a passage of them (`onCommentPassage`), unless the host turned that off.
  const passageOf = passageBody && parts?.passage !== false && !isEditing ? annotation.id : undefined;
  const replies = !!onReply && parts?.reply !== false && !region && !annotation.id.startsWith(CHECKBOX_ANNOTATION_PREFIX) && annotation.questionAnswer == null;

  // Update editText when annotation.text changes
  useEffect(() => {
    if (!isEditing) {
      setEditText(shownText);
    }
  }, [shownText, isEditing]);

  // An edit the host put back opens once, holding its words.
  const reopenedRef = useRef<{ id: string; text: string } | null>(null);
  const [caretAtEnd, setCaretAtEnd] = useState(false);
  useEffect(() => {
    if (!reopenEdit || readOnly || !onEdit || reopenEdit.id !== annotation.id || reopenedRef.current === reopenEdit) return;
    reopenedRef.current = reopenEdit;
    setCaretAtEnd(true);
    setEditText(reopenEdit.text);
    setIsEditing(true);
  }, [annotation.id, onEdit, readOnly, reopenEdit]);

  const handleStartEdit = (e: React.MouseEvent) => {
    e.stopPropagation();
    setCaretAtEnd(false);
    setEditText(shownText);
    setIsEditing(true);
  };

  const handleSaveEdit = (mentions: readonly string[]) => {
    if (onEdit) {
      // The presence rule, same as the creation composers': the key exists
      // only when a source was supplied AND at least one id survived to save,
      // so an untouched or pick-less edit can never wipe tags the annotation
      // already carries.
      if (mentionSource && mentions.length > 0) onEdit({ text: editText, mentions });
      else onEdit({ text: editText });
    }
    setIsEditing(false);
  };

  const handleCancelEdit = () => {
    setEditText(shownText);
    setIsEditing(false);
  };

  const typeColor = ANNOTATION_TYPE_COLOR[annotation.type] ?? 'text-muted-foreground';
  const typeLabel = annotationTypeLabel(annotation.type) ?? 'Note';
  const isGlobal = annotation.type === AnnotationType.GLOBAL_COMMENT;

  // The edit box, mounted only while editing (see AnnotationEditComposer).
  const editComposer = (
    <AnnotationEditComposer
      value={editText}
      onChange={setEditText}
      onSave={handleSaveEdit}
      onCancel={handleCancelEdit}
      mentionSource={mentionSource}
      caretAtEnd={caretAtEnd}
      images={annotation.images}
    />
  );

  return (
    <div
      {...rootAria}
      ref={ref}
      data-annotation-id={annotation.id}
      role={role ?? undefined}
      tabIndex={tabIndex ?? undefined}
      // A press that ends a selection of the card's words is no click: it offers a comment on them instead.
      onClick={passageOf !== undefined ? (e: React.MouseEvent<HTMLDivElement>) => { if (!selectionWithin(e.currentTarget)) onSelect?.(); } : onSelect}
      onKeyDown={(e: React.KeyboardEvent<HTMLDivElement>) => {
        if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
          e.preventDefault();
          onSelect?.();
        }
      }}
      className={cn(
        'group w-full cursor-pointer rounded-lg px-3 py-2.5 text-left transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        isSelected ? 'bg-surface-1 ring-1 ring-border/50' : 'hover:bg-surface-1/50',
        !isSelected && parts?.agent && 'bg-thread-agent',
      )}
    >
      {/* Header: type word + author · time + actions */}
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className={cn('text-[11px] font-medium', typeColor)}>{typeLabel}</span>
        {region && regionNumber !== undefined && <RegionNumber n={regionNumber} selected={isSelected} />}
        {region && (
          <span data-annotation-region="true" className="text-[9px] px-1.5 py-0.5 rounded font-medium bg-muted text-muted-foreground">
            Region
          </span>
        )}
        {annotation.diffContext && (
          <span className="text-[9px] px-1.5 py-0.5 rounded font-medium bg-muted text-muted-foreground">
            diff
          </span>
        )}
        {annotation.pageUrl && (
          <HostTitle title={annotation.pageUrl}>
            <span className="text-[9px] px-1.5 py-0.5 rounded font-medium bg-muted text-muted-foreground truncate max-w-[10rem]">
              {annotation.pageUrl}
            </span>
          </HostTitle>
        )}
        {unanchored && (
          <HostTitle title="This comment no longer matches a location in the document">
            <span data-annotation-unanchored="true" className="text-[9px] px-1.5 py-0.5 rounded font-medium bg-muted text-muted-foreground">
              Unanchored
            </span>
          </HostTitle>
        )}
        <AnnotationCardByline author={annotation.author} isMe={isMe} timestamp={annotation.createdA} annotation={annotation} lead={bylineLead} />
        {/* Host header slot (a status stamp etc.) — interactions inside it
            must not toggle card selection, exactly like the footer slot.
            Rendered under readOnly too: its contents are host-owned. It takes
            the row's free space, so what the host pushes right (`ml-auto`)
            sits at the top right, just before the actions; a press on that
            free space, not on the host's content, still selects the card. */}
        {header != null && header !== false && (
          <div
            data-annotation-card-header="true"
            className="flex min-w-0 grow items-center"
            onClick={(e: React.MouseEvent) => { if (e.target !== e.currentTarget) e.stopPropagation(); }}
            onKeyDown={(e: React.KeyboardEvent) => e.stopPropagation()}
          >
            {header}
          </div>
        )}
        {!readOnly && ((parts?.actions !== false && (onEdit || onDelete)) || replies) && (
          <div className="ml-auto flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
            {replies && !isEditing && (
              <HostTitle title="Reply" name>
                <button
                  type="button"
                  onClick={(e: React.MouseEvent<HTMLButtonElement>) => { e.stopPropagation(); onReply(); }}
                  className="relative rounded-md p-1.5 text-muted-foreground transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:text-foreground"
                >
                  <ReplyCardIcon />
                </button>
              </HostTitle>
            )}
            {parts?.actions !== false && onEdit && annotation.type !== AnnotationType.DELETION && !isEditing && (
              <HostTitle title="Edit annotation" name>
                <button
                  type="button"
                  onClick={handleStartEdit}
                  className="relative rounded-md p-1.5 text-muted-foreground transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:text-foreground"
                >
                  <PencilIcon className="w-3 h-3" />
                </button>
              </HostTitle>
            )}
            {parts?.actions !== false && onDelete && (
              <HostTitle title="Delete annotation" name>
                <button
                  type="button"
                  onClick={(e: React.MouseEvent<HTMLButtonElement>) => { e.stopPropagation(); onDelete(); }}
                  className="relative rounded-md p-1.5 text-muted-foreground transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:text-destructive"
                >
                  <TrashCardIcon className="w-3 h-3" />
                </button>
              </HostTitle>
            )}
          </div>
        )}
      </div>

      {/* Global Comment - show text directly */}
      {isGlobal ? (
        isEditing ? (
          editComposer
        ) : bodyOnGlobal ? (
          // The host's opt-in: its body in place of the words; `parts.text: false` hides the words.
          body != null && body !== false ? (
            body
          ) : (
            shownText && (
              <AnnotationText
                text={shownText}
                className={ANNOTATION_TEXT_CLASS}
                sectionRefs={sectionRefs}
                onNavigateAnchor={onNavigateAnchor}
              />
            )
          )
        ) : (
          <AnnotationText
            text={annotation.text || ''}
            className={ANNOTATION_TEXT_CLASS}
            sectionRefs={sectionRefs}
            onNavigateAnchor={onNavigateAnchor}
            passageBodyOf={passageOf}
            passages={passages}
          />
        )
      ) : (
        <>
          {/* A region shows its crop, file, size and line instead of a quote. */}
          {region && parts?.quote !== false && (
            <RegionCardInfo region={region} thumbSrc={regionCards.thumbSrc?.(region.src) ?? null} />
          )}
          {/* Quote — the annotated text */}
          {!region && parts?.quote !== false && (
            <p data-annotation-quote="true" className={ANNOTATION_QUOTE_CLASS}>
              "{annotation.originalText}"
            </p>
          )}

          {/* Comment/Replacement Text */}
          {annotation.type !== AnnotationType.DELETION && (
            isEditing ? (
              editComposer
            ) : (
              shownText && (
                <AnnotationText
                  text={shownText}
                  className={ANNOTATION_TEXT_CLASS}
                  sectionRefs={sectionRefs}
                  onNavigateAnchor={onNavigateAnchor}
                  passageBodyOf={passageOf}
                  passages={passages}
                />
              )
            )
          )}
          {body != null && body !== false && body}
        </>
      )}

      {/* Attached Images */}
      {parts?.images !== false && annotation.images && annotation.images.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {annotation.images.map((img, idx) => (
            <div key={idx} className="text-center">
              <ImageThumbnail
                path={img.path}
                size="sm"
                showRemove={false}
                file={img.kind === 'file'}
              />
              <HostTitle title={img.name} cut>
                <div className="text-[9px] text-muted-foreground truncate max-w-[3rem]">{img.name}</div>
              </HostTitle>
            </div>
          ))}
        </div>
      )}

      {/* Host footer slot (reply/resolve UI etc.) — interactions inside it
          must not toggle card selection. */}
      {footer != null && footer !== false && (
        <div
          data-annotation-card-footer="true"
          className="mt-2"
          onClick={(e: React.MouseEvent) => e.stopPropagation()}
          onKeyDown={(e: React.KeyboardEvent) => e.stopPropagation()}
        >
          {footer}
        </div>
      )}
    </div>
  );
});

/**
 * One comment card, the one `AnnotationPanel` draws for each plan annotation.
 * Memoised: with the same props it does not redraw, so a host that keeps each
 * card's props stable redraws only the card whose props changed.
 */
export const AnnotationCard = memo(AnnotationCardView);
