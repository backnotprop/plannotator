/**
 * The reply box in ui (`@plannotator/ui/components/inbox-thread/reply`): its contract now; its parts as they move in.
 * The `.tsx` files under `inbox-thread/` also resolve by their own paths; the `.ts` ones the Inbox re-exports come
 * through here. Each move adds its lines under its own heading below, so moves made side by side do not collide.
 */
export type {
  ActionRow,
  ComposeFile,
  ComposerCommand,
  DraftAnswer,
  DraftConflict,
  FieldMentionsHost,
  FieldParts,
  FieldTags,
  FieldTagsPart,
  FieldThreadMentions,
  FieldVoiceHandle,
  FieldVoiceParts,
  FieldWords,
  FootSkip,
  HostMarkContextValue,
  HostMarkProps,
  JumpTarget,
  MentionRef,
  MentionRefs,
  PastedText,
  RecipientControlProps,
  RecipientRow,
  RecipientState,
  ReplyBoxComments,
  ReplyBoxParts,
  ReplyBoxProps,
  ReplyBoxRecipients,
  ReplyBoxSkills,
  ReplyBoxText,
  ReplyBoxVoice,
  ReplyBoxWords,
  ReplyComposerHostSeams,
  ReplyDraftEngine,
  ReplyDraftFiles,
  ReplyDraftHook,
  ReplyDraftHookOptions,
  ReplyDraftPage,
  ReplyDraftScope,
  ReplyEngines,
  ReplyFileDrop,
  ReplyFilesEngine,
  ReplyFilesHook,
  ReplyFilesOptions,
  ReplyFilesText,
  ReplyMentionsScope,
  ReplyVoiceHandle,
  ReplyVoiceParts,
  SessionLabels,
  TagOption,
  TakeBackState,
} from './types';
export { REPLY_BOX_WORDS } from './words';

// The field (../field/).

// The shell.

// Who gets the reply (./recipients/).

// The controller and its engines.
