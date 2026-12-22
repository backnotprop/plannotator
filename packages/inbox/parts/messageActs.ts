import type { KeyboardEvent } from 'react';
import type { PrototypeQuestion } from '../prototypes';
import type { Annotation } from '@plannotator/ui/types';
import type { InboxNoteBlock } from '@plannotator/core/inbox-context-notes';
import type { InboxAttachmentState, InboxInlineImage, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionAnswer } from '@plannotator/core/question-block';
import type { JumpTarget } from '../components/ReplacedQuestion';
import type { ActionMark } from '../components/ActionChecklist';
import type { PageStart } from '../components/htmlPageFrame';
import type { FileRef } from '../fileRefs';
import type { FileView } from '../fileView';
import type { AuthorMenuActs } from '../thread/authorNames';

export interface MessageActs {
  openFromReply: (attachment: InboxAttachmentState, version: 'current' | 'sent') => void;
  jumpTo: (target: JumpTarget) => void;
  noteChips: (messageId: string) => { onOpen?: (note: InboxNoteBlock) => void };
  /** `opening`: called as the file opens. */
  openFromMessage: (attachment: Pick<InboxAttachmentState, 'id' | 'kind' | 'ref'> & { name?: string }, view?: FileView | null, opening?: () => void) => void;
  /** A picture choice's zoom opens the thread's file viewer over its question's choices; null where it opens the lightbox. */
  openOptionSet: ((messageId: string, key: string, image: InboxInlineImage, choice: number) => void) | null;
  /** The HTML page about to open starts at this query and fragment (a message's link to `mock.html?variant=2`). */
  setPageStart: (start: PageStart) => void;
  /** A pick on the question's card: its Skip closes the question at once, and any change to one so closed opens it again. */
  pick: (messageId: string, key: string, answer: QuestionAnswer | null) => void;
  markAction: (messageId: string, key: string, mark: ActionMark | null) => Promise<boolean>;
  deleteMessageComment?: (id: string) => Promise<boolean>;
  saveMessageComment: (messageId: string, annotation: Annotation) => Promise<boolean>;
  noteUnanchored: (report: { attempted: readonly string[]; unanchored: readonly string[] }) => void;
  repaintHits: (messageId: string) => void;
  openListAt: (id: string | null) => void;
  onSide?: (selected: string, source?: string) => void;
  toggleMessage: (id: string) => void;
  /** `words`: quote these, as if selected in the message (a diagram's part, diagramPartActions.tsx). */
  replyToMessage: (message: InboxMessageWire, words?: string) => void;
  quoteAtPress: (messageId: string) => void;
  setHeaderOpen: (id: string, open: boolean) => void;
  closeHeaderOnEscape: (id: string) => (event: KeyboardEvent) => void;
  tryPrototype: (messageId: string, key: string, question?: PrototypeQuestion) => void;
  takeBackOf: (message: InboxMessageWire) => (() => void) | null;
  /** A file an agent's message names opens beside the thread, read only (approval "inbox-file-refs-open-viewer"). */
  openFileRef: (messageId: string, ref: FileRef) => void;
  /** Go to a message and flash the words quoted from it, where they are found (a sent comment's row, parts/SentFeedback). */
  jumpToQuote: (quote: { of: string; words?: string }) => void;
  /** The open head's name menu (parts/AuthorNameMenu.tsx): Rename…'s field and New message…, or absent. */
  authorMenu?: AuthorMenuActs;
}

export type MessageActsRef = { readonly current: MessageActs };
