/**
 * A file shown as one of the coordinator's tabs (CoordinatorTabs.tsx; docs/agent-guides/inbox-coordinator.md, "Files in
 * tabs"): the chat's own file (the address's `file=`) or a worker's, each drawn by its own thread pane's viewer.
 */
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { SpaceFileKind } from '@plannotator/ui/components/space';
import type { ThreadPaneProps } from '../thread/paneProps';

export type CoordinatorFile = NonNullable<ThreadPaneProps['file']>;

/** A file tab: the file as its viewer has it now, and the name its tab shows. */
export interface CoordinatorFileTab {
  file: CoordinatorFile;
  name: string;
}

/** The name a file's tab shows: an attached file's or a picture's in a message's text, by its id. */
export function fileNameIn(thread: InboxThread | null | undefined, id: string): string {
  for (const message of thread?.messages ?? []) {
    for (const file of [...(message.attachments ?? []), ...(message.inline_images ?? [])]) if (file.id === id) return file.name;
  }
  return 'File';
}

const KINDS: [RegExp, SpaceFileKind][] = [
  [/\.(png|jpe?g|gif|webp|avif|svg|bmp|heic)$/i, 'image'],
  [/\.html?$/i, 'html'],
  [/\.(md|markdown|mdx)$/i, 'markdown'],
  [/\.(mp4|webm|mov|m4v)$/i, 'video'],
  [/\.pdf$/i, 'pdf'],
];

/** A file tab's mark (Spaces' SpaceFileIcon): its kind by its name. */
export const fileKindOf = (name: string): SpaceFileKind => KINDS.find(([re]) => re.test(name))?.[1] ?? 'other';
