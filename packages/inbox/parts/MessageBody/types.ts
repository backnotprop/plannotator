import type { LightboxPictures } from '../../choicePictures';
/** What one message's body draws from: its message, its answers and cards, its comments, and the host's handlers. */
import type { PrototypeQuestion } from '../../prototypes';
import type { QuestionPictureSet } from '@plannotator/ui/components/blocks/QuestionChange';
import type { Annotation } from '@plannotator/ui/types';
import type { InboxNoteBlock } from '@plannotator/core/inbox-context-notes';
import type { InboxMessageWire, InboxProjectRepo, InboxQuestion } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import type { InboxAttachment, InboxAttachmentState, InboxInlineImage } from '@plannotator/core/inbox-types';
import type { JumpTarget } from '../../components/ReplacedQuestion';
import type { ActionRow } from '../../components/ReplyAnswers';
import type { SentAnswerGroup } from '../../sentReply';
import type { SentComments } from '../../thread/useSentReplies';
import type { SentRowJump } from '../../thread/sentFeedbackRows';
import type { FileRef } from '../../fileRefs';
import type { QuestionLooksHostValue } from '@plannotator/ui/components/blocks/QuestionLooks';

export interface MessageBodyProps {
  /** Draw only this question's card (decision mode, one question at a time); absent: the whole message. */
  onlyQuestion?: string;
  /** With `onlyQuestion`: text already shown above the card. What it names is not listed again under "Look at". */
  drawnAbove?: string;
  hideQuestionStatus?: boolean;
  /** The file open beside the thread (its attachment id): a question's thing to look at that is it is marked open. */
  openFile?: string | null;
  /** A host's own way to open a question's things to look at (Decision mode's viewer); absent: the thread's. */
  looksHost?: QuestionLooksHostValue;
  /** A question with a prototype (an option's, or one for all) was asked to open it (its key). Absent: no "Try prototype" tab. */
  onTryPrototype?: (key: string, question: PrototypeQuestion) => void;
  /**
   * Context notes (Code review on; approval "inbox-context-notes"): an agent's `:::note path#L…` block shows as a
   * chip naming its file and lines, with its words; `onOpen` opens the review at them. Absent: the text as it is.
   */
  contextNotes?: { onOpen?: (note: InboxNoteBlock) => void };
  /**
   * The action items this person's message carried (approval
   * "inbox-action-items-in-reply"): rows of the quiet list's "Action items"
   * group ("Done · Note: …", `actionRowWords`), and the agent-facing action
   * sentence and "Action items you asked for" section are left out of the
   * text. Display only.
   */
  sentActions?: readonly ActionRow[];
  message: InboxMessageWire;
  /** The thread's project root: relative links start there or at the message's own folder. */
  projectRoot: string;
  /** The files the thread's messages attached, newest send each (links.ts `threadLinkAttachments`): a link opens one. Absent: this message's only. */
  threadAttachments?: readonly InboxAttachment[];
  /** Code review is on: a link to a file of the project that is not attached offers Open in. */
  openInFiles?: boolean;
  /** The project's git `origin` (the thread payload's `project.repo`): bare `#123` refs link into it. */
  repo?: InboxProjectRepo | null;
  /**
   * A link in the body to one of this message's attachments was followed. `start`: an HTML page's query and
   * fragment from the link (`mock.html?variant=2` → `?variant=2`), which the page opens with.
   */
  /** `view`: the person's choice of view does not apply, the file opens in this one. */
  onOpenAttachment: (attachment: InboxAttachment, start?: string, view?: 'full') => void;
  /**
   * A file this agent message names (approval "inbox-file-refs-open-viewer": a link that is not attached, a code span
   * that is a path, a bare path, a picture that did not load) opens beside the thread. Absent: as before.
   */
  onOpenFileRef?: (ref: FileRef) => void;
  /**
   * A skill the person's sent message used (its chip in the words, its name on the skills line) opens its file
   * beside the thread (SkillFilePane). Absent: the chips and names are plain, as before.
   */
  onOpenSkill?: (name: string) => void;
  /** An image the body shows was clicked (or pressed): its captured file (`inline_images`) opens in the viewer. */
  onOpenInlineImage?: (image: InboxInlineImage) => void;
  /**
   * A picture choice's zoom, told its question's key and the choice's place: the host draws the lightbox over that
   * question's pictures itself (decision mode: inside its modal dialog). Absent: the body draws it over the page
   * (choicePictures.tsx). With `onImage` (the tour's own viewer) neither: it opens like any image of the body.
   */
  onOpenOptionSet?: (key: string, choice: number, card?: QuestionPictureSet) => void;
  /**
   * A picture choice's Open in viewer (a phone: its zoom): its captured file in the thread's file viewer over that
   * question's choices, on that choice (`choice`, its place: a picture two choices share opens as the one zoomed).
   */
  onOpenChoiceFile?: (key: string, image: InboxInlineImage, choice: number) => void;
  /**
   * An image the body shows whose file the store has not captured yet (no `inline_images` record) was opened: the
   * host shows it (decision mode: its own viewer, inside its modal dialog, so the picture is never behind it).
   * Absent: the plain lightbox over the page.
   */
  onOpenUncapturedImage?: (src: string, alt: string) => void;
  /** A host whose own lightbox shows the body's pictures (decision mode's, inside its modal dialog). Absent: the body's. */
  onOpenPictures?: (set: LightboxPictures) => void;
  /** The body's pictures take comments in the lightbox (an agent's message that can still be answered). */
  pictureComments?: boolean;
  readOnly: boolean;
  /** The thread's questions moved to another thread (its root's `moved_to`): a card the archive closed reads "Closed". */
  movedThread?: boolean;
  answers: ReadonlyMap<string, QuestionAnswer>;
  onPick: (key: string, answer: QuestionAnswer | null) => void;
  footerFor: (key: string) => string | null;
  /** A question its Skip closed keeps its card usable until its agent is told (`onPick` opens it again). Absent: it locks. */
  skipStays?: boolean;
  /** A superseded question's card in place of its answer card (the question's key and number), or undefined to keep it. */
  renderReplacedCard?: (key: string, number: number) => React.ReactNode | undefined;
  /** The "Replaces …" line under a question's prompt, or null. */
  renderReplacesLine?: (key: string) => React.ReactNode;
  /**
   * Action items (approval "action-items-checklist"): each run of adjacent
   * `:::action` blocks (blank lines between them only) is drawn as one card
   * in place of the run's first block; the run's other blocks draw nothing.
   * `recordFor` names the record a block draws (null: the block stays text
   * and ends the run); `render` draws a run's records, in body order.
   */
  /**
   * `:::run` and `:::secret` blocks (parts/RunBlocks): the host's card for one block, by its opening line; undefined
   * leaves the block as text (a callout, its command with Copy).
   */
  renderRunBlock?: (block: { startLine: number; directiveKind?: string }) => React.ReactNode | undefined;
  /** An agent's `:::plan` (plan/PlanCard.tsx): the host's plan card in place of the block; its steps' words take comments. */
  renderPlan?: (block: { startLine: number; directiveKind?: string }) => React.ReactNode | undefined;
  renderActions?: {
    recordFor: (block: { startLine: number; content: string }) => InboxQuestion | null;
    render: (records: InboxQuestion[]) => React.ReactNode;
  };
  /**
   * Comments on the text (an agent's message that can still be answered;
   * approval "inbox-message-comments"): the person's comments on this message
   * waiting for a Send, drawn as highlights, and a selection opens the
   * toolbar (Delete, Comment, 👍; no label picker). `onSave` stores a new one (false: it was refused,
   * and its highlight goes). `onUnanchored` hears which could not be found by
   * their words; `onPainted` that highlights were drawn (the DOM changed).
   * Absent: the text takes no comments.
   */
  comments?: {
    annotations: readonly Annotation[];
    onDelete?: (id: string) => Promise<boolean>;
    onSave: (annotation: Annotation) => Promise<boolean>;
    onUnanchored?: (report: { attempted: readonly string[]; unanchored: readonly string[] }) => void;
    onPainted?: () => void;
    /** A press on a comment's highlight: the list of comments, at this one. Null: the press made a selection, the list makes way. */
    onOpen?: (id: string | null) => void;
    /** The comment the list is open at: its highlight shows it. */
    openId?: string | null;
    /** Words the comment box opens with for this selection (the tour's suggested comment); absent: an empty box. */
    suggest?: (selectedText: string) => string | undefined;
    /** The comment on a diagram part the reply box's list just pointed at: the diagram shows it selected (its part panned into view, its ring pulsing). */
    revealed?: string | null;
    /** Ask AI's Side in the selection bar (ask/useInboxAsk.tsx `side`): the selected words go to the thread's chat, with where they came from (ask/sideSource.ts). Absent: no Side. */
    onSide?: (selected: string, source?: string) => void;
  };
  /**
   * The person's own sent reply (sentReply.ts): the answers it carried, read
   * from the thread's questions. The reply is then drawn in the person's
   * words, these answers as a short list, then its comments and files; the
   * agent-facing parts of the body ("Answered N questions.", the still-open
   * line, "## Answers to your questions") are left out. Display only: the
   * stored body and what agents get are unchanged.
   */
  sentAnswers?: readonly SentAnswerGroup[];
  /** A row of `sentAnswers` was pressed: show its question. */
  onJumpQuestion?: (target: JumpTarget) => void;
  /**
   * The person's own sent reply: the comments it carried as rows, from their records (null: drawn as its feedback
   * text, `sentCommentRecords`), and the agent "What <agent> got" names (thread/useSentReplies.ts). Absent: the
   * reply's feedback is drawn as text, and its answers and action items as rows still.
   */
  sentComments?: SentComments;
  /** A sent comment's row was pressed: show what it was on (the quoted words, the file). */
  onOpenSentRow?: (jump: SentRowJump) => void;
  /**
   * Where the body's images load from, in place of the message's own image
   * route (`inboxMessageImageBase`): the onboarding tour's assets
   * (`inbox-tour:`, images.ts). Absent: the message's route.
   */
  imageBase?: string;
  /** An image the body shows (a picture choice's zoom included) was opened: the host shows it. Absent: the thread's viewer. */
  onImage?: (src: string, alt: string) => void;
  /** A label over each picture choice's picture (ui QuestionBlock `pictureBadge`); absent: none. */
  pictureBadge?: (choice: { label: string; image: { alt: string; src: string } }) => string | null;
  /**
   * The src as the body wrote it, read back from an image URL the body drew: what finds the image's captured
   * file (`inline_images`, by `ref`). Absent: the message's own image route (inlineImageRefFromSrc). The
   * tour passes its own, for images drawn from its assets.
   */
  inlineRefOf?: (src: string) => string | null;
  /**
   * The person's own reply (replyFileLinks.ts): the files its feedback text
   * names (each "## <file>" heading of "Feedback on the attached files") are
   * drawn as links that open the file beside the thread, at the version the
   * comments were on, and a drawing's name shows the drawing. A heading that
   * names no file the thread still has stays text. Display only. Absent: the
   * text is drawn as written.
   */
  replyFiles?: {
    files: readonly InboxAttachmentState[];
    personMessageIds: ReadonlySet<string>;
    onOpen: (attachment: InboxAttachmentState, version: 'current' | 'sent') => void;
  };
}
