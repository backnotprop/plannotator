import type { InboxThread } from '@plannotator/core/inbox-types';
import type { SpaceFileKind } from '@plannotator/ui/components/space';
import type { OpenFileRef } from '../components/ReferencedFilePane';
import type { ThreadPaneProps } from '../thread/paneProps';

export type CoordinatorFile = NonNullable<ThreadPaneProps['file']>;

export type CoordinatorFileTab = { file: CoordinatorFile; name: string } | { ref: OpenFileRef; name: string };

export type ChatFile = CoordinatorFileTab;

export const sameFile = (a: CoordinatorFileTab | undefined, b: CoordinatorFileTab) => !!a && ('file' in b ? 'file' in a && a.file === b.file : 'ref' in a && a.ref === b.ref);

/** In this window only. Keep tab identities across visits, never a mounted
 * viewer, worker transcript, focus or an instruction to navigate on Back. */
export const tabsByCoordinator = new Map<string, {
  tabs: string[];
  workerFiles: ReadonlyMap<string, CoordinatorFileTab>;
  chat: ChatFile | null;
}>();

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

export const fileKindOf = (name: string): SpaceFileKind => KINDS.find(([re]) => re.test(name))?.[1] ?? 'other';
