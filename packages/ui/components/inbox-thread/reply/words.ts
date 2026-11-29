/**
 * The reply box's default words: the Inbox's own, character for character, so the Inbox passes no `words` and draws
 * exactly what it draws today. Each comes from the Inbox file named beside it. A host overrides any of them with
 * `words?: Partial<ReplyBoxWords>`.
 */
import { plural } from '@plannotator/core/inbox-format';
import { INBOX_DRAFT_BODY_MAX } from '@plannotator/core/inbox-types';
import type { ReplyBoxWords } from './types';

export const REPLY_BOX_WORDS: ReplyBoxWords = {
  // components/reply/ReplyBox.tsx
  closeTip: 'Close (Esc). Your words stay as a draft.',
  closeLabel: 'Close the reply box (your draft is kept)',
  replyTo: (names) => `Reply to ${names}`,
  destination: 'your reply',
  send: 'Send',
  skillsTip: 'Skills (or type / in the reply)',
  skillsLabel: 'Skills',
  noSkills: 'No skills are installed',
  filesCount: (count) => `${count} files`,
  filesCountLabel: (count) => `${count} files attached. Show them`,
  discardTip: 'Discard this draft',
  discardLabel: 'Discard draft',
  discardMineTip: 'Discard your words; the other window’s draft stays',
  discardMineLabel: 'Discard my words',
  dropToAttach: 'Drop to attach',
  skipped: (count) => `${plural(count, 'question')} will be skipped when you send.`,
  // compose/ReplyPlusMenu.tsx
  plusLabel: 'Add',
  plusMenuLabel: 'Add to the reply',
  attachFile: 'Attach a file',
  canvas: 'Canvas',
  // sendFailure.ts
  sendFailed: 'The reply was not sent. Send again to retry.',
  uploading: 'Wait for the files to finish uploading.',
  // components/DraftLabel.tsx
  draft: 'Draft',
  draftOffer: 'A saved draft of this reply is waiting.',
  restoreDraft: 'Restore draft',
  keepMine: 'Keep mine',
  discardMine: 'Discard mine',
  notSaved: 'Not saved. It tries again when you type.',
  notSavedTooLong: `Not saved: a draft holds at most ${INBOX_DRAFT_BODY_MAX.toLocaleString('en-US')} characters.`,
  conflict: (sentElsewhere) => (sentElsewhere ? 'Not saved: this reply was sent or discarded in another window.' : 'Not saved: this reply changed in another window.'),
  // components/ReplyRecipient.tsx
  recipientTo: 'to',
  recipientState: { ended: 'ended', reader: 'Not woken', old: 'Update' },
  recipientCount: (count) => `${count} agents`,
  recipientChange: (names, ended, noun) => `To ${names}${ended ? ', ended' : ''}. Change who gets this ${noun}`,
  recipientList: (noun) => `Who gets this ${noun}`,
  recipientRemove: (name) => `Remove ${name} from this thread`,
  recipientAlso: (name) => `Also send to ${name}`,
  recipientTagAnother: 'Tag another agent',
  // components/ComposerFieldBase.tsx
  tagsNone: 'No agent to tag: none is live, and none reads the Inbox yet.',
  tagsCount: (count) => `${count} ${count === 1 ? 'agent' : 'agents'}`,
};
