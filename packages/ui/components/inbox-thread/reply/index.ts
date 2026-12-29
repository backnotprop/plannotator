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
  FieldMentionReader,
  FieldMentionsHost,
  FieldParts,
  FieldTags,
  FieldTagsPart,
  FieldThreadMentions,
  FieldThreadPicker,
  FieldThreadPickerHost,
  FieldThreadPickerPart,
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
  RecipientHandOff,
  RecipientPicks,
  RecipientRename,
  RecipientRenameFieldProps,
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

// The field (../field/). Its `.tsx` files (ComposerFieldBase, ReplyTextField, FieldLead) resolve by their own paths.
export type { AnchorBox, VerticalBox } from '../field/caretMenu';
export { caretAnchor, caretLineRect, fieldAnchor, fieldInSight, overlapBox, PHONE_SKILL_LIST_HEIGHT, phoneSkillListHeight, seenBox, skillListRoom, visibleBox } from '../field/caretMenu';
export type { HashtagMenu, InitiativeTags, TaggedThreads } from '../field/hashtags';
export {
  caretLeft,
  filterInitiatives,
  findHashtagTrigger,
  HASHTAG_MENU_MAX,
  hashtagMenuLeft,
  hashtagRows,
  initiativeHref,
  InitiativeTagsContext,
  linkHashtags,
  LiveInitiativesContext,
  useHashtagPicker,
  useInitiativeTags,
  useLiveInitiatives,
} from '../field/hashtags';
export { isPhone, isTouchScreen, PHONE_QUERY, TOUCH_QUERY } from '../field/phone';
export type { ReplyText } from '../field/replyText';
export { createReplyText, useReplyHasWords, useReplyText, useReplyTextOr, useReplyTextStore } from '../field/replyText';
export { inboxSkillFilter } from '../field/skillFilter';

// The shell. Its `.tsx` files (ReplyBox, ReplyRow) resolve by their own paths.
export { insertSkillSlash } from './openSkillsFromBox';
export { focusReplyFromBox, REPLY_BOX_CONTROLS, REPLY_FILES_SUMMARY_FROM } from './replyBoxFocus';
export { caretToEndOnFirstFocus, focusReplyEnd } from './replyCaret';
export type { ReplyDraftsNeedStore } from './replyComposerHost';

// Who gets the reply (./recipients/). Its `.tsx` files (ReplyBoxRecipients, ReplyRecipientControl, ReplyRecipient,
// TagStack, hostMarks, RecipientRowMenu) resolve by their own paths.
export { agentName, namesList, type NamesJoiners } from './recipients/agentNames';
export { markRecipientList } from './recipients/recipientListMark';
export { RECIPIENT_QUIET, recipientNames, type RecipientName } from './recipients/recipientNames';
export { aimable, canAddRecipient, canTakeAlone, RECIPIENTS_MAX, toggleRecipient } from './recipients/recipientRules';
export { labelOf, shortLabel } from './recipients/sessionLabel';
export { quietWord, recipientWords, type RecipientWords } from './recipients/words';
export { renameOffers, useRowRename, type RowRename } from './recipients/useRowRename';

// The controller and its engines. Its hook (useReplyComposer.tsx) resolves by its own path.
export { ANSWERED_IN_REPLY_LINE, InboxApiError, readJson } from './apiError';
export { refusalWords } from './refusalWords';
export { codeOf } from './codeOf';
export { NO_DRAFTS, NO_FILES } from './engines';
export { pastedSignature } from './fileSignature';
export type {
  ReplyComposerDraft,
  ReplyComposerHost,
  ReplyComposerOwned,
  ReplyComposerRecipients,
  ReplyComposerSlots,
  ReplyComposerSlotsOf,
  ReplyDraftConflict,
  ReplySendResult,
} from './replyComposerHost';
export { hostSeams, NO_MENTION_REFS } from './replyComposerSeams';
export type {
  ReplyComposerWiredHost,
  ReplyComposerWiring,
  ReplyComposerWiringView,
  ReplyDraftHookOf,
  ReplyDraftOptionsOf,
  ReplyDraftPageOf,
  ReplyFilesHookOf,
  ReplyFilesOptionsOf,
} from './replyComposerWiring';
