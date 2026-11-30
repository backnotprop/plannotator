/**
 * The Inbox's one composer field: ui's (inbox-thread/field/ComposerFieldBase.tsx), with the Inbox's own pieces
 * (composerFieldParts.ts: the `@` picker, thread mentions, the built-ins' mark). Every Inbox composer imports it from
 * here, as before; the reply box renders it through parts/ReplyTextField.tsx.
 */
import { ComposerFieldBase as SharedComposerFieldBase, type ComposerFieldProps } from '@plannotator/ui/components/inbox-thread/field/ComposerFieldBase';
import type { FieldTags } from '@plannotator/ui/components/inbox-thread/reply';
import { INBOX_FIELD_PARTS } from './composerFieldParts';

export { FloatingSkillMenu, skillMenuHost, TAG_TOKEN_CLASS, ThreadSkillFilter, type CaretMenuOptions } from '@plannotator/ui/components/inbox-thread/field/ComposerFieldBase';
export type { ComposerCommand, FieldVoiceParts } from '@plannotator/ui/components/inbox-thread/reply';

export type InboxComposerFieldProps = ComposerFieldProps;
export type InboxComposerTags = FieldTags;

export function ComposerFieldBase(props: InboxComposerFieldProps) {
  return <SharedComposerFieldBase {...props} parts={props.parts ?? INBOX_FIELD_PARTS} />;
}
