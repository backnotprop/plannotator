/**
 * The reply box's default words: the Inbox's own, character for character, so the Inbox passes no `words` and draws
 * exactly what it draws today. Each comes from the Inbox file named beside it. A host overrides any of them with
 * `words?: Partial<ReplyBoxWords>`. Frozen: a host cannot change everyone's defaults.
 */
import { plural } from '@plannotator/core/inbox-format';
import type { ReplyBoxWords } from './types';

export const REPLY_BOX_WORDS: Readonly<ReplyBoxWords> = Object.freeze({
  // components/reply/ReplyBox.tsx
  closeTip: 'Close (Esc). Your words stay as a draft.',
  closeLabel: 'Close the reply box (your draft is kept)',
  replyTo: (names: string) => `Reply to ${names}`,
  destination: 'your reply',
  send: 'Send',
  skillsTip: 'Skills (or type / in the reply)',
  skillsLabel: 'Skills',
  noSkills: 'No skills are installed',
  filesCount: (count: number) => `${count} files`,
  filesCountLabel: (count: number) => `${count} files attached. Show them`,
  discardTip: 'Discard this draft',
  discardLabel: 'Discard draft',
  discardMineTip: 'Discard your words; the other window’s draft stays',
  discardMineLabel: 'Discard my words',
  dropToAttach: 'Drop to attach',
  skipped: (count: number) => `${plural(count, 'question')} will be skipped when you send.`,
  // sendFailure.ts
  sendFailed: 'The reply was not sent. Send again to retry.',
  uploading: 'Wait for the files to finish uploading.',
  // components/ReplyRecipient.tsx
  recipientTo: 'to',
  recipientEnded: 'ended',
  recipientReader: 'Not woken',
  recipientOld: 'Update',
  recipientCount: (count: number) => (count === 0 ? 'no agent' : `${count} agents`),
  recipientChange: (names: string, ended: boolean, noun: 'reply' | 'message') => `To ${names}${ended ? ', ended' : ''}. Change who gets this ${noun}`,
  recipientList: (noun: 'reply' | 'message') => `Who gets this ${noun}`,
  recipientStartLabel: (label: string, project: string) => `${label} in ${project}`,
  recipientStartIn: (project: string) => `in ${project}`,
  recipientStartsLater: "starts when it's back",
  recipientRemoveButton: 'Remove',
  recipientRemove: (name: string) => `Remove ${name} from this thread`,
  recipientAlso: (name: string) => `Also send to ${name}`,
  recipientTagAnother: 'Tag another agent',
  recipientAddHead: 'Add an agent',
  recipientHandTo: 'hand off to',
  recipientHandOffTo: 'Hand off to',
  recipientHandOff: 'Hand off',
  recipientHandOffThread: 'Hand off this thread',
  recipientEndedFold: (count: number) => `${count} ended`,
  recipientHeld: (name: string) => `Send anyway: ${name} gets this only if it's resumed.`,
  // agents/AgentsSection.tsx (the sidebar agent row's ⋯ and its Rename…)
  recipientOptions: (name: string) => `${name} options`,
  recipientRename: 'Rename…',
  // tags.ts agentName
  recipientUnknownAgent: 'An agent',
  // tags.ts namesList
  listJoin: ', ',
  listJoinLast: ' and ',
  // components/ComposerFieldBase.tsx
  tagsNone: 'No agent to tag: none is live, and none reads the Inbox yet.',
  tagsCount: (count: number) => `${count} ${count === 1 ? 'agent' : 'agents'}`,
} satisfies ReplyBoxWords);
