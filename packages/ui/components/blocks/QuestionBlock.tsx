import { FoldChev } from '../inbox-thread/FoldChev';
import { QuestionOtherToolsContext } from '../QuestionOtherTools';
import { QuestionFootContext } from '../QuestionFoot';
import React, { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { QuestionFilesContext, type QuestionFilesTake } from './questionAnswerFiles';
import {
  canonicalQuestionAnswer,
  contextTheCardDraws,
  emptyQuestionAnswer,
  isQuestionAnswerEmpty,
  pressedAnswer,
  settleUnread,
  isRecommendedQuestionAnswer,
  questionStatus,
  recommendedQuestionAnswer,
  type IndexedQuestion,
  type ParsedQuestion,
  type QuestionAnswer,
  type QuestionAnswerFile,
  type QuestionStatus,
} from '@plannotator/core/question-block';
import { InlineMarkdown } from '../InlineMarkdown';
import { QuestionContext } from './QuestionContext';
import { QuestionScenarios } from './QuestionScenarios';
import { QuestionAssumptions } from './QuestionGoal';
import { lookIsPicture, QuestionLooks } from './QuestionLooks';
import { QuestionSeen, questionSeen, seenContext } from './QuestionSeen';
import { PlanIcon } from '../inbox-thread/planIcons';
import { QuestionBasedOn, QuestionDetailsFold, QuestionGroupCaption, QuestionRidesOn, QuestionWhyLine, questionRidesOn } from './QuestionGroups';
import { questionPictureSteps, type QuestionPictureSet, QuestionChangeGroups, QuestionChoiceChange, QuestionWhere, questionChoiceHasChange, type QuestionChangeHost } from './QuestionChange';
import { HostTitle } from '../HostTitle';
import { StepIcon } from '../space/icons';
import { UNAVAILABLE_IMAGE_CLASS, useImageResolver } from '../ImageResolverContext';
import { getImageSrc } from '../ImageThumbnail';
import type { Block } from '../../types';
import { sourceLineAttrs } from '../../utils/sourceLineAttrs';
import {
  questionChoiceWords,
  questionPictureShape,
  questionPicturesShape,
  readQuestionPictureSize,
  type QuestionPictureShape,
  type QuestionPictureSize,
} from './questionPictureLayout';

/**
 * A `:::question` block rendered as an answer card (the approved "Card"
 * variant): an eyebrow with "Question N of M" and a status tag, the prompt,
 * its context, then the choices (native radios / checkboxes plus an always
 * present "Other…"), or a text box for a free-text question, and a footer
 * with Add note · Skip · Accept recommended.
 *
 * The prompt, context and choice text stay ordinary document prose, so a
 * reviewer can select and annotate any of it; only the chrome (eyebrow, tags,
 * footer) is `annotation-exclude`. A click on a choice row picks it only when
 * the pointer barely moved and no text is selected, so a drag across option
 * text makes an annotation, never a pick.
 *
 * State is derived: `answer` comes from the host (Plannotator: the document's
 * annotation carrying `questionAnswer` for this key). Two ways to write:
 * - live (`onAnswer`): every change calls it with the next answer, or null
 *   when it became empty; the host upserts or removes the annotation.
 * - explicit save (`onSaveAnswer`): changes stay a local draft; the footer
 *   shows Save answer and Cancel (and no Skip), Save calls `onSaveAnswer`
 *   once, Cancel returns to the host's answer.
 * With neither the block is read-only.
 *
 * A host can add its own actions at the right of the footer
 * (`renderFooter`), and a question carrying `Decision: when answered` or a
 * `Decision: [statement](url)` link shows that beside the prompt. A host can
 * also let the reviewer switch a question's decision recording off and on
 * (`decisionRecording` + `onToggleDecisionRecording`; with
 * `decisionScope: 'any'`, any question without a recorded decision once the
 * host supplies a state), open its own decision
 * card from the tag's words (`onOpenDecision`), and hide the card's own
 * status tag to draw its own (`statusTag: 'none'`).
 *
 * The optional contract lines (approval "inbox-decision-mode"): `Stakes:` is
 * a short emphasised line under the prompt, `Shows:` a chip that opens the
 * picture (through `onImageClick`) or the file (an ordinary link), `Why:` a
 * line under the choices ("Why <recommended>: …"), and `Reversible: no` a
 * "Can't be undone" tag in the eyebrow. The card adds no confirm step.
 *
 * Picture choices (`choice.image`) draw as a grid of tiles: the picture and
 * the label pick (a real radio or checkbox in each tile), a separate zoom
 * button opens the picture (`onImageClick`), the label and description sit
 * under it. When no picture can be shown (the host's image resolver says
 * `unavailable`, every picture failed to load, or `pictureChoices={false}`)
 * the choices are the ordinary text rows. The recommended answer that is
 * none of the choices, and Other, stay text rows.
 */

/** Pointer travel (px) above which a press on a choice row is a drag. */
const DRAG_THRESHOLD_MOUSE = 4;
const DRAG_THRESHOLD_TOUCH = 10;
/** A second click on the same choice within this window is a double-click:
 *  it selects a word, so the pick its first click made is taken back. */
const DOUBLE_CLICK_REVERT_MS = 800;
/**
 * The choice row the last click on any card landed on. The browser counts a
 * click as the second of a double-click by time and place alone, and a touch
 * tap counts within about 100px: on a phone, a quick tap on the next card's
 * answer arrives with `detail` 2. Only a second click on this same row is a
 * double-click.
 */
let lastRowClick: EventTarget | null = null;

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** The double-click guard's name for the recommended row (never a label: it
 *  holds a character no choice label can). */
const SUGGESTION_ROW = '\u0000suggestion';

const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

/** The box every pill in the eyebrow shares (the status tags, the decision
 *  tags, the toggle and the split tag): one height, one line-height, and a
 *  1px border on all of them (transparent unless the tone draws it), so the
 *  dashed "Open" tag is no taller than the rest. The pill group itself is a
 *  flex row centred on its axis, so no pill rides its own baseline (the split
 *  tag's baseline came from its icon-only switch, which lifted it).
 *  `align-[1px]` does nothing inside that flex row; it stays because it is
 *  the only use of the class, and dropping it would change the stylesheet
 *  the guides.show viewer pins (a deploy for no visible change). */
const PILL = 'annotation-exclude select-none inline-flex h-[18px] items-center gap-1 whitespace-nowrap rounded border px-1.5 align-[1px] text-[10.5px] font-semibold leading-4 tracking-[0.03em]';

const Tag: React.FC<{ tone: 'rec' | 'ok' | 'skip' | 'open' | 'warn'; children: React.ReactNode; className?: string; style?: React.CSSProperties }> = ({ tone, children, className, style }) => (
  <span
    className={cx(
      PILL,
      tone === 'rec' && 'border-transparent bg-primary/15 text-primary',
      tone === 'ok' && 'border-transparent bg-success/15 text-success',
      tone === 'skip' && 'border-transparent bg-muted text-muted-foreground',
      tone === 'open' && 'border-dashed border-border text-muted-foreground',
      tone === 'warn' && 'border-transparent bg-warning/15 text-warning',
      className,
    )}
    style={style}
    data-pinpoint-ignore=""
    data-question-tag={tone}
  >
    {children}
  </span>
);

const CheckGlyph = () => (
  <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
    <path d="m3.5 8.5 3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const DiamondGlyph = () => (
  <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="shrink-0">
    <path d="M2.7 10.3a2.41 2.41 0 0 0 0 3.41l7.59 7.59a2.41 2.41 0 0 0 3.41 0l7.59-7.59a2.41 2.41 0 0 0 0-3.41l-7.59-7.59a2.41 2.41 0 0 0-3.41 0Z" strokeLinejoin="round" />
  </svg>
);

const ViewGlyph = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const ZoomGlyph = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5M11 8v6M8 11h6" strokeLinecap="round" />
  </svg>
);

/** Draws a decision tag in its "off" state: the same words with a dotted
 *  outline instead of the tinted fill, faded. The theme's muted-foreground
 *  alone is exactly the "Open" tag's color beside it, so the off tag read as
 *  barely dimmer than an on one. Text, icon and outline (all `currentColor`)
 *  are muted-foreground mixed 55% with transparent: the look of
 *  `opacity: 0.55` on the tag, without `opacity`, which would also fade the
 *  keyboard focus ring (a `ring-primary` box-shadow on the tag's buttons)
 *  that must stay at full strength. Inline so it adds no utility classes to
 *  the shared stylesheet and wins over the tag's `text-primary`. */
const DECISION_OFF_STYLE: React.CSSProperties = {
  background: 'transparent',
  color: 'color-mix(in oklab, var(--muted-foreground) 55%, transparent)',
  outline: '1px dotted currentColor',
  outlineOffset: '-1px',
};

/**
 * The footer in a narrow column. The card is a size container
 * (`@container/qcard`: the card's own width, never the viewport's, because
 * the card sits in columns of every width), and the footer row wraps whole
 * buttons:
 * - No button's words ever wrap inside it (`whitespace-nowrap`): the row
 *   wraps between buttons instead, and only when they do not fit on one
 *   row, so Add note and Skip stay together and Accept recommended moves
 *   down whole, still at the row's end (`ml-auto`).
 * - Under 10rem inside the card (a card under about 190 px), where a button
 *   may be wider than the card, Accept recommended and the save bar take a
 *   row of their own and their words end in an ellipsis rather than leave
 *   the card (`FOOT_FIT`; the name stays whole). The words stay one text
 *   node: a split one moved the glyphs of a wide card by a fraction of a
 *   pixel.
 * - On a touch screen each button's hit area is at least 44 x 44 px: an
 *   invisible `before:` box centred on it, as the header's decision tag
 *   does, so the drawn button does not change. (An ellipsised button clips
 *   that box to itself.) A box reaches up to 11 px past its button, so a
 *   wrapped footer's rows sit 20 px apart on a touch screen
 *   (`pointer-coarse:gap-y-5`, the footer row): with the 4 px of `gap-1`,
 *   Accept recommended's box, later in the page, covered the bottom of Skip
 *   and Add note above it, and a tap on Skip answered the question. One row
 *   has no row gap, so a footer that fits is unchanged.
 * A footer that fits on one row draws exactly as before, on any pointer.
 */
const FOOT_BUTTON = "whitespace-nowrap pointer-coarse:relative pointer-coarse:before:absolute pointer-coarse:before:left-1/2 pointer-coarse:before:top-1/2 pointer-coarse:before:h-11 pointer-coarse:before:w-full pointer-coarse:before:min-w-11 pointer-coarse:before:-translate-x-1/2 pointer-coarse:before:-translate-y-1/2 pointer-coarse:before:content-['']";
const FOOT_FIT = '@max-[10rem]/qcard:max-w-full @max-[10rem]/qcard:overflow-hidden @max-[10rem]/qcard:text-ellipsis';
const FOOT_OWN_ROW = '@max-[10rem]/qcard:basis-full';

/** Two answers say the same thing (identity and line ignored). */
const sameAnswer = (a: QuestionAnswer | null | undefined, b: QuestionAnswer | null | undefined): boolean => {
  const norm = (x: QuestionAnswer | null | undefined) =>
    !x || isQuestionAnswerEmpty(x)
      ? ''
      : JSON.stringify([x.selected, x.other ?? '', x.text ?? '', x.note ?? '', !!x.skipped]);
  return norm(a) === norm(b);
};

/** What `onSaveAnswer` may return: nothing (the save is done), or a promise
 *  the card waits on (rejecting keeps the draft so the reviewer can retry). */
export type QuestionSaveResult = void | Promise<unknown>;

export interface QuestionBlockProps {
  blockId: string;
  sourceBlock?: Block;
  indexed: IndexedQuestion;
  /** How many question blocks the document has (for "Question N of M"). */
  total: number;
  answer?: QuestionAnswer;
  onAnswer?: (blockId: string, answer: QuestionAnswer | null, key: string) => void;
  /** Explicit save mode (takes precedence over `onAnswer`): edits stay a
   *  draft in the card until Save, which calls this with the question's key
   *  and the answer (null when the draft is empty). The host stores it and
   *  passes it back as `answer`. */
  onSaveAnswer?: (key: string, answer: QuestionAnswer | null) => QuestionSaveResult;
  /** Label of the explicit-save-mode Save button (default "Save answer"),
   *  or a function of the question that returns it. */
  saveLabel?: string | ((question: ParsedQuestion) => string);
  /** Host actions at the right end of the footer, given the question and its
   *  saved answer (never the unsaved draft). Rendered in read-only cards too;
   *  return null for nothing. */
  renderFooter?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => React.ReactNode;
  /** Whether answering this question records a decision. On a question
   *  carrying `Decision: when answered` it defaults to true; false draws the
   *  "Records a decision" tag dimmed with a dotted outline and hides the
   *  "Answering this records a decision" row. On a question WITHOUT a
   *  decision line it is ignored unless `decisionScope` is `'any'` (ui
   *  0.52.1); then a defined value adds the tag in that state (false: off;
   *  true: on, with the row), so a host can let any answer become a
   *  decision, and undefined leaves the question with no tag. Has no effect
   *  on a question whose decision is already recorded
   *  (`Decision: [statement](url)`). */
  decisionRecording?: boolean;
  /** Which questions can carry the "Records a decision" tag (ui 0.52.1).
   *  `'when-answered'` (default, the 0.52.0 behaviour): only a question that
   *  carries `Decision: when answered`. `'any'`: also a question with no
   *  decision line, once the host passes a `decisionRecording` for it. */
  decisionScope?: 'when-answered' | 'any';
  /** Makes the "Records a decision" tag a toggle button (`aria-pressed`):
   *  a click calls this with the question's key and the next state. The host
   *  stores it and passes it back as `decisionRecording`. Not offered in a
   *  read-only card (no answer handler), which draws the tag as it stands. */
  onToggleDecisionRecording?: (key: string, next: boolean) => void;
  /** Opens the host's decision card (ui 0.52.1). Given, the tag splits into
   *  two targets inside one visual tag: the diamond is the switch
   *  (`onToggleDecisionRecording`, labelled "Record as a decision") and the
   *  words "Records a decision" are a button (`aria-haspopup="dialog"`) that
   *  calls this with the question's key and the words' own element, to
   *  anchor a popover. Offered whether recording is on or off (the host
   *  decides what an off question's card does). Not offered in a read-only
   *  card. */
  onOpenDecision?: (key: string, anchor: HTMLElement) => void;
  /** `'none'` hides the card's own status tag (Open / Answered / Settled /
   *  Skipped) so the host can draw its own; the decision tags stay. Default
   *  `'card'`. */
  statusTag?: 'card' | 'none';
  /** The host's own words for the card's status tag, per question (ui seam;
   *  the Plannotator Inbox says "Not sent" for a pick it has saved but not
   *  sent, where the card would say "Answered"). Return undefined for the
   *  card's own tag. Absent: today's tags. Ignored with `statusTag: 'none'`. */
  statusLabel?: (question: IndexedQuestion, status: QuestionStatus) => QuestionStatusLabel | undefined;
  /** Host content drawn right under the prompt (a host note such as "Replaces
   *  <an earlier question>"), given the question. Return null for none.
   *  Absent: nothing is drawn there (today's card). */
  renderBelowPrompt?: (question: IndexedQuestion) => React.ReactNode;
  /** Host content right after the choices (and Other), before Why (the
   *  Plannotator Inbox's "Try prototype" tab). When it draws something, the
   *  choices sit in a box marked `data-question-tray` with the host's content
   *  right after it, so a host's CSS can draw them as one shape. Return null
   *  for nothing. Absent: today's card. Not drawn on a text question. */
  renderAfterChoices?: (question: IndexedQuestion) => React.ReactNode;
  onOpenLinkedDoc?: (path: string) => void;
  onOpenCodeFile?: (path: string) => void;
  imageBaseDir?: string;
  onImageClick?: (src: string, alt: string) => void;
  githubRepo?: string;
  repoHost?: string;
  onNavigateAnchor?: (hash: string) => void;
  /** Draw picture choices (`choice.image`) as picture tiles (default true).
   *  False: every choice is a text row, as on a host that shows no images. */
  pictureChoices?: boolean;
  /** A small label over a picture tile's picture, top left ("Mockup · VS
   *  Code"), from the host; null or absent: none. Display only: never the
   *  answer, never read by the parser. Default absent, so every card draws as
   *  before (the Plannotator Inbox's onboarding tour labels its pictures). */
  pictureBadge?: (choice: { label: string; image: { alt: string; src: string } }) => string | null;
  /** The zoom button on a picture tile, told which question and which choice
   *  (its index in the question's choices) as well as the picture: a host can
   *  open a gallery of that question's choices (the Plannotator Inbox's option
   *  sets). Absent: the zoom calls `onImageClick(url, alt)` as before. `card`:
   *  given for every picture of a question that shows a before and after in
   *  two pictures (index -1 for the question's own places). */
  onZoomChoice?: (key: string, index: number, url: string, alt: string, card?: QuestionPictureSet) => void;
  /** A host's second way to open a picture tile (the Plannotator Inbox's file viewer), on hover beside the zoom. Absent: none. */
  onViewChoice?: (key: string, index: number, url: string, alt: string) => void;
  /** A picture choice's size in pixels, given the URL its picture loads from,
   *  when the host knows it before the picture loads (the Plannotator Inbox
   *  records it when the message is sent); null or absent: unknown. The tiles
   *  carry it for the host's CSS (see `QuestionPictureTiles`); nothing is drawn
   *  differently without host CSS. */
  pictureSize?: (url: string) => QuestionPictureSize | null;
  /** Accept recommended, gentler (opt-in; the Plannotator Inbox). Absent: today's button. */
  acceptBehavior?: QuestionAcceptBehavior;
  /** A one-tap form (opt-in). Absent: today's card. */
  compact?: QuestionCompact;
  /** The host's words over the full card's prompt, in sentence case, in place of "Question N of M". Absent:
   *  `compact.eyebrow`, else "Question N of M". */
  eyebrow?: string;
  /** Ledger keeps the facts flat and puts the recommendation beside its reason. */
  layout?: 'ledger';
}

/**
 * `QuestionBlockProps.compact`: the eyebrow, the prompt, the host's `renderBelowPrompt`, and two buttons in one row.
 * The first answers with the recommended choice exactly as Accept recommended does; the second opens today's full
 * card in place, focus on its first choice. Drawn only for an open question that recommends exactly one choice and
 * has no picture choices, context, `Shows:`, choice descriptions or Why; any other question (and any once answered
 * or opened) is the full card.
 */
export interface QuestionCompact {
  /** The small label over the prompt, on the full card too. Absent: "Question N of M". */
  eyebrow?: string;
  /** The first button's words, given the recommended choice's label. Absent: "Accept recommended". */
  accept?: (pick: React.ReactNode) => React.ReactNode;
  /** The second button's words. */
  expand: string;
}

/** The card's own eyebrow ("Question N of M"). */
const EYEBROW = 'text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground';
/** A host's compact eyebrow: sentence case, as a group caption (QuestionGroupCaption). */
const COMPACT_EYEBROW = 'text-[12px] font-medium leading-4 text-muted-foreground';

/** `QuestionBlockProps.acceptBehavior`. Each part is off when absent. */
export interface QuestionAcceptBehavior {
  /** The button is not drawn while a text field in the card has focus (the
   *  note, Other…, a text question's answer); it is back once focus leaves it. */
  asideWhileTyping?: boolean;
  /** Pick any: words typed under Other… stay in the answer beside the
   *  recommended ticks, and the button is offered until the ticks alone are
   *  the recommended ones. */
  keepOther?: boolean;
  /** After a tap. `undo` puts back the answer from before it (picks, ticks,
   *  Other words, Skip; the note as it is now), and does nothing once the
   *  answer has changed since the tap. `accepted` names the question and the
   *  answer the tap set, so a host can tell when it is no longer current. */
  onAccepted?: (undo: () => void, accepted: { key: string; answer: QuestionAnswer }) => void;
}

/** A question card's text field, for another card of questions to look the same (the Inbox's coordinator). */
export const QUESTION_FIELD = 'block w-full rounded-[7px] border border-border bg-background px-2.5 py-2 text-[13.5px] leading-normal text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-ring focus:ring-1 focus:ring-ring';

/** A field a person types in: a textarea or a text input (not a choice's radio or checkbox). */
const isTypingField = (el: EventTarget | null): boolean =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && ['text', 'search', ''].includes(el.type));

/** The parts of an answer Accept recommended sets (the note is not one). */
export const sameAnswerParts = (a: QuestionAnswer, b: QuestionAnswer): boolean =>
  a.selected.length === b.selected.length && a.selected.every((l, i) => l === b.selected[i])
  && (a.other ?? '') === (b.other ?? '') && (a.text ?? '') === (b.text ?? '') && !!a.skipped === !!b.skipped;

/** The picture tile's label (`pictureBadge`): a small dark chip over the picture's top-left corner. */
const PICTURE_BADGE_STYLE: React.CSSProperties = {
  position: 'absolute',
  left: 6,
  top: 6,
  zIndex: 1,
  pointerEvents: 'none',
  borderRadius: 4,
  background: 'rgb(0 0 0 / 0.6)',
  color: 'white',
  padding: '0 6px',
  fontSize: 10.5,
  fontWeight: 600,
  lineHeight: '18px',
  letterSpacing: '0.02em',
};

/** The states the ledger layout draws as an icon: nothing said yet, a pick not sent, answered, skipped. */
export type QuestionStatusMark = 'open' | 'picked' | 'answered' | 'skipped';

export const QuestionStatusIcon: React.FC<{ mark: QuestionStatusMark; label: string }> = ({ mark, label }) => (
  <HostTitle title={label}>
    <span className="annotation-exclude select-none relative inline-flex" data-pinpoint-ignore="" data-question-tag={mark === 'answered' ? 'ok' : mark === 'skipped' ? 'skip' : 'open'} data-question-mark={mark}>
      {mark === 'skipped' ? <PlanIcon name="forward" size={16} /> : <StepIcon status={mark === 'answered' ? 'done' : mark === 'picked' ? 'doing' : 'todo'} />}
      <span className="sr-only">{label}</span>
    </span>
  </HostTitle>
);

/** A host's status tag (`statusLabel`): its words, and the tone of one of the card's own tags (default `open`). */
export interface QuestionStatusLabel {
  label: string;
  tone?: 'ok' | 'open' | 'skip';
  /** In the ledger layout, this state's icon stands for the words. Absent: the words. */
  mark?: QuestionStatusMark;
  /** The card ended without an answer and takes none: why, in the host's words, under the prompt; the rest draws quiet. */
  ended?: string;
}

/** The choices as they are, or (a host's `renderAfterChoices` drew something) in a tray box with that content right after it. */
const TrayIf: React.FC<{ on: boolean; after: React.ReactNode; children: React.ReactNode }> = ({ on, after, children }) =>
  on ? (
    <div className="mt-2.5" data-question-tray-host="">
      <div data-question-tray="">{children}</div>
      {after}
    </div>
  ) : (
    <>{children}</>
  );

/**
 * Fits the Other field to its lines: one at least (`rows={1}`: its height, padding, border and any min-height
 * as a one-line field), its CSS max-height at most, scrolling past that. Returns where the "+" mark goes
 * beside a field of several lines (centred on the first line, where a one-line field centres it), else null.
 */
function fitOtherField(field: HTMLTextAreaElement): number | null {
  field.style.height = '';
  field.style.overflowY = '';
  const one = field.offsetHeight;
  // Its border (no scrollbar while it is one line or growing: its overflow is hidden).
  const full = field.scrollHeight + (field.offsetHeight - field.clientHeight);
  if (full <= one + 1) return null;
  field.style.height = `${full}px`;
  if (field.scrollHeight > field.clientHeight + 1) field.style.overflowY = 'auto';
  return one > 15 ? (one - 15) / 2 : null;
}

export const QuestionBlock: React.FC<QuestionBlockProps> = ({
  blockId,
  sourceBlock,
  indexed,
  total,
  answer: storedAnswer,
  onAnswer: onLiveAnswer,
  onSaveAnswer,
  saveLabel,
  renderFooter,
  decisionRecording,
  decisionScope = 'when-answered',
  onToggleDecisionRecording,
  onOpenDecision,
  statusTag = 'card',
  statusLabel,
  renderBelowPrompt,
  renderAfterChoices,
  onOpenLinkedDoc,
  onOpenCodeFile,
  imageBaseDir,
  onImageClick,
  githubRepo,
  repoHost,
  onNavigateAnchor,
  pictureChoices = true,
  pictureBadge,
  onZoomChoice,
  onViewChoice,
  pictureSize,
  acceptBehavior,
  layout,
  compact,
  eyebrow: hostEyebrow = compact?.eyebrow,
}) => {
  const { question, number } = indexed;
  const resolveImage = useImageResolver();
  // The URL a picture loads from, exactly as an inline markdown image of the
  // same src would (the host's resolver first), or null when the host says
  // it cannot be shown.
  const pictureSrc = (src: string): string | null => {
    const resolved = resolveImage ? resolveImage(src) : null;
    if (resolved?.kind === 'unavailable') return null;
    if (resolved?.kind === 'src') return resolved.src;
    return /^(https?:\/\/|data:|blob:)/i.test(src) ? src : getImageSrc(src, imageBaseDir);
  };
  // The host's reason a picture is not shown (its resolver's `unavailable`
  // title), drawn on the placeholder exactly as an inline image's, so a host
  // that holds remote images counts and loads these too (code review's PR
  // Markdown preview: "N remote images held · Load remote images").
  const pictureHeldTitle = (src: string): string | null => {
    const resolved = resolveImage ? resolveImage(src) : null;
    return resolved?.kind === 'unavailable' ? resolved.title : null;
  };
  // `fallback`: the placeholder's words when the picture has no alt text (a
  // choice's label); never drawn in `plain` mode, where the row already shows
  // it. A picture choice with no alt text has its label as its alt (core's
  // parse), so its caller passes an alt equal to the label as ''.
  const heldPlaceholder = (src: string, alt: string, fallback?: string) => {
    const title = pictureHeldTitle(src);
    // `plain`: only the picture's alt text, as text: an empty string when it
    // has none, so a caller's own fallback (the raw path) is not drawn either.
    const resolved = title === null || !resolveImage ? null : resolveImage(src);
    if (resolved?.kind === 'unavailable' && resolved.plain) return alt;
    return title === null ? null : (
      <span className={UNAVAILABLE_IMAGE_CLASS} title={title} data-image-unavailable="">{alt || fallback || 'Image'}</span>
    );
  };
  // Pictures that failed to load (by the URL tried): a tile shows its alt
  // text instead, and with none left the choices are text rows.
  const [failedPictures, setFailedPictures] = useState<ReadonlySet<string>>(() => new Set());
  const markPictureFailed = (url: string) => setFailedPictures((prev) => (prev.has(url) ? prev : new Set([...prev, url])));
  // An answer saved under an older label of a choice (0.28.1 read a wrapped
  // plain bullet's first line as its label) shows that choice picked; the
  // next edit stores the current label.
  const savedAnswer = useMemo(
    () => (storedAnswer ? canonicalQuestionAnswer(question, storedAnswer) : storedAnswer),
    [question, storedAnswer],
  );
  const saveMode = !!onSaveAnswer;
  // Save mode: the unsaved draft (null = the reviewer emptied it). Absent
  // means the card shows the host's answer.
  const [draft, setDraft] = useState<{ answer: QuestionAnswer | null } | null>(null);
  // The Trade-offs table (option lines' Pros and Cons): closed until the person opens it.
  const [tradeoffsOpen, setTradeoffsOpen] = useState(false);
  // Compact: either button opens the full card for good.
  const [expanded, setExpanded] = useState(false);
  const [saving, setSaving] = useState(false);
  const answer: QuestionAnswer | undefined = saveMode && draft ? draft.answer ?? undefined : savedAnswer;
  const dirty = saveMode && !!draft && !sameAnswer(draft.answer, savedAnswer);
  // Every edit goes through here: straight to the host in live mode, into the
  // draft in save mode.
  // A draft edited back to the saved answer is dropped, so a later host
  // update to `answer` shows instead of a stale copy.
  const onAnswer = onSaveAnswer
    ? (_blockId: string, next: QuestionAnswer | null) =>
        setDraft(sameAnswer(next, savedAnswer) ? null : { answer: next })
    : onLiveAnswer;
  const readOnly = !onAnswer;
  const OtherTools = useContext(QuestionOtherToolsContext);
  const [otherRevision, setOtherRevision] = useState(0);
  const supersedeOther = () => { if (OtherTools) setOtherRevision((n) => n + 1); };
  const textRef = useRef<HTMLTextAreaElement>(null);
  // Words on their way into a field: this card's own Save waits for them.
  const [answerBusy, setAnswerBusy] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);

  const save = () => {
    if (!onSaveAnswer || !draft || saving) return;
    const next = draft.answer && !isQuestionAnswerEmpty(draft.answer) ? draft.answer : null;
    const submitted = draft;
    const result = onSaveAnswer(question.key, next);
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      setSaving(true);
      (result as Promise<unknown>).then(
        () => {
          setSaving(false);
          // An edit made while the save was in flight stays a draft.
          setDraft((current) => (current === submitted ? null : current));
        },
        // A failed save keeps the draft; the host reports the error.
        () => setSaving(false),
      );
    } else {
      setDraft(null);
    }
  };
  const cancel = () => {
    replacedOtherRef.current = null;
    setDraft(null);
    setNotePinned(null);
  };
  const hostFooter = renderFooter?.(indexed, savedAnswer);
  const afterChoices = question.kind === 'text' ? null : renderAfterChoices?.(indexed);
  const hasAfterChoices = afterChoices !== null && afterChoices !== undefined && afterChoices !== false;
  const hasHostFooter = hostFooter !== null && hostFooter !== undefined && hostFooter !== false;
  // The host's own foot parts (QuestionFoot.tsx); none without a provider.
  const footTools = useContext(QuestionFootContext);
  const drawn = (node: React.ReactNode) => (node === null || node === undefined || node === false ? null : node);
  const headingEnd = drawn(footTools?.heading?.(indexed, answer));
  const footStart = drawn(footTools?.start?.(indexed, answer));
  const footAbove = drawn(footTools?.above?.(indexed, answer));
  const footBelow = drawn(footTools?.below?.(indexed, answer));
  const uid = useId().replace(/:/g, '');
  const tradeoffsId = `q-tradeoffs-${uid}`;
  const promptId = `q-prompt-${uid}`;
  const contextId = `q-context-${uid}`;
  const stakesId = `q-stakes-${uid}`;
  const whyId = `q-why-${uid}`;
  const endedId = `q-ended-${uid}`;
  const whereId = `q-where-${uid}`;
  const suggestId = `q-suggest-${uid}`;
  const noteLabelId = `q-note-${uid}`;
  // null = follow the answer (open while a note exists); a click pins it.
  const [notePinned, setNotePinned] = useState<boolean | null>(null);
  const noteOpen = notePinned ?? !!answer?.note?.trim();
  const pressRef = useRef<{ x: number; y: number; touch: boolean } | null>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLFieldSetElement>(null);
  // Accept recommended goes away once clicked: focus moves to what
  // the click filled in, never to the page.
  const focusAfterAcceptRef = useRef(false);
  const lastPickRef = useRef<{ label: string; before: QuestionAnswer | undefined; at: number } | null>(null);
  // Who set the "Other…" answer while this card was open: the recommended
  // row (its pick, or Accept recommended) or the Other field. null: neither
  // (an answer the host stored): an Other answer that is exactly the agent's
  // text then reads as the row, unless the Other field has focus. Typing
  // never turns into the row, so "Yes, but slower" stays in the field when
  // the recommendation is "Yes".
  const [otherBy, setOtherBy] = useState<'row' | 'field' | null>(null);
  const [otherFocused, setOtherFocused] = useState(false);
  // A text field of the card has focus (acceptBehavior.asideWhileTyping).
  const [typing, setTyping] = useState(false);
  const answerRef = useRef(answer);
  answerRef.current = answer;
  // Pick any: the reviewer's own Other text the recommended row replaced when
  // ticked, put back when it is unticked (the answer has one Other field).
  const replacedOtherRef = useRef<string | null>(null);

  const inline = (text: string) => (
    <InlineMarkdown
      text={text}
      imageBaseDir={imageBaseDir}
      onImageClick={onImageClick}
      onOpenLinkedDoc={onOpenLinkedDoc}
      onOpenCodeFile={onOpenCodeFile}
      githubRepo={githubRepo}
      repoHost={repoHost}
      onNavigateAnchor={onNavigateAnchor}
    />
  );

  // A note alone does not change a settled choice: the [x] stays drawn (and
  // the status stays Settled) until the reviewer picks, fills Other or skips.
  const status = questionStatus(question, answer);
  const hostLabel = statusLabel?.(indexed, status);
  const hostStatus = statusTag === 'none' ? undefined : hostLabel;
  const ended = readOnly ? hostLabel?.ended : undefined;
  const answered = status === 'answered';
  const skipped = status === 'skipped';
  const settled = status === 'settled';
  const settledLabels = question.choices.filter((c) => c.settled).map((c) => c.label);
  const hasRecommendation = question.choices.some((c) => c.recommended) || !!question.suggestedText;
  // "Accept recommended" stays offered on a pick-any question whose
  // recommendation names choices until the answer is exactly those choices:
  // ticking one box must not take away the one click that ticks the rest. A
  // pick-one or text question answered any way, a question with a settled
  // choice, and a pick-any question recommending only its own answer (the
  // recommended row after the choices: Accept would clear the ticks for it,
  // and the row is one click anyway) offer it no more.
  const offerAccept = !readOnly && hasRecommendation && !settled && (
    !answered
    || (question.kind === 'multi'
      && question.choices.some((c) => c.recommended)
      && !question.choices.some((c) => c.settled)
      && !isRecommendedQuestionAnswer(
        acceptBehavior?.keepOther ? { ...answer!, other: undefined } : answer!,
        question.choices.filter((c) => c.recommended).map((c) => c.label),
        question.suggestedText,
      ))
  );
  const showAccept = offerAccept && !(acceptBehavior?.asideWhileTyping && typing);
  const recommendedChoices = question.choices.filter((c) => c.recommended);
  const compactPick = compact && !expanded && status === 'open' && offerAccept && question.kind !== 'text'
    && recommendedChoices.length === 1 && !question.choices.some((c) => c.image)
    // A warning (Can't be undone, Stakes) or the person's note shows only on the full card.
    && !question.reversible && !question.stakes && !answer?.note?.trim()
    // So does what the agent wrote to decide by: context, things to look at, choice descriptions, a Why.
    && !question.context.trim() && !question.shows && !question.looks?.length && !question.why
    && !question.choices.some((c) => c.description?.trim())
    ? recommendedChoices[0]!.label
    : null;
  const selected = answered || skipped ? answer!.selected : settledLabels;
  const cardState = layout === 'ledger' && statusTag !== 'none' ? footTools?.state?.(indexed, answer, status) ?? null : null;
  const closed = !!cardState?.closed;
  const [unfolded, setUnfolded] = useState(false);
  const [wasClosed, setWasClosed] = useState(closed);
  // One that ends while it is on screen keeps its size: what the person reads under it must not jump.
  if (wasClosed !== closed) {
    setWasClosed(closed);
    setUnfolded(closed && !!ended);
  }
  const folded = closed && !unfolded;
  const foldRef = useRef<HTMLButtonElement>(null);
  // Skip leaves with the rest of the card: the keyboard goes to the arrow that opens it again.
  const skippedHere = useRef(false);
  useEffect(() => {
    if (!folded || !skippedHere.current) return;
    skippedHere.current = false;
    const at = document.activeElement;
    if (!at || at === document.body || cardRef.current?.contains(at)) foldRef.current?.focus({ preventScroll: true });
  });
  const base = answer ?? emptyQuestionAnswer(indexed);

  const commit = (written: QuestionAnswer) => {
    if (!onAnswer) return;
    const next = settleUnread(written);
    onAnswer(blockId, isQuestionAnswerEmpty(next) ? null : next, question.key);
  };

  // A host's files in the answer (QuestionFilesContext): a paste or drop into the card's fields goes to them.
  const AnswerFiles = useContext(QuestionFilesContext);
  const filesTake = useRef<QuestionFilesTake | null>(null);
  // A skipped question carries no files: a paste into its note pastes as anywhere else.
  const takesFiles = !!AnswerFiles && !readOnly && !answer?.skipped;
  const setFiles = (images: QuestionAnswerFile[]) => {
    // `[]` when the last one goes: a host that keeps files for an answer without the field must hear it.
    const next = { ...(answerRef.current ?? emptyQuestionAnswer(indexed)), images };
    // Two uploads landing before the host draws the first: the second builds on it.
    answerRef.current = next;
    commit(next);
  };
  const addFile = (file: QuestionAnswerFile) => {
    const now = answerRef.current?.images ?? [];
    if (!now.some((f) => f.path === file.path)) setFiles([...now, file]);
  };
  const removeFile = (path: string) => setFiles((answerRef.current?.images ?? []).filter((f) => f.path !== path));

  const pick = (label: string, checked: boolean) => {
    lastPickRef.current = { label, before: answer, at: now() };
    const { skipped: _s, ...rest } = base;
    if (question.kind === 'multi') {
      const nextSelected = checked
        ? [...selected.filter((l) => l !== label), label]
        : selected.filter((l) => l !== label);
      // Keep document order, not click order.
      const order = question.choices.map((c) => c.label);
      nextSelected.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      commit(pressedAnswer({ ...rest, selected: nextSelected }));
    } else if (checked) {
      supersedeOther();
      const { other: _o, ...single } = rest;
      commit({ ...single, selected: [label] });
    }
  };

  // The agent's recommended answer that is none of its choices
  // (`suggestedText` on a pick question): one more answer row, after the
  // choices and before "Other…". Picking it stores exactly what Accept
  // recommended stores, the text as the "Other…" answer, so no label,
  // index, key or host check of picked labels changes.
  const pickSuggestion = (checked: boolean) => {
    const text = question.suggestedText;
    if (!text) return;
    supersedeOther();
    lastPickRef.current = { label: SUGGESTION_ROW, before: answer, at: now() };
    const { skipped: _s, other: _o, ...rest } = base;
    if (question.kind === 'multi') {
      if (checked) {
        if (!suggestionPicked) replacedOtherRef.current = storedOther.trim() ? storedOther : null;
        setOtherBy('row');
        commit({ ...rest, selected, other: text });
      } else {
        const back = replacedOtherRef.current;
        replacedOtherRef.current = null;
        setOtherBy(back ? 'field' : null);
        commit({ ...rest, selected, ...(back ? { other: back } : {}) });
      }
    } else if (checked) {
      replacedOtherRef.current = null;
      setOtherBy('row');
      commit({ ...rest, selected: [], other: text });
    }
  };

  const setOther = (value: string) => {
    setOtherBy('field');
    replacedOtherRef.current = null;
    const { skipped: _s, other: _o, ...rest } = base;
    const keepSelected = question.kind === 'multi' ? selected : value.trim() ? [] : rest.selected;
    commit({ ...rest, selected: keepSelected, ...(value ? { other: value } : {}) });
  };

  const setText = (value: string) => {
    const { skipped: _s, text: _t, ...rest } = base;
    commit({ ...rest, ...(value ? { text: value } : {}) });
  };

  const setNote = (value: string) => {
    const { note: _n, ...rest } = base;
    commit({ ...rest, ...(value ? { note: value } : {}) });
  };

  const toggleSkip = () => {
    skippedHere.current = !base.skipped;
    supersedeOther();
    replacedOtherRef.current = null;
    if (base.skipped) {
      const { skipped: _s, ...rest } = base;
      commit(rest);
      return;
    }
    // A skip carries no files: any on the card go with the words.
    const { other: _o, text: _t, images, ...rest } = base;
    commit({ ...rest, selected: [], skipped: true, ...(images?.length ? { images: [] } : {}) });
  };

  const acceptRecommended = () => {
    const recommended = recommendedQuestionAnswer(indexed, base);
    if (!recommended) return;
    const keptOther = acceptBehavior?.keepOther && question.kind === 'multi' && recommended.selected.length > 0 && base.other?.trim() ? base.other : undefined;
    if (!keptOther) supersedeOther();
    const next = keptOther ? { ...recommended, other: keptOther } : recommended;
    const before = answer;
    replacedOtherRef.current = null;
    if (next.other && !keptOther) setOtherBy('row');
    focusAfterAcceptRef.current = true;
    commit(pressedAnswer(next));
    const onAccepted = acceptBehavior?.onAccepted;
    if (!onAccepted) return;
    onAccepted(() => {
      const now = answerRef.current;
      if (!now || !sameAnswerParts(now, next)) return;
      const { note: _n, ...was } = before ?? emptyQuestionAnswer(indexed);
      replacedOtherRef.current = null;
      setOtherBy(was.other ? 'field' : null);
      commit({ ...was, ...(now.note ? { note: now.note } : {}) });
    }, { key: question.key, answer: next });
  };
  // Runs after the render that drew the accepted answer (and once more at
  // most, should the host not redraw it): the first checked choice, else the
  // field holding the suggestion.
  useEffect(() => {
    if (!focusAfterAcceptRef.current) return;
    focusAfterAcceptRef.current = false;
    const card = cardRef.current;
    if (!card) return;
    // Focus still on something in the card (the button was not removed): leave it.
    const active = document.activeElement;
    if (active && active !== document.body && card.contains(active)) return;
    const target = card.querySelector<HTMLElement>('input:checked:not(:disabled)')
      ?? card.querySelector<HTMLElement>('textarea:not(:disabled), input[type="text"]:not(:disabled)');
    target?.focus({ preventScroll: true });
  });
  // Compact's second button: focus goes to the first choice of the card it opened.
  const focusFirstChoiceRef = useRef(false);
  useEffect(() => {
    if (!focusFirstChoiceRef.current) return;
    focusFirstChoiceRef.current = false;
    cardRef.current?.querySelector<HTMLElement>('input[data-question-control]:not(:disabled)')?.focus({ preventScroll: true });
  });

  const toggleNote = () => {
    const opening = !noteOpen;
    setNotePinned(opening);
    if (opening) requestAnimationFrame(() => noteRef.current?.focus());
  };

  // Drag-vs-pick guard. A native <label> forwards its click to the input, so
  // cancelling the click is what keeps a text drag from also picking. It runs
  // in the capture phase so the cancel lands before any label activation.
  const onRowPointerDown = (event: React.PointerEvent) => {
    pressRef.current = { x: event.clientX, y: event.clientY, touch: event.pointerType === 'touch' };
  };
  const onRowClick = (event: React.MouseEvent, label: string) => {
    const press = pressRef.current;
    pressRef.current = null;
    if (event.target instanceof HTMLInputElement) return;
    const row = event.currentTarget;
    const again = lastRowClick === row;
    lastRowClick = row;
    // A double-click selects a word to annotate, never picks: the second
    // click is cancelled, and the pick the first click made (if any, on this
    // choice, just now) is taken back.
    if (event.detail >= 2 && again) {
      event.preventDefault();
      const last = lastPickRef.current;
      lastPickRef.current = null;
      if (onAnswer && last && last.label === label && now() - last.at <= DOUBLE_CLICK_REVERT_MS) {
        const before = last.before;
        onAnswer(blockId, before && !isQuestionAnswerEmpty(before) ? before : null, question.key);
      }
      return;
    }
    const limit = press?.touch ? DRAG_THRESHOLD_TOUCH : DRAG_THRESHOLD_MOUSE;
    const moved = !!press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > limit;
    const selection = typeof window !== 'undefined' ? window.getSelection() : null;
    const selecting = !!selection && !selection.isCollapsed && selection.toString().trim() !== '';
    if (moved || selecting) event.preventDefault();
  };

  const eyebrow = number > 0
    ? `Question ${number} of ${total}${question.kind === 'multi' ? ' · pick any' : ''}`
    : `Question${question.kind === 'multi' ? ' · pick any' : ''}`;
  const groupName = `question-${uid}`;
  const inputType = question.kind === 'multi' ? 'checkbox' : 'radio';
  const storedOther = answer?.other ?? '';
  // The recommended row holds the "Other…" answer when it is the agent's
  // text; the Other field is then empty (typing there replaces it).
  const suggestionRow = question.kind !== 'text' && !!question.suggestedText;
  const suggestionPicked = suggestionRow
    && storedOther.trim() !== ''
    && storedOther.trim() === question.suggestedText!.trim()
    && (otherBy === 'row' || (otherBy === null && !otherFocused));
  const other = suggestionPicked ? '' : storedOther;
  const otherOn = other.trim() !== '';
  // The Other field holds as many lines as its words take (typed or wrapped),
  // from one (its height when it was a one-line field) up to its cap: fitted
  // on each change, and again when its width changes (its words re-wrap).
  const otherRef = useRef<HTMLTextAreaElement>(null);
  const [otherGlyphTop, setOtherGlyphTop] = useState<number | null>(null);
  const otherWidthRef = useRef(-1);
  const fitOther = () => {
    const field = otherRef.current;
    const grown = field ? fitOtherField(field) : null;
    // With host tools, a line can come under the field (the mic's status): the mark stays beside its first line, where
    // one line centres it, rather than centring on the taller box.
    setOtherGlyphTop(grown ?? (field && OtherTools && field.offsetHeight > 15 ? (field.offsetHeight - 15) / 2 : null));
    otherWidthRef.current = field ? field.clientWidth : -1;
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => fitOther(), [other, readOnly, otherOn, compactPick === null]);
  useEffect(() => {
    const field = otherRef.current;
    if (!field || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fitOther);
    };
    // Only a new width re-wraps; the heights this fit sets come back here too.
    const watch = new ResizeObserver(() => {
      if (field.clientWidth !== otherWidthRef.current) refit();
    });
    watch.observe(field);
    // A web font that arrives late re-wraps the words at the same width.
    let live = true;
    document.fonts?.ready.then(() => live && refit(), () => {});
    return () => {
      live = false;
      cancelAnimationFrame(frame);
      watch.disconnect();
    };
    // fitOther reads only refs; the field is new when these change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly, otherOn, compactPick === null]);
  // Picture choices: each choice's picture URL (null: none, or not shown).
  const pictures = question.choices.map((c) => (c.image ? pictureSrc(c.image.src) : null));
  const showTiles = pictureChoices
    && question.kind !== 'text'
    && pictures.some((url) => url !== null && !failedPictures.has(url));
  const recommendedLabels = question.choices.filter((c) => c.recommended).map((c) => c.label);
  // A picture by its address too: `![clip](a.mp4)` is a recording, drawn as its link (QuestionLooks `lookIsPicture`).
  const showsPicture = !!question.shows && lookIsPicture(question.shows);
  const showsUrl = showsPicture ? pictureSrc(question.shows!.src) : null;
  // A `Shows:` picture that failed to load is its label, as a picture tile's is.
  const showsSrc = showsUrl !== null && !failedPictures.has(showsUrl) ? showsUrl : null;
  // A held `Shows:` picture's placeholder, once: '' (a cloud agent's unsent
  // picture with no alt text) means there is nothing to show, so no Shows row.
  const showsHeld = showsPicture && !(showsSrc && onImageClick)
    ? heldPlaceholder(question.shows!.src, question.shows!.label)
    : null;

  // A `Decision: when answered` question the host may switch off, or (with
  // `decisionScope: 'any'`) any other question once the host supplies a
  // recording state for it. A recorded decision (`question.decision`) is
  // never affected.
  const decisionCapable = !question.decision
    && (!!question.decisionOnAnswer || (decisionScope === 'any' && decisionRecording !== undefined));
  const recordingOn = decisionRecording ?? true;
  const decisionToggleable = decisionCapable && !readOnly && !!onToggleDecisionRecording;
  const decisionOpenable = decisionCapable && !readOnly && !!onOpenDecision;
  // Present only when the host speaks to recording, so a card without these
  // props carries exactly the attributes it always did.
  const recordingAttr = decisionCapable && (decisionRecording !== undefined || !!onToggleDecisionRecording)
    ? (recordingOn ? 'on' : 'off')
    : undefined;

  // A question that proposes a change (change lines): its Where, its places, and the pictures they open.
  const change = question.change;
  const changes = !!change || question.choices.some((c) => c.before || c.after || c.places);
  // With a before and after in two pictures, or from a `Shows:` picture, every picture of the card opens in one set, in the card's order.
  const pictureSteps = onZoomChoice ? questionPictureSteps(question, (src) => { const url = pictureSrc(src); return url && !failedPictures.has(url) ? url : null; }) : [];
  const paired = pictureSteps.some((s) => s.before);
  const openStep = (choice: number, place: number) => {
    const index = pictureSteps.findIndex((s) => s.choice === choice && s.place === place);
    const step = pictureSteps[index];
    if (step) onZoomChoice!(question.key, choice, step.url, step.alt, { steps: pictureSteps, index, labels: question.choices.map((c) => c.label) });
  };
  const openShown = onImageClick && ((url: string, alt: string) => {
    const index = pictureSteps.findIndex((s) => s.choice === -1 && s.url === url);
    if (index >= 0 && pictureSteps.length > 1) onZoomChoice!(question.key, -1, url, alt, { steps: pictureSteps.map((s, i) => (i === index ? { ...s, alt } : s)), index, labels: question.choices.map((c) => c.label) });
    else onImageClick(url, alt);
  });
  const changeHost: QuestionChangeHost | null = changes
    ? { inline, pictureSrc, heldPlaceholder, failed: failedPictures, onPictureError: markPictureFailed, onOpenPicture: openShown, ...(paired ? { onOpenPair: openStep } : {}) }
    : null;
  // The `Shows:` picture is the place: with a Where it opens from "See it" there (with its `Source:`), not from the chip.
  const firstWhere = change ? change.where ?? change.groups.find((g) => g.where !== undefined)?.where : undefined;
  const place = firstWhere !== undefined && showsPicture && showsSrc && onImageClick
    ? { url: showsSrc, alt: [question.shows!.label || 'The place', change!.source].filter(Boolean).join(' · ') }
    : null;

  // A `Source:` the parser took with the place picture, shown as written when that picture cannot open here.
  const changeSource = change?.source && !place ? change.source : undefined;

  // The grouped layout (QuestionGroups.tsx). The things to look at sit under "Based on" as previews, unless the one
  // `Shows:` picture opens from the Where's "See it", or it is held (today's chip, with the host's placeholder).
  // With a place, only the first `Shows:` moves to "See it": the rest stay under "Based on".
  const singleHeld = question.looks?.length === 1 && showsHeld !== null;
  const restLooks = place ? question.looks?.slice(1) : question.looks;
  const basedOnLooks = restLooks?.length && !singleHeld ? restLooks : null;
  const heldChip = !place && singleHeld && showsHeld !== '';
  // A held picture with nothing to show ('' placeholder): its reason still shows.
  const heldWhyOnly = !place && singleHeld && showsHeld === '' && !!question.shows?.why;
  const { seen, skip, below: belowLooks } = questionSeen(basedOnLooks, !showTiles, (src) => { const url = pictureSrc(src); return url && !failedPictures.has(url) ? url : null; });
  const ridesOn = questionRidesOn(question);
  const ledger = layout === 'ledger';
  const grouped = ridesOn || !!basedOnLooks || heldChip || heldWhyOnly || !!question.details;
  const whyLabel = recommendedLabels.length > 0
    ? <>Why {recommendedLabels.map((label, i) => <React.Fragment key={label}>{i > 0 ? ', ' : ''}{inline(label)}</React.Fragment>)}:</>
    : 'Why:';
  // Why and the assumptions hang under the one recommended row (a text row, not a picture tile); else where they were.
  const recommendedRows = question.choices.filter((c) => c.recommended);
  const reasoningUnder = question.kind === 'text' || showTiles ? null
    : suggestionRow ? SUGGESTION_ROW
    : recommendedRows.length === 1 ? recommendedRows[0]!.label : null;
  // A choice's own change: its words, outside its label, describe its input.
  const choiceChanges = changeHost ? question.choices.map((c, i) => questionChoiceHasChange(question, c, i)) : null;
  const choiceChangeId = (index: number) => `${groupName}-change-${index}`;
  /** A click on a choice's own change picks it, as a click on its row does (never while selecting words or on a double-click). */
  const onChoiceChangeClick = (event: React.MouseEvent<HTMLDivElement>, label: string) => {
    onRowClick(event, label);
    if (event.defaultPrevented || readOnly) return;
    const holder = event.currentTarget.closest('[data-question-option-with-change], [data-question-tile]');
    holder?.querySelector<HTMLInputElement>('input[data-question-control]')?.click();
  };
  const choiceChange = (index: number, layout: 'row' | 'tile') => {
    const choice = question.choices[index];
    if (!changeHost || !choice || !choiceChanges?.[index]) return null;
    return (
      <QuestionChoiceChange
        question={question}
        choice={choice}
        index={index}
        host={changeHost}
        spokenId={choiceChangeId(index)}
        layout={layout}
        readOnly={readOnly}
        onClick={(event) => onChoiceChangeClick(event, choice.label)}
      />
    );
  };

  // The scenario table stays in the question's context (every other reader shows it there); the card draws it as its
  // own section instead, so it leaves the context drawn here.
  // Likewise Stopped / Holds up (rows under the question) and Details (its fold under "Based on").
  const context = contextTheCardDraws(question.context, {
    details: question.details,
    waits: question.waits,
    scenarios: question.kind !== 'text' ? question.scenarios : undefined,
  });
  const [contextFirst, contextRest] = seenContext(context, seen.length > 0);
  const contextOf = (markdown: string | null | undefined, id: string) => markdown ? (
    <QuestionContext id={id} markdown={markdown} imageBaseDir={imageBaseDir} onImageClick={onImageClick} onOpenLinkedDoc={onOpenLinkedDoc}
      onOpenCodeFile={onOpenCodeFile} onNavigateAnchor={onNavigateAnchor} githubRepo={githubRepo} repoHost={repoHost} />
  ) : null;
  const contextNode = seen.length
    ? <>{contextOf(contextFirst, contextId)}<QuestionSeen items={seen} looks={basedOnLooks!} labelledBy={promptId} onImageClick={openShown} onFailed={markPictureFailed} />{contextOf(contextRest, contextFirst ? `${contextId}-rest` : contextId)}</>
    : contextOf(context, contextId);
  const assumptions = question.assumes && question.assumes.length > 0 && (
    <QuestionAssumptions
      items={question.assumes}
      labeled={ledger}
      note={answer?.note ?? ''}
      readOnly={readOnly}
      inline={inline}
      // "Not true?" writes into the note and opens it, so the person sees what will be sent.
      onToggle={(next, added) => {
        setNote(next);
        if (added) setNotePinned(true);
      }}
    />
  );
  // With a reason, describe only its own input. Keep the reason outside the clickable label so its
  // links and text selection never pick the option. Without a reason the cue stays in the label.
  const ledgerRecommendation = ledger && reasoningUnder !== null && (
    <span className="annotation-exclude select-none text-[12px] font-semibold text-primary" data-pinpoint-ignore="" data-question-recommendation="">
      Recommended
    </span>
  );
  const choiceTag = ended ? null : ledgerRecommendation
    ? !question.why && <span className="mt-0.5 block">{ledgerRecommendation}</span>
    : <> <Tag tone="rec">Recommended</Tag></>;
  const reasoning = reasoningUnder !== null && (question.why || assumptions) && (
    <div className="grid gap-0.5 pb-1.5 pl-[34px] pr-[9px] [overflow-wrap:anywhere]" data-question-reasoning="">
      {question.why && (ledgerRecommendation ? (
        <p id={whyId} className="m-0 text-[13px] leading-[19px] text-foreground/90" data-question-part="why" dir="auto">
          <span className="annotation-exclude select-none" data-pinpoint-ignore="" dir="auto">
            {ledgerRecommendation}
            <span className="mx-1.5 text-muted-foreground" aria-hidden="true">·</span>
            <span className="sr-only"> Why: </span>
          </span>
          {inline(question.why)}
        </p>
      ) : <QuestionWhyLine why={question.why} inline={inline} id={whyId} />)}
      {assumptions}
    </div>
  );
  // With Why and the assumptions (and their "Not true?" buttons) among the rows, the rows' box is a plain group, not
  // a radiogroup (which holds radios only): the native radios still make one set by their name, and Why describes
  // the recommended one.
  const choicesRole = inputType === 'radio' && !reasoning ? 'radiogroup' : 'group';
  const describedByWhy = (label: string) => (reasoning && question.why && label === reasoningUnder ? whyId : null);
  const irreversibleTag = question.reversible && (
    <HostTitle title={question.reversible.why ? `Can't be undone: ${question.reversible.why}` : "Can't be undone"}>
      <span className="inline-flex" data-question-irreversible="">
        {ledger && question.stakes
          ? <span className="annotation-exclude inline-flex select-none items-center gap-1 whitespace-nowrap text-[12px] font-medium" data-pinpoint-ignore="">
              <PlanIcon name="lock" size={12} />Can&rsquo;t be undone
            </span>
          : <Tag tone="warn">Can&rsquo;t be undone</Tag>}
        {question.reversible.why && <span className="sr-only">: {question.reversible.why}</span>}
      </span>
    </HostTitle>
  );
  // With a Stakes line, "Can't be undone" ends it; otherwise it stays in the eyebrow.
  const irreversibleInStakes = ridesOn && !!question.stakes;
  const describedBy = [question.stakes ? stakesId : null, change?.where ? whereId : null, context ? contextId : null, question.kind === 'text' && question.suggestedText && !answered ? suggestId : null, ended ? endedId : null]
    .filter(Boolean)
    .join(' ') || undefined;

  // A text question's recommended answer: shown above the field with the
  // same Recommended tag a choice carries; the footer's Accept recommended
  // fills it in. (A pick question's is a row of its own, below.)
  const suggestedLine = question.kind === 'text' && question.suggestedText && !answered && (
    <div id={suggestId} className="mt-2 text-[12.5px] text-muted-foreground" data-question-suggested="">
      <Tag tone="rec">Recommended</Tag> {inline(question.suggestedText)}
    </div>
  );

  if (compactPick !== null && compact) {
    return (
      <fieldset
        ref={cardRef}
        className="question-block @container/qcard relative my-5 min-w-0 rounded-[10px] border border-border/85 bg-[color-mix(in_oklab,var(--background)_35%,var(--card))] px-3.5 pb-3 pt-3"
        data-block-id={blockId}
        data-block-type="directive"
        data-directive-kind={question.directiveKind}
        data-question-key={question.key}
        data-question-status={status}
        data-question-compact=""
        aria-labelledby={promptId}
        {...sourceLineAttrs(sourceBlock)}
      >
        {/* The full card's eyebrow row height, so the prompt stays put when it opens. */}
        <p className={cx('annotation-exclude m-0 mb-1.5 flex h-[18px] select-none items-center', compact.eyebrow ? COMPACT_EYEBROW : EYEBROW)} data-pinpoint-ignore="">{compact.eyebrow ?? eyebrow}</p>
        <p id={promptId} className="m-0 text-[15px] font-semibold leading-[1.45] text-foreground" dir="auto" data-question-part="prompt">
          {inline(question.prompt)}
        </p>
        {renderBelowPrompt?.(indexed)}
        <div className="annotation-exclude select-none mt-3 flex flex-wrap items-center gap-1.5 pointer-coarse:gap-y-5" data-pinpoint-ignore="">
          <button
            type="button"
            onClick={() => { setExpanded(true); acceptRecommended(); }}
            className={cx(FOOT_BUTTON, FOOT_FIT, 'rounded-md bg-primary px-2.5 py-[3px] text-[12.5px] font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary')}
            data-question-compact-accept=""
          >
            {compact.accept ? compact.accept(inline(compactPick)) : 'Accept recommended'}
          </button>
          <button
            type="button"
            onClick={() => { focusFirstChoiceRef.current = true; setExpanded(true); }}
            className={cx(FOOT_BUTTON, FOOT_FIT, 'rounded-md border border-border px-2.5 py-[3px] text-[12.5px] font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary')}
            data-question-compact-expand=""
          >
            {compact.expand}
          </button>
        </div>
      </fieldset>
    );
  }

  // A settled choice keeps its word: a check alone would read as the person's answer.
  const statusMark = !ledger ? undefined : hostStatus ? hostStatus.mark : status === 'settled' ? undefined : status;
  const statusNode = statusTag !== 'none' && !cardState && (statusMark
    ? <QuestionStatusIcon mark={statusMark} label={hostStatus?.label ?? statusMark[0]!.toUpperCase() + statusMark.slice(1)} />
    : hostStatus
    ? <Tag tone={hostStatus.tone ?? 'open'}>{hostStatus.label}</Tag>
    : <>
        {status === 'answered' && <Tag tone="ok"><CheckGlyph />Answered</Tag>}
        {status === 'settled' && <Tag tone="ok"><CheckGlyph />Settled</Tag>}
        {status === 'skipped' && <Tag tone="skip">Skipped</Tag>}
        {status === 'open' && <Tag tone="open">Open</Tag>}
      </>);
  // Each prompt keeps its own direction, independent of the card's frame.
  const promptNode = (
    <p id={promptId} className="m-0 text-[15px] font-semibold leading-[1.45] text-foreground" dir="auto" data-question-part="prompt">
      {inline(question.prompt)}
    </p>
  );
  const showEyebrow = !ledger || total > 1 || question.kind === 'multi' || compact?.eyebrow
    || question.decision || decisionCapable || (irreversibleTag && !irreversibleInStakes);

  return (
    <fieldset
      ref={cardRef}
      data-question-layout={layout}
      className={cx(
        'question-block relative my-5 min-w-0 rounded-[10px] border px-3.5 pb-2.5 pt-3',
        // A size container: the card's own width lays out its footer (FOOT_BUTTON).
        '@container/qcard',
        // Native radios/checkboxes follow the theme's mode. ThemeProvider marks
        // light mode with `.light` on the root; a host without theme classes
        // keeps the page's own color-scheme.
        '[:root[class*=theme-]:not(.light)_&]:[color-scheme:dark]',
        'bg-[color-mix(in_oklab,var(--background)_35%,var(--card))]',
        answered && !ended ? 'border-primary/45' : 'border-border/85',
      )}
      data-block-id={blockId}
      data-block-type="directive"
      data-directive-kind={question.directiveKind}
      data-question-key={question.key}
      data-question-status={status}
      data-question-ended={ended ? '' : undefined}
      data-question-folded={folded ? '' : undefined}
      data-question-answered={cardState?.answered ? '' : undefined}
      onClick={folded ? (event) => {
        if ((event.target as Element).closest('a, button, mark') || !window.getSelection()?.isCollapsed) return;
        setUnfolded(true);
      } : undefined}
      onFocus={acceptBehavior?.asideWhileTyping ? (event) => setTyping(isTypingField(event.target)) : undefined}
      onBlur={acceptBehavior?.asideWhileTyping ? (event) => setTyping(isTypingField(event.relatedTarget) && !!cardRef.current?.contains(event.relatedTarget as Node)) : undefined}
      // Files pasted or dropped into the card's fields go with this answer, not to any box around the card.
      onPaste={takesFiles ? (event) => { if (isTypingField(event.target) && filesTake.current?.paste(event)) event.stopPropagation(); } : undefined}
      // A drop on one of those fields too; anywhere else on the card stays the host's (the Inbox: its pane-wide drop to the reply).
      onDragOver={takesFiles ? (event) => { if (filesTake.current && isTypingField(event.target) && event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.stopPropagation(); } } : undefined}
      onDrop={takesFiles ? (event) => { if (!isTypingField(event.target) || event.dataTransfer.files.length === 0 || !filesTake.current) return; event.preventDefault(); event.stopPropagation(); filesTake.current.drop(event.dataTransfer.files); } : undefined}
      aria-labelledby={promptId}
      aria-describedby={describedBy}
      data-question-decision={question.decision ? 'recorded' : question.decisionOnAnswer ? 'on-answer' : undefined}
      data-question-decision-recording={recordingAttr}
      {...sourceLineAttrs(sourceBlock)}
    >
      {cardState && (
        <div className="annotation-exclude select-none" data-pinpoint-ignore="" data-question-status-line="">
          <span data-question-status-word="">{cardState.word}</span>
          {cardState.time && <span data-question-status-time="">{cardState.time}</span>}
        </div>
      )}
      {closed && (
        <button
          ref={foldRef}
          type="button"
          className="annotation-exclude select-none"
          aria-expanded={!folded}
          aria-label={folded ? 'Show the whole question' : 'Show only the answer'}
          onClick={() => setUnfolded(folded)}
          data-pinpoint-ignore=""
          data-question-fold=""
        >
          <PlanIcon name="chevR" />
        </button>
      )}
      {showEyebrow && <div className="annotation-exclude select-none mb-1.5 flex items-center gap-2" data-pinpoint-ignore="" data-question-eyebrow={layout === 'ledger' ? '' : undefined}>
        {hostEyebrow
          ? <span className={COMPACT_EYEBROW}>{hostEyebrow}</span>
          : <span className={EYEBROW}>{eyebrow}</span>}
        <span className="ml-auto inline-flex items-center gap-1">
          {question.decision && <><Tag tone="rec"><DiamondGlyph />Decision</Tag>{' '}</>}
          {decisionCapable && (decisionOpenable ? (
            // Two targets in one tag: the diamond switches recording, the
            // words open the host's decision card. Siblings, never nested.
            // Target size (WCAG 2.5.8) without changing the drawn tag: the
            // diamond's invisible `before:` box reaches 6 px past it on every
            // side (24 px wide, about 30 px tall), and the words, positioned
            // and later in the tree, paint over its right-hand part, so a
            // click on the words is always the words. The words (110 px wide)
            // meet the spacing exception: nothing else to click within 12 px
            // of their centre line.
            <><span
              className="annotation-exclude select-none inline-flex h-[18px] items-stretch whitespace-nowrap rounded border border-transparent text-[10.5px] font-semibold leading-4 tracking-[0.03em] bg-primary/15 text-primary"
              style={recordingOn ? undefined : DECISION_OFF_STYLE}
              data-pinpoint-ignore=""
              data-question-decision-tag=""
            >{decisionToggleable ? (
              <HostTitle title="Record as a decision"><button
                type="button"
                aria-pressed={recordingOn}
                aria-label="Record as a decision"
                onClick={() => onToggleDecisionRecording!(question.key, !recordingOn)}
                className="relative inline-flex cursor-pointer items-center rounded pl-1.5 pr-0.5 before:absolute before:-inset-1.5 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                data-question-decision-toggle=""
              ><DiamondGlyph /></button></HostTitle>
            ) : (
              <span className="inline-flex items-center pl-1.5 pr-0.5"><DiamondGlyph /></span>
            )}<button
              type="button"
              aria-haspopup="dialog"
              onClick={(event) => onOpenDecision!(question.key, event.currentTarget)}
              className="relative cursor-pointer rounded pl-0.5 pr-1.5 hover:underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              data-question-decision-open=""
            >Records a decision</button></span>{' '}</>
          ) : decisionToggleable ? (
            // Focus shows as a ring, not an outline: the dotted outline is
            // what draws the off state.
            <><button
              type="button"
              aria-pressed={recordingOn}
              onClick={() => onToggleDecisionRecording!(question.key, !recordingOn)}
              className={cx(PILL, 'cursor-pointer border-transparent bg-primary/15 text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary')}
              style={recordingOn ? undefined : DECISION_OFF_STYLE}
              data-pinpoint-ignore=""
              data-question-decision-toggle=""
            ><DiamondGlyph />Records a decision</button>{' '}</>
          ) : recordingOn ? (
            <><Tag tone="rec"><DiamondGlyph />Records a decision</Tag>{' '}</>
          ) : (
            <><Tag tone="rec" style={DECISION_OFF_STYLE}><DiamondGlyph />Records a decision</Tag>{' '}</>
          ))}
          {irreversibleTag && !irreversibleInStakes && <>{irreversibleTag}{' '}</>}
          {!ledger && statusNode}
        </span>
      </div>}

      {ledger ? (
        <div className="flex items-start justify-between gap-2" data-question-heading="">
          {promptNode}
          {statusNode}
          {headingEnd}
        </div>
      ) : promptNode}
      {folded && cardState?.said && <p className="annotation-exclude m-0" dir="auto" data-pinpoint-ignore="" data-question-said="">{cardState.said}{cardState.note && <span data-question-said-note=""> · {cardState.note}</span>}</p>}
      {/* A grouped card keeps the agent's context right under the question (the owner, 2026-12-09), then what rides on it. */}
      {grouped && contextNode}
      {ridesOn && <QuestionRidesOn flat={ledger} question={question} inline={inline} stakesId={stakesId} irreversible={irreversibleInStakes ? irreversibleTag : null} roomy={seen.length > 0} />}
      {changeHost && change?.where !== undefined && <QuestionWhere id={whereId} where={change.where} host={changeHost} place={place} source={changeSource} />}
      {/* No Shows row (its picture opens from "See it"): its reason still shows. */}
      {question.shows?.why && place && (
        <p className="m-0 mt-1 text-[12.5px] leading-[1.45] text-muted-foreground" data-question-shows-why="">{inline(question.shows.why)}</p>
      )}
      {renderBelowPrompt?.(indexed)}
      {ended && <p id={endedId} className="m-0 mt-1.5 select-text text-[13px] leading-[1.45] text-foreground" data-question-ended-reason="">{ended}</p>}
      {(question.decision || (decisionCapable && recordingOn)) && (
        <div
          className="annotation-exclude mt-2 mb-0.5 flex items-center gap-2 rounded-lg bg-primary/8 px-[9px] py-1.5 text-[12.5px] leading-[18px] text-foreground [&>svg]:text-primary"
          data-pinpoint-ignore=""
          data-question-decision-row=""
        >
          <DiamondGlyph />
          {question.decision ? (
            <span className="min-w-0">
              <span className="select-none text-muted-foreground">Decision: </span>
              <a
                href={question.decision.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline underline-offset-2 hover:text-primary/80"
              >
                {/* Plain text: inline markdown here could nest an autolink in the link. */}
                {question.decision.statement}
              </a>
            </span>
          ) : (
            <span className="select-none">Answering this records a decision</span>
          )}
        </div>
      )}
      {!grouped && contextNode}
      {/* The Where is the first thing under the prompt; the places' Now and After follow the context that explains them. */}
      {changeHost && change && <QuestionChangeGroups question={question} host={changeHost} place={place} source={change.where === undefined ? changeSource : undefined} />}

      {question.kind === 'text' ? (
        <>
          {suggestedLine}
          <div className="relative mt-2.5">
          {/* Ended: the words kept are text to select and copy, not a field. */}
          {ended ? !!answer?.text && (
            <p className="annotation-exclude m-0 select-text whitespace-pre-wrap break-words text-[13.5px] leading-normal text-foreground" dir="auto" data-question-kept-words="">{answer.text}</p>
          ) : (
          <textarea
            ref={textRef}
            className={cx(
              // annotation-exclude: typed text is not document text, so a
              // text-search restore of another annotation never lands in it.
              QUESTION_FIELD, 'annotation-exclude min-h-[74px] resize-y disabled:cursor-default', readOnly && (answer?.text ? 'field-sizing-content min-h-0! resize-none! border-transparent! bg-transparent! px-0! py-0!' : 'hidden'),
              skipped && 'opacity-55',
            )}
            aria-labelledby={promptId}
            dir="auto"
            placeholder={readOnly ? '' : 'Type your answer…'}
            value={answer?.text ?? ''}
            onChange={(e) => setText(e.target.value)}
            disabled={readOnly}
          />
          )}
          {OtherTools && !readOnly && <OtherTools key={`${question.key}:${otherRevision}`} textareaRef={textRef} onBusyChange={setAnswerBusy} />}
          </div>
        </>
      ) : (
        <>
          {grouped && (ledger
            ? <div className={ridesOn && !showTiles ? 'mt-2.5' : 'mt-3.5 pb-1'} aria-hidden="true" data-question-divider={showTiles ? 'tiles' : ''} />
            : <div className="mt-3.5"><QuestionGroupCaption part="options">Your options</QuestionGroupCaption></div>)}
          <TrayIf on={hasAfterChoices} after={afterChoices}>
          <div
            className={cx(hasAfterChoices ? 'grid gap-0.5' : grouped ? 'mt-1 grid gap-0.5' : 'mt-2.5 grid gap-0.5', skipped && 'opacity-55')}
            data-question-rows={ledger && !showTiles ? '' : undefined}
            role={choicesRole}
            aria-labelledby={promptId}
            // On the choices, not the card: a locked card's foot (the Inbox's Undo of a skip) still takes a press.
            aria-disabled={readOnly || undefined}
          >
            {showTiles ? (
              <QuestionPictureTiles
                // A fresh grid when the card ends: Chromium left the locked tiles without a layout box (0 px) when they ended live.
                key={ended ? 'ended' : 'live'}
                choices={question.choices}
                urls={question.choices.map((_c, index) => {
                  const url = pictures[index];
                  return url !== null && url !== undefined && !failedPictures.has(url) ? url : null;
                })}
                selected={selected}
                inputType={inputType}
                name={groupName}
                readOnly={readOnly}
                onPick={pick}
                onZoom={
                  onZoomChoice
                    ? (url, alt, index) => (paired ? openStep(index, -1) : onZoomChoice(question.key, index, url, alt))
                    : onImageClick
                }
                onView={onViewChoice ? (url, alt, index) => onViewChoice(question.key, index, url, alt) : undefined}
                onPictureError={markPictureFailed}
                heldTitle={pictureHeldTitle}
                renderText={inline}
                labelProps={(label) => ({ onPointerDown: onRowPointerDown, onClickCapture: (event) => onRowClick(event, label) })}
                pictureBadge={pictureBadge}
                // Asked by the picture's own URL, loaded or not: a picture that fails keeps the set's layout.
                pictureSize={pictureSize ? (index) => (pictures[index] ? pictureSize(pictures[index]!) : null) : undefined}
                {...(choiceChanges?.some(Boolean)
                  ? {
                    inputProps: (label: string) => {
                      const index = question.choices.findIndex((c) => c.label === label);
                      return choiceChanges[index] ? { 'aria-describedby': choiceChangeId(index) } : {};
                    },
                    renderBelow: (_choice: unknown, index: number) => choiceChange(index, 'tile'),
                  }
                  : {})}
              />
            ) : (
              question.choices.map((choice, choiceIndex) => {
                const checked = selected.includes(choice.label);
                const hasChange = !!choiceChanges?.[choiceIndex];
                // A choice with a change of its own: the row and its change take the tint (hover, picked) as one.
                const tint = cx('rounded-[7px] transition-colors', !readOnly && 'hover:bg-muted/45', checked && 'bg-primary/12 hover:bg-primary/12');
                const row = (
                  <label
                    key={choice.label}
                    className={hasChange
                      ? cx('flex items-start gap-2.5 rounded-[7px] px-[9px] py-1.5', readOnly ? 'cursor-default' : 'cursor-pointer')
                      : cx(
                        'flex items-start gap-2.5 rounded-[7px] px-[9px] py-1.5 transition-colors',
                        readOnly ? 'cursor-default' : 'cursor-pointer hover:bg-muted/45',
                        checked && 'bg-primary/12 hover:bg-primary/12',
                      )}
                    data-question-option=""
                    onPointerDown={onRowPointerDown}
                    onClickCapture={(event) => onRowClick(event, choice.label)}
                  >
                    <input
                      type={inputType}
                      name={groupName}
                      checked={checked}
                      onChange={(e) => pick(choice.label, e.target.checked)}
                      className="mt-[3px] h-[15px] w-[15px] shrink-0 cursor-pointer accent-primary disabled:cursor-default"
                      data-question-control=""
                      disabled={readOnly}
                      aria-describedby={[hasChange ? choiceChangeId(choiceIndex) : null, describedByWhy(choice.label)].filter(Boolean).join(' ') || undefined}
                    />
                    <span className="min-w-0 flex-1 select-text text-[13.5px] leading-[1.45] text-foreground" dir="auto" data-question-part="choice">
                      <span className="font-[550]">{inline(choice.label)}</span>
                      {choice.image && pictureChoices && pictureHeldTitle(choice.image.src) !== null && <> {heldPlaceholder(choice.image.src, choice.image.alt === choice.label ? '' : choice.image.alt, choice.label)}</>}
                      {choice.description && (
                        <span className="text-muted-foreground" data-question-description={ledger ? '' : undefined}>
                          {ledger ? <span> — </span> : ' — '}{inline(choice.description)}
                        </span>
                      )}
                      {choice.recommended && choiceTag}
                    </span>
                  </label>
                );
                // A choice's own change (its version, its pictures, or today's words): under its row, outside its label.
                const drawn = hasChange ? (
                  <div key={choice.label} className={tint} data-question-option-with-change="" data-question-option-checked={checked ? '' : undefined} onPointerDown={onRowPointerDown}>
                    {row}
                    {choiceChange(choiceIndex, 'row')}
                  </div>
                ) : row;
                // The agent's reasoning stays under the recommended row whichever row is picked.
                return reasoning && choice.label === reasoningUnder ? <React.Fragment key={choice.label}>{drawn}{reasoning}</React.Fragment> : drawn;
              })
            )}
            {suggestionRow && (
              // The agent's recommended answer that is none of its choices:
              // drawn exactly as a choice (the same control, row and tag), so
              // the card reads as one list of answers.
              <label
                className={cx(
                  'flex items-start gap-2.5 rounded-[7px] px-[9px] py-1.5 transition-colors',
                  readOnly ? 'cursor-default' : 'cursor-pointer hover:bg-muted/45',
                  suggestionPicked && 'bg-primary/12 hover:bg-primary/12',
                )}
                data-question-option=""
                data-question-suggested=""
                onPointerDown={onRowPointerDown}
                onClickCapture={(event) => onRowClick(event, SUGGESTION_ROW)}
              >
                <input
                  type={inputType}
                  name={groupName}
                  checked={suggestionPicked}
                  onChange={(e) => pickSuggestion(e.target.checked)}
                  className="mt-[3px] h-[15px] w-[15px] shrink-0 cursor-pointer accent-primary disabled:cursor-default"
                  data-question-control=""
                  disabled={readOnly}
                  aria-describedby={describedByWhy(SUGGESTION_ROW) ?? undefined}
                />
                <span className="min-w-0 flex-1 select-text text-[13.5px] leading-[1.45] text-foreground" dir="auto" data-question-part="choice">
                  <span className="font-[550]">{inline(question.suggestedText!)}</span>
                  {choiceTag}
                </span>
              </label>
            )}
            {suggestionRow && reasoningUnder === SUGGESTION_ROW && reasoning}
            {/* A read-only card with no Other answer has nothing to show there (it drew a bare "+"). */}
            {(!readOnly || otherOn) && (
              <div className="flex items-center gap-2.5 rounded-[7px] px-[9px] py-[5px]">
                <span
                  aria-hidden="true"
                  data-question-control=""
                  className={cx(
                    'annotation-exclude select-none grid h-[15px] w-[15px] shrink-0 place-items-center border-[1.5px] text-[11px] leading-none',
                    question.kind === 'multi' ? 'rounded-[3px]' : 'rounded-full',
                    otherOn ? 'border-solid border-primary bg-primary text-primary-foreground' : 'border-dashed border-border text-muted-foreground',
                  )}
                  // Several lines: the mark stays beside the first, where one line centres it.
                  style={otherGlyphTop === null ? undefined : { alignSelf: 'flex-start', marginTop: otherGlyphTop }}
                >
                  {otherOn ? <CheckGlyph /> : '+'}
                </span>
                {/* One line tall, as the one-line field it replaced; it grows with its lines (wrapped or typed:
                    Enter makes a new line, as in the note) up to a cap, then scrolls. A read-only card shows it whole. */}
                {/* The host's tools (the Inbox's mic) draw inside this box, as in the note's and the free text's: over the field's right edge, and below it. */}
                <div className="relative flex min-w-0 flex-1 flex-col">
                <textarea
                  ref={otherRef}
                  rows={1}
                  value={other}
                  onChange={(e) => setOther(e.target.value)}
                  onFocus={() => {
                    // A stored answer that reads as the row stays the row
                    // while the reviewer types here (typing replaces it).
                    if (otherBy === null && suggestionPicked) setOtherBy('row');
                    setOtherFocused(true);
                  }}
                  onBlur={() => setOtherFocused(false)}
                  disabled={readOnly}
                  dir="auto"
                  placeholder={readOnly ? '' : 'Other…'}
                  aria-label={number > 0 ? `Other answer to question ${number}` : 'Other answer'}
                  data-question-other=""
                  className={cx(
                    'annotation-exclude w-full min-w-0 resize-none overflow-hidden break-words border-0 border-b border-transparent bg-transparent py-[3px] text-[13.5px] text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-ring',
                    !readOnly && 'max-h-48',
                  )}
                />
                {OtherTools && !readOnly && <OtherTools key={`${question.key}:${otherRevision}`} textareaRef={otherRef} onBusyChange={setAnswerBusy} />}
                </div>
              </div>
            )}
          </div>
          </TrayIf>
        </>
      )}

      {/* No one recommended text row to hang it under (picture tiles, a text question, several or no
          recommendations): Why stays under the choices, naming what it explains. */}
      {/* On a grouped card it is the same bulb line as under a row, its words naming the choice. */}
      {question.why && reasoningUnder === null && (grouped ? (
        <div className="mt-2"><QuestionWhyLine why={question.why} inline={inline} label={whyLabel} /></div>
      ) : (
        // The reason's own words set the direction: the "Why" label has a `dir` of its own, which keeps it out.
        <p className="m-0 mt-2 text-[12.5px] leading-[1.45] text-muted-foreground" dir="auto" data-question-part="why">
          <span className="font-semibold text-foreground/85" dir="auto">{whyLabel}</span>{' '}
          {inline(question.why)}
        </p>
      ))}

      {assumptions && reasoningUnder === null && <div className="mt-1.5">{assumptions}</div>}

      {question.kind !== 'text' && question.scenarios && <QuestionScenarios table={question.scenarios} picked={selected} inline={inline} />}

      {/* Trade-offs (option lines, approval "inbox-question-tradeoffs"): one quiet line under Why that opens into a
          table, one row per option with its Pros and Cons side by side (stacked in a narrow card). No Recommended
          tag here: the option above carries it. Drawn only when a choice has Pros or Cons, which only a host that
          reads option lines (`questionOptionLines`) parses: every other card is unchanged. */}
      {question.kind !== 'text' && question.choices.some((c) => c.pros?.length || c.cons?.length) && (
        <div className="annotation-exclude" data-pinpoint-ignore="" data-question-part="tradeoffs">
          <button
            type="button"
            className="group -ml-1.5 mt-1.5 inline-flex items-center gap-1 rounded-lg border-0 bg-transparent px-1.5 py-[3px] text-[12.5px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
            aria-expanded={tradeoffsOpen}
            aria-controls={tradeoffsId}
            onClick={() => setTradeoffsOpen((open) => !open)}
            data-question-tradeoffs-toggle=""
            data-fold-row=""
          >
            Trade-offs
            <FoldChev open={tradeoffsOpen} />
          </button>
          <div
            id={tradeoffsId}
            hidden={!tradeoffsOpen}
            role="table"
            aria-label="Trade-offs"
            className="mb-0.5 mt-1 grid gap-2.5 text-[12.5px] leading-[1.45] @min-[600px]/qcard:gap-2"
            data-question-tradeoffs=""
          >
            <div role="row" className="hidden text-[12px] font-semibold text-foreground/85 @min-[600px]/qcard:grid @min-[600px]/qcard:grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,1fr)] @min-[600px]/qcard:gap-x-[18px]">
              <span role="columnheader"><span className="sr-only">Option</span></span>
              <span role="columnheader">Pros</span>
              <span role="columnheader">Cons</span>
            </div>
            {question.choices.map((c, i) => (
              <div
                key={`${i}:${c.label}`}
                role="row"
                className="grid grid-cols-[minmax(0,1fr)] gap-y-0.5 @min-[600px]/qcard:grid-cols-[minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,1fr)] @min-[600px]/qcard:gap-x-[18px]"
                data-question-tradeoffs-row=""
              >
                <span role="rowheader" className="min-w-0 break-words text-[13px] font-[550] text-foreground">{inline(c.label)}</span>
                {(['pros', 'cons'] as const).map((side) => (
                  <span
                    key={side}
                    role="cell"
                    className="grid min-w-0 grid-cols-[38px_minmax(0,1fr)] gap-2 text-muted-foreground @min-[600px]/qcard:block"
                  >
                    <b className="font-semibold text-foreground/85 @min-[600px]/qcard:sr-only">{side === 'pros' ? 'Pros' : 'Cons'}</b>
                    <span className="min-w-0 break-words">
                      {c[side]?.length ? inline(c[side]!.join('; ')) : <span aria-label="none">-</span>}
                    </span>
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* "Based on" only with something to look at or a Details fold; otherwise nothing at the bottom. */}
      {grouped && (belowLooks?.length || heldChip || heldWhyOnly || question.details) && (
        <QuestionBasedOn caption={!ledger || !!belowLooks?.length || !!heldChip || !!heldWhyOnly}>
          {!!belowLooks?.length && (
            <QuestionLooks looks={basedOnLooks!} skip={skip} pictureSrc={(src) => { const url = pictureSrc(src); return url && !failedPictures.has(url) ? url : null; }} onImageClick={openShown} renderLink={inline} />
          )}
          {heldChip && (
            // One held picture: the host's placeholder, as the Shows chip has always drawn it.
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px]" data-question-shows="">
              <span className="annotation-exclude select-none text-muted-foreground" data-pinpoint-ignore="">Shows</span>
              {showsHeld}
              {question.shows?.why && <span className="min-w-0 text-muted-foreground" data-question-shows-why="">{inline(question.shows.why)}</span>}
            </div>
          )}
          {heldWhyOnly && <p className="m-0 mt-1 text-[12.5px] leading-[1.45] text-muted-foreground" data-question-shows-why="">{inline(question.shows!.why!)}</p>}
          {question.details && <QuestionDetailsFold details={question.details} renderBody={(markdown) => (
            <QuestionContext id={`${contextId}-details`} markdown={markdown} imageBaseDir={imageBaseDir} onImageClick={onImageClick} onOpenLinkedDoc={onOpenLinkedDoc} onOpenCodeFile={onOpenCodeFile} onNavigateAnchor={onNavigateAnchor} githubRepo={githubRepo} repoHost={repoHost} />
          )} />}
        </QuestionBasedOn>
      )}

      {noteOpen && (!readOnly || !!answer?.note?.trim()) && (
        <div className="mt-2">
          <p id={noteLabelId} data-question-note-label="" className="annotation-exclude select-none mb-1 ml-0.5 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-muted-foreground">
            Note
          </p>
          <div className="relative">
          <textarea
            ref={noteRef}
            className={cx(QUESTION_FIELD, 'annotation-exclude min-h-[54px] resize-y')}
            aria-labelledby={noteLabelId}
            dir="auto"
            placeholder="Context for the agent…"
            value={answer?.note ?? ''}
            onChange={(e) => setNote(e.target.value)}
            disabled={readOnly}
          />
          {OtherTools && !readOnly && <OtherTools textareaRef={noteRef} onBusyChange={setNoteBusy} />}
          </div>
        </div>
      )}

      {footAbove}
      {(!readOnly || hasHostFooter || footStart !== null) && (
        <div
          className="annotation-exclude select-none mt-2 flex flex-wrap items-center gap-1 pointer-coarse:gap-y-5 border-t border-border/55 pt-1.5"
          data-pinpoint-ignore="" data-question-foot=""
        >
          {!readOnly && (
            <button
              type="button"
              onClick={toggleNote}
              aria-expanded={noteOpen}
              className={cx(
                FOOT_BUTTON,
                'rounded-[5px] px-[7px] py-[3px] text-xs hover:bg-muted hover:text-foreground',
                noteOpen ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {noteOpen ? 'Hide note' : 'Add note'}
            </button>
          )}
          {/* Skip is a live-mode draft state; an explicit save never writes it. */}
          {!readOnly && !saveMode && (
            <button
              type="button"
              onClick={toggleSkip}
              aria-pressed={skipped}
              className={cx(
                FOOT_BUTTON,
                'rounded-[5px] px-[7px] py-[3px] text-xs hover:bg-muted hover:text-foreground',
                skipped ? 'text-foreground' : 'text-muted-foreground',
              )}
            >
              {skipped ? 'Unskip' : 'Skip'}
            </button>
          )}
          {footStart}
          {/* Plannotator's own footer (no host actions, no save bar) keeps the
              Accept button as the one right-aligned item. */}
          {!hasHostFooter && !dirty ? (
            showAccept && (
              <button
                type="button" data-question-accept=""
                onClick={acceptRecommended}
                className={cx(FOOT_BUTTON, FOOT_FIT, FOOT_OWN_ROW, 'ml-auto rtl:ml-0 rtl:mr-auto rounded-md border border-primary/45 bg-primary/10 px-2.5 py-[3px] text-[12.5px] font-medium text-primary hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary')}
              >
                Accept recommended
              </button>
            )
          ) : (
            <div className={cx(FOOT_OWN_ROW, 'ml-auto rtl:ml-0 rtl:mr-auto flex min-w-0 flex-wrap items-center justify-end gap-1')}>
              {showAccept && (
                <button
                  type="button" data-question-accept=""
                  onClick={acceptRecommended}
                  className={cx(FOOT_BUTTON, FOOT_FIT, 'rounded-md border border-primary/45 bg-primary/10 px-2.5 py-[3px] text-[12.5px] font-medium text-primary hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary')}
                >
                  Accept recommended
                </button>
              )}
              {hasHostFooter && <span className="inline-flex items-center gap-1" data-question-host-footer="">{hostFooter}</span>}
              {dirty && (
                <>
                  <button
                    type="button"
                    onClick={cancel}
                    disabled={saving}
                    className={cx(FOOT_BUTTON, FOOT_FIT, 'rounded-[5px] px-[7px] py-[3px] text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60')}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={save}
                    disabled={saving || answerBusy || noteBusy}
                    aria-busy={saving || undefined}
                    className={cx(FOOT_BUTTON, FOOT_FIT, 'rounded-md bg-primary px-2.5 py-[3px] text-[12.5px] font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60')}
                  >
                    {(typeof saveLabel === 'function' ? saveLabel(question) : saveLabel) || 'Save answer'}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {footBelow}
      {/* Last in the card: a file added while typing moves nothing of the card the person is using. */}
      {/* Kept through a Skip, so the host stops that answer's uploads rather than handing them on. */}
      {AnswerFiles && (takesFiles || !!answer?.images?.length || !!answer?.skipped) && (
        <AnswerFiles
          questionKey={question.key}
          files={answer?.images ?? []}
          add={takesFiles ? addFile : null}
          remove={takesFiles ? removeFile : null}
          take={filesTake}
        />
      )}
    </fieldset>
  );
};

/** One choice a picture tile draws (a parsed question's choice, or the Inbox wire's). */
export interface QuestionPictureTileChoice {
  label: string;
  description?: string | null;
  recommended?: boolean;
  image?: { alt: string; src: string } | null;
}

export interface QuestionPictureTilesProps {
  choices: readonly QuestionPictureTileChoice[];
  /** The URL each choice's picture loads from, in choice order; null (no picture shown) draws its alt text. */
  urls: readonly (string | null)[];
  selected: readonly string[];
  inputType: 'radio' | 'checkbox';
  /** The radio group's name. */
  name: string;
  readOnly?: boolean;
  /** The tile's radio or checkbox changed (the picture and the label pick through it). */
  onPick: (label: string, checked: boolean) => void;
  /** The separate zoom button (absent: no zoom button). Never picks. `index`: the choice's place in `choices`. */
  onZoom?: (url: string, alt: string, index: number) => void;
  /** A second way to open the picture, shown on the tile's hover beside the zoom (absent: none). Never picks. */
  onView?: (url: string, alt: string, index: number) => void;
  onPictureError?: (url: string) => void;
  /** The host's reason a picture is held (its image resolver's `unavailable` title). */
  heldTitle?: (src: string) => string | null;
  /** How a label or description is drawn (the card's inline markdown). */
  renderText: (text: string) => React.ReactNode;
  /** A host's own props on each tile's label (the card's drag guard). */
  labelProps?: (label: string) => React.LabelHTMLAttributes<HTMLLabelElement>;
  /** A host's own props on each tile's input (decision mode answers on a click, or Enter). */
  inputProps?: (label: string) => React.InputHTMLAttributes<HTMLInputElement>;
  /** What sits under a choice's words (default: its Recommended tag). */
  renderBadges?: (choice: QuestionPictureTileChoice, index: number) => React.ReactNode;
  /** What a tile draws under its label, outside it (the card: a choice's own version); null or absent draws nothing. */
  renderBelow?: (choice: QuestionPictureTileChoice, index: number) => React.ReactNode;
  /** A small label over a tile's picture, top left (the card's `pictureBadge`); null or absent draws none. */
  pictureBadge?: (choice: { label: string; image: { alt: string; src: string } }) => string | null;
  /** Each choice's picture size in pixels by its place in `choices`, when the host knows it before the picture loads
   *  (the card's `pictureSize`). Asked whether or not the picture loaded, so one that fails leaves the layout as it was. */
  pictureSize?: (index: number) => QuestionPictureSize | null;
}

/**
 * Picture choices as tiles (approval "inbox-decision-mode", agent contract
 * lines): each tile is a native `<label>` holding the picture and a real radio
 * or checkbox, so the picture, the label and the keyboard pick; a separate
 * zoom button, outside the label, opens the picture and never picks. The
 * question card draws these, and so does the Inbox's decision mode (its own
 * size through `[data-question-tile*]` hooks), so the two never drift.
 */
export const QuestionPictureTiles: React.FC<QuestionPictureTilesProps> = ({
  choices,
  urls,
  selected,
  inputType,
  name,
  readOnly = false,
  onPick,
  onZoom,
  onView,
  onPictureError,
  heldTitle,
  renderText,
  labelProps,
  inputProps,
  renderBadges,
  renderBelow,
  pictureBadge,
  pictureSize,
}) => {
  // Known before any picture loads, so a host's layout (inbox.css) never moves once they do.
  // A picture that fails to load keeps its recorded size and shape (the failed box draws none of it), so the set's
  // shape, and with it the layout, stays as it was.
  const sizes = choices.map((choice, index) => (choice.image ? readQuestionPictureSize(pictureSize?.(index)) : null));
  const shapes: (QuestionPictureShape | null)[] = sizes.map((size) => (size ? questionPictureShape(size) : null));
  const pictured = choices.flatMap((choice, index) => (choice.image ? [shapes[index] ?? null] : []));
  return (
    <div
      className="mb-1 grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2"
      data-question-tiles=""
      data-question-tiles-count={choices.length}
      data-question-tiles-shape={questionPicturesShape(pictured)}
      data-question-tiles-words={questionChoiceWords(choices)}
      data-question-tiles-bare={choices.some((choice) => !choice.image) ? '' : undefined}
    >
      {choices.map((choice, index) => {
        const checked = selected.includes(choice.label);
        const shown = urls[index] ?? null;
        const size = sizes[index];
        // The alt text names the picture; one that only repeats the label is decorative.
        const alt = choice.image ? (choice.image.alt || choice.label) : '';
        const decorative = !!choice.image && alt.trim() === choice.label.trim();
        const host = labelProps?.(choice.label);
        const input = inputProps?.(choice.label);
        const held = choice.image && !shown ? (heldTitle?.(choice.image.src) ?? null) : null;
        return (
          <div
            key={choice.label}
            className={cx(
              'group/tile relative flex min-w-0 flex-col overflow-hidden rounded-[9px] border transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary',
              checked ? 'border-primary/70 bg-primary/10' : 'border-border/80 bg-background/40',
              !readOnly && !checked && 'hover:border-foreground/30',
            )}
            data-question-tile=""
            data-question-tile-checked={checked ? '' : undefined}
            data-question-tile-recommended={choice.recommended ? '' : undefined}
            data-question-tile-shape={shapes[index] ?? undefined}
            data-question-tile-no-picture={choice.image ? undefined : ''}
          >
            <label
              {...host}
              className={cx('flex min-w-0 flex-1 flex-col', readOnly ? 'cursor-default' : 'cursor-pointer')}
              data-question-option=""
            >
              {choice.image && (
                <span
                  className="annotation-exclude select-none block aspect-[4/3] w-full overflow-hidden border-b border-border/60 bg-muted/35"
                  // Inline, not a utility class: the badge's position needs it, and no new class reaches the guides.show viewer's CSS.
                  // The size rides custom properties, which draw nothing unless a host's CSS reads them.
                  style={
                    size
                      ? ({ position: 'relative', '--question-picture-ratio': `${size.width} / ${size.height}`, '--question-picture-width': `${size.width}px` } as React.CSSProperties)
                      : { position: 'relative' }
                  }
                  data-pinpoint-ignore=""
                  data-question-tile-picture=""
                >
                  {(() => {
                    const badge = pictureBadge?.({ label: choice.label, image: choice.image });
                    return badge ? (
                      <span style={PICTURE_BADGE_STYLE} data-question-picture-badge="">
                        {badge}
                      </span>
                    ) : null;
                  })()}
                  {shown ? (
                    <img
                      src={shown}
                      alt={decorative ? '' : alt}
                      draggable={false}
                      loading="lazy"
                      className="h-full w-full object-contain"
                      data-question-picture=""
                      data-zoomable=""
                      data-image-src={choice.image.src}
                      onError={() => onPictureError?.(shown)}
                    />
                  ) : (
                    <span
                      className="grid h-full place-items-center px-2 text-center text-xs text-muted-foreground"
                      title={held ?? undefined}
                      data-image-unavailable=""
                      // Not held by the host: the picture failed to load.
                      data-question-picture-failed={held ? undefined : ''}
                    >
                      {alt}
                    </span>
                  )}
                </span>
              )}
              <span className="flex w-full min-w-0 items-start gap-2 px-2.5 py-2" data-question-tile-caption="">
                <input
                  {...input}
                  type={inputType}
                  name={name}
                  checked={checked}
                  onChange={(e) => onPick(choice.label, e.target.checked)}
                  className="mt-[3px] h-[15px] w-[15px] shrink-0 cursor-pointer accent-primary disabled:cursor-default"
                  data-question-control=""
                  disabled={readOnly}
                />
                <span className="min-w-0 flex-1 select-text text-[13px] leading-[1.4] text-foreground" data-question-part="choice">
                  <span className="font-[550]" data-question-tile-label="">{renderText(choice.label)}</span>
                  {choice.description && (
                    <span className="block text-muted-foreground" data-question-tile-description="">{renderText(choice.description)}</span>
                  )}
                  {renderBadges
                    ? renderBadges(choice, index)
                    : choice.recommended && <span className="mt-1 block"><Tag tone="rec">Recommended</Tag></span>}
                </span>
              </span>
            </label>
            {renderBelow?.(choice, index)}
            {shown && onZoom && (
              <button
                type="button"
                onClick={(event) => {
                  // Safari does not focus a pressed button: without this the viewer, once closed, has no place to give focus back to.
                  event.currentTarget.focus({ preventScroll: true });
                  onZoom(shown, alt, index);
                }}
                aria-label={`Zoom: ${alt}`}
                className="annotation-exclude absolute right-1.5 top-1.5 grid h-7 w-7 place-items-center rounded-md bg-background/85 text-foreground shadow-sm ring-1 ring-border/70 before:absolute before:-inset-2 before:content-[''] hover:bg-background focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
                data-pinpoint-ignore=""
                data-question-zoom=""
              >
                <ZoomGlyph />
              </button>
            )}
            {shown && onView && (<HostTitle title="Open in viewer">
              <button
                type="button"
                onClick={(event) => {
                  event.currentTarget.focus({ preventScroll: true });
                  onView(shown, alt, index);
                }}
                aria-label={`Open in viewer: ${alt}`}
                className="annotation-exclude absolute right-[38px] top-1.5 grid h-7 w-7 place-items-center rounded-md bg-background/85 text-foreground opacity-0 shadow-sm ring-1 ring-border/70 transition-opacity duration-150 before:absolute before:-inset-2 before:content-[''] hover:bg-background focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary group-hover/tile:opacity-100 [@media(hover:none)]:opacity-100 motion-reduce:transition-none"
                data-pinpoint-ignore=""
                data-question-view=""
              >
                <ViewGlyph />
              </button></HostTitle>
            )}
          </div>
        );
      })}
    </div>
  );
};
