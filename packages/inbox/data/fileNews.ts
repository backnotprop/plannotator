/** The files on screen: each named to the Inbox with the run steps (runSteps.ts), its news heard on the same event. */
import { farMachine, keyOf, watchSoon } from './runSteps';

/** A shown file's news (server inbox-file-live.ts): newer text on disk, and whether it is being worked on, for `left` ms yet. `reads`: that agent only reads it. */
export type FileNews =
  | { state: 'saved'; sha256: string; size: number; mtime: string; agent?: { host: string; name: string }; reads?: boolean; left?: number; first?: true }
  | { state: 'working'; agent?: { host: string; name: string }; reads?: boolean; left: number; old?: string }
  | { state: 'still' };
interface WatchedFile {
  machine: string | null;
  id: string;
  listeners: Set<(news: FileNews) => void>;
  saved?: Extract<FileNews, { state: 'saved' }>;
  working?: { news: Extract<FileNews, { state: 'working' }>; until: number };
}
const files = new Map<string, WatchedFile>();

export function watchFile(id: string, machine: string | null, listener: (news: FileNews) => void): () => void {
  // The tour's files are on no disk.
  if (!id.startsWith('att_')) return () => {};
  const far = farMachine(machine);
  const key = keyOf(id, far);
  const held: WatchedFile = files.get(key) ?? { machine: far, id, listeners: new Set() };
  files.set(key, held);
  held.listeners.add(listener);
  // A second place that shows the file hears where it stands: the Inbox says that once.
  if (held.saved) listener({ ...held.saved, left: undefined, first: true });
  const left = (held.working?.until ?? 0) - Date.now();
  if (held.working && left > 0) listener({ ...held.working.news, left });
  watchSoon();
  return () => {
    held.listeners.delete(listener);
    if (held.listeners.size === 0) watchSoon();
  };
}

/** A frame's news, when it carries any. */
export function takeFileNews({ launch_id, machine, file: said }: { launch_id?: unknown; machine?: unknown; file?: FileNews }): boolean {
  if (!said) return false;
  // An older machine does not say whether that agent edits or only reads: nobody is named.
  const news = 'agent' in said && typeof said.reads !== 'boolean' ? { ...said, agent: undefined } : said;
  const file = files.get(keyOf(String(launch_id), farMachine(typeof machine === 'string' ? machine : null)));
  if (!file) return true;
  if (news.state === 'saved') file.saved = news;
  if (news.state !== 'saved' || !news.first)
    file.working = news.state !== 'still' && news.left ? { news: { state: 'working', left: news.left, ...(news.agent ? { agent: news.agent, reads: news.reads } : {}), ...(news.state === 'working' && news.old ? { old: news.old } : {}) }, until: Date.now() + news.left } : undefined;
  for (const listener of [...file.listeners]) listener(news);
  return true;
}

export function filesShown(): { machine: string | null; launch_id: string }[] {
  for (const [key, { listeners }] of files) if (listeners.size === 0) files.delete(key);
  return [...files.values()].map(({ machine, id }) => ({ machine, launch_id: id }));
}
