import type { InboxAttachmentKind } from '@plannotator/core/inbox-types';
import type { IconName } from '../icons';

/** A file's type icon, where it has no picture of its own (the Artifacts tiles, the Wall's faces). */
export function typedIcon(kind: InboxAttachmentKind): IconName {
  if (kind === 'video') return 'film';
  if (kind === 'audio') return 'music';
  if (kind === 'image') return 'photo';
  if (kind === 'file') return 'cube';
  return 'doc';
}
