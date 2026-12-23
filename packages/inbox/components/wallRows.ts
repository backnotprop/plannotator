import type { InboxArtifactRow } from '@plannotator/core/inbox-artifact-pins';
import type { Route } from '../app/route';
import { htmlArtifactName, originOf, type Artifact } from '../artifacts';

/**
 * Where a tile opens: its file, or its guided review, in its thread (a linked machine's thread opens there). An html
 * block: its thread at its message, where the block opens big (`openWallRow`, ArtifactsWall.tsx).
 */
export function wallRowRoute(row: InboxArtifactRow): Route {
  if (row.attachment) return { page: 'inbox', project: null, thread: row.thread_id, file: { id: row.attachment.id, version: row.attachment.kind === 'plannotator-diagram' ? 'sent' : 'current', focus: null } };
  if (row.html) return { page: 'inbox', project: null, thread: row.thread_id, msg: row.message_id };
  return { page: 'inbox', project: null, thread: row.thread_id, guide: row.message_id };
}

/** A row of the Wall as a tile of the thread's grid draws it. */
export function wallArtifact(row: InboxArtifactRow): Artifact {
  const origin = originOf({ id: row.message_id, author: row.author, created_at: row.at });
  if (row.attachment) return { type: 'file', ...origin, attachment: row.attachment, inline: row.inline, alsoIds: [] };
  if (row.html) return { type: 'html', ...origin, key: row.key, title: row.html.title, size: row.html.size, source: null };
  return { type: 'guide', ...origin, guide: row.guide! };
}

/** A row's name: its file's, its html block's heading, or its guided review's title. */
export function nameOf(row: InboxArtifactRow): string {
  if (row.html) return htmlArtifactName(row.html);
  return row.attachment ? row.attachment.name : (row.guide?.title ?? 'Guided review');
}
