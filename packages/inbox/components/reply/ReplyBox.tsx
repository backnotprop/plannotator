/**
 * The thread's open reply box: ui's (inbox-thread/reply/ReplyBox.tsx, whose note says what it draws), with the
 * Inbox's own parts (replyBoxParts.ts) and its text size, which the row's fit is measured again for. The props keep
 * the Inbox's own types as before (its files, drop, quote, voice, comments and mentions), so a caller here loses no
 * type check. Thread.tsx renders it where the open box goes in its foot; replyBoxParity.test.tsx holds the markup.
 */
import type { ClipboardEvent, ComponentProps, ReactNode, RefObject } from 'react';
import { ReplyBox as SharedReplyBox } from '@plannotator/ui/components/inbox-thread/reply/ReplyBox';
import { LaterBox } from '../../compose/SendLater';
import type { ComposeFile, useFileDrop } from '../../compose/ComposeFiles';
import type { ReplyTextField } from '../../parts/ReplyTextField';
import type { TakeBackNote } from '../../parts/TakeBackLines';
import { useInboxTypeKey } from '../../inboxFont';
import type { useReplyQuote } from '../../useReplyQuote';
import type { DraftConflict } from '../DraftLabel';
import type { JumpTarget } from '../ReplacedQuestion';
import type { ActionRow, DraftAnswer } from '../ReplyAnswers';
import type { ReplySummary, FootComments } from '../ReplySummary';
import { INBOX_REPLY_BOX_PARTS } from './replyBoxParts';
import type { ReplyBoxRecipients, ReplyBoxSkills, ReplyBoxVoice } from './replyBoxSeams';
import type { ThreadMentions } from '../../threadMentions';

type FieldProps = ComponentProps<typeof ReplyTextField>;
type ReplyQuote = ReturnType<typeof useReplyQuote>;

export interface ReplyBoxProps {
  /** Compact, expanding chat layout. An ordinary thread keeps its reply row. */
  variant?: { kind: 'chat'; action: ReactNode; tools: ReactNode };
  phone: boolean;
  /** The thread the reply answers: its mentions (a dragged row, a pasted link) are taken by its field. */
  threadId: string;
  /** Where the field keeps those mentions (threadMentions.ts `createThreadMentions`, one per box). Absent: the Inbox's own. */
  mentions?: ThreadMentions;
  // Above the box.
  /** A saved draft is offered (Restore draft). */
  offerShown: boolean;
  onRestoreDraft: () => void;
  /** After a conflict: its line, Keep mine and Discard mine (the bin is Discard mine then too). */
  conflict: DraftConflict | null;
  takeBack: ComponentProps<typeof TakeBackNote>['state'];
  /** Over the box: a replaced question's notice (the Inbox's ChangedNotice). Absent: none. */
  changedNotice?: ReactNode;
  onJump: (target: JumpTarget) => void;
  /** "Draft  Saved 4:51 PM  Discard" (a phone, above the box) or "Not saved …" (a computer, over the row). */
  draftStamp: ReactNode;
  draftAboveRef: RefObject<HTMLDivElement | null>;
  /** The draft's last save did not land, or its words are longer than a draft holds. */
  draftNotSaved: boolean;
  // The box.
  dropOver: boolean;
  dropHandlers: ReturnType<typeof useFileDrop>['handlers'];
  onPaste: (event: ClipboardEvent<HTMLDivElement>) => void;
  onClose: () => void;
  quote: ReplyQuote['quote'];
  quotedMessage: ReplyQuote['quotedMessage'];
  quotedNote?: ReplyQuote['quotedNote'];
  onRemoveQuote: () => void;
  scrollRef: RefObject<HTMLDivElement | null>;
  // The words.
  replyText: FieldProps['replyText'];
  /** A Send carries the words now: the field shows none. */
  sendingWords: boolean;
  textRef: RefObject<HTMLTextAreaElement | null>;
  /** The reply's voice and what draws it (reply/replyVoice.ts). Absent: no microphone, no voice line, no voice code. */
  voice?: ReplyBoxVoice;
  replyToNames: string;
  /** The field's placeholder (the Inbox's "Write a reply. Type / for a skill"). */
  placeholder: string;
  /** The asker note's id while it shows: the field is described by it. */
  askerNoteId: string | null;
  /** Who gets the reply, when several agents could: a computer's chip leads the words, a phone's sits in the row. Absent: no control. */
  recipients?: ReplyBoxRecipients;
  /** The Skills button and the list a `/` opens. Absent: neither, and no skill list is read. */
  skills?: ReplyBoxSkills;
  tags: FieldProps['tags'];
  onChange: (text: string) => void;
  onFieldKeyDown: NonNullable<FieldProps['onKeyDown']>;
  /** A plain Enter sends here (a coordinator's chat): a list open on a name being typed has a row active for it. */
  enterPicks?: boolean;
  // Files.
  files: readonly ComposeFile[];
  onRemoveFile: (key: string) => void;
  onPutBackFile: (key: string, field: HTMLTextAreaElement | null) => void;
  /** The paperclip's files. Absent: no paperclip. */
  onAttachFiles?: (list: FileList) => void;
  /** The + menu's Canvas (canvas/useThreadCanvas.tsx); null where the thread can have none (Attach a file alone). */
  onCanvas?: (() => void) | null;
  onShowFiles: () => void;
  // What goes with the reply.
  draftAnswers: readonly DraftAnswer[];
  draftActions: readonly ActionRow[];
  /** The open questions this Send skips or keeps open. */
  replySkip: ComponentProps<typeof ReplySummary>['skip'];
  dropped: number;
  /** The comments the reply takes, when the thread can have any. */
  comments: FootComments | null;
  replySummaryShown: boolean;
  chips: ReactNode;
  fold: boolean;
  onFold: (fold: boolean) => void;
  fitKey: string;
  // Send.
  /** The live-session choice stands in for Send and the bin, and shows under the box. */
  routeChoiceOpen: boolean;
  routeChoice: ReactNode;
  sending: boolean;
  sendRef: RefObject<HTMLButtonElement | null>;
  sendAria: string | undefined;
  /** Send pressed with nothing still uploading. */
  onSend: () => void;
  /** Send pressed while a file still uploads: the box does not send, and the host says why (required: never silent). */
  onSendWhileUploading: () => void;
  onDiscardDraft: () => void;
  errorLine: ReactNode;
  /** Send's word in place of "Send": a plan card's press whose next step this Send is ("Start"). Absent: "Send". */
  sendWord?: string;
  /** A coordinator chat's Stop (components/RunStop.tsx), in the row before the bin or a phone's mic. */
  aside?: ReactNode;
  /** Off the screen, its Send on its way (thread/useBoxAway.ts). */
  away?: boolean;
}

export function ReplyBox({ sendWord, ...props }: ReplyBoxProps) {
  const textSize = useInboxTypeKey();
  return (
    <LaterBox.Provider value={props.threadId}>
      <SharedReplyBox<ThreadMentions> {...props} parts={INBOX_REPLY_BOX_PARTS} textSize={textSize} words={sendWord ? { send: sendWord } : undefined} />
    </LaterBox.Provider>
  );
}
