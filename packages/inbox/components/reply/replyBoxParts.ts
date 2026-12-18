/**
 * What the Inbox's reply box draws of its own (ui inbox-thread/reply/ReplyBox.tsx `parts`): the field's pieces
 * (composerFieldParts.ts), the file tiles and the + menu, the answers and actions a reply carries, the quoted
 * message's line, the summary, the draft's lines, a take back's note, a phone's recipient control and the agents' faces.
 * One object for the window's life: ReplyBox.tsx here hands it to every box.
 */
import type { ReplyBoxParts } from '@plannotator/ui/components/inbox-thread/reply';
import { ComposeFileTiles } from '../../compose/ComposeFiles';
import { ReplyPlusMenu } from '../../compose/ReplyPlusMenu';
import { LaterSendWrap } from '../../compose/SendLater';
import { AuthorMark } from '../../icons';
import { INBOX_RECIPIENT_PARTS } from '../../parts/recipientParts';
import { TakeBackNote } from '../../parts/TakeBackLines';
import type { ThreadMentions } from '../../threadMentions';
import { INBOX_FIELD_PARTS } from '../composerFieldParts';
import { DraftHead, DraftOffer } from '../DraftLabel';
import { ReplyActions, ReplyAnswers } from '../ReplyAnswers';
import { ReplyQuoteLine } from '../ReplyQuote';
import { ReplySummary } from '../ReplySummary';

export const INBOX_REPLY_BOX_PARTS: ReplyBoxParts<ThreadMentions> = {
  field: INBOX_FIELD_PARTS,
  FileTiles: ComposeFileTiles,
  PlusMenu: ReplyPlusMenu,
  SendWrap: LaterSendWrap,
  Answers: ReplyAnswers,
  Actions: ReplyActions,
  QuoteLine: ReplyQuoteLine,
  Summary: ReplySummary,
  DraftOffer,
  DraftHead,
  TakeBackNote,
  PhoneRecipient: INBOX_RECIPIENT_PARTS.PhoneRecipient,
  HostMark: INBOX_RECIPIENT_PARTS.HostMark,
  AuthorMark,
};
