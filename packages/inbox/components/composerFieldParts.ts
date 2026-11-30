/**
 * The Inbox's own pieces of the composer field (ui inbox-thread/field/ComposerFieldBase.tsx `parts`): the `@` agent
 * picker and its notes (TagPicker, tags.ts), thread mentions (replyMentions.tsx) and the Plannotator mark on a
 * built-in skill's row. One object for the window's life: the mentions part is a hook the field calls on every render.
 * No voice code here: voice comes with its own parts (VoiceMic.tsx `fieldVoiceParts`).
 */
import type { FieldParts } from '@plannotator/ui/components/inbox-thread/reply';
import { TAG_UPDATE_WORDS, tagPeople, tagPickedWords } from '../tags';
import { useReplyMentions } from '../replyMentions';
import { builtinSkillIcon } from './BuiltinSkillIcon';
import { TagNotes, TagPicker } from './TagPicker';

export const INBOX_FIELD_PARTS: FieldParts = {
  tags: { people: tagPeople, pickedWords: tagPickedWords, updateWords: TAG_UPDATE_WORDS, Picker: TagPicker, Notes: TagNotes },
  useThreadMentions: useReplyMentions,
  skillRowIcon: builtinSkillIcon,
};
