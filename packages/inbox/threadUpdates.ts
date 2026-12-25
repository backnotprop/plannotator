import type { ThreadModel } from '@plannotator/core/inbox-wire-models';
import { THREAD_KEEP } from './data/client';
import { threadReadUrl, threadUrl } from './inboxUrl';

export type ThreadReadOptions = { newest: 24 } | { refresh: NonNullable<ThreadModel['thread']['message_window']> };

function threadQuery(base: Snapshot | undefined, options?: ThreadReadOptions): string {
  if (base) return 'known_messages=' + encodeURIComponent(base.stamp);
  if (!options) return '';
  if ('newest' in options) return options.newest === 24 ? 'newest=24' : '';
  // A peer without gap support will return full history. Never ask for a moving suffix here.
  return options.refresh.gap ? 'known_gap=' + encodeURIComponent(options.refresh.gap) : '';
}

type Read = ThreadModel & {
  message_stamp?: string;
  message_patch?: { from: string; length: number; positions: number[] };
};

type Snapshot = { stamp: string; session: string; messages: ThreadModel['thread']['messages'] };

function applyPatch(base: Snapshot | undefined, read: Read) {
  const patch = read.message_patch;
  if (!base || !patch || patch.from !== base.stamp || base.session !== read.serverSession) return null;
  const { positions, length } = patch;
  const changes = read.thread.messages;
  if (!Number.isSafeInteger(length) || length < 0 || !Array.isArray(positions) || positions.length !== changes.length) return null;
  const messages = base.messages.slice(0, length);
  for (const [i, index] of positions.entries()) {
    // Ordered replacements and appends can never leave a hole.
    if (!Number.isSafeInteger(index) || index <= (positions[i - 1] ?? -1) || index > messages.length || index >= length) return null;
    messages[index] = changes[i]!;
  }
  return messages.length === length ? messages : null;
}

/** Keep the server's messages before splitting actions or applying optimistic changes.
 * As many threads as the window keeps copies of (the server remembers more), so going back
 * to a long thread after a few others asks for its changes. A miss is a normal GET. */
export function createThreadReader() {
  const recent = new Map<string, Snapshot>();

  const read = async (path: string, get: (url: string) => Promise<Read>, resolvedPath = () => path, options?: ThreadReadOptions): Promise<ThreadModel> => {
    // Hold the exact base this request advertised, even if another read finishes first.
    // A cold ?machines=1 lookup must learn the thread's owner before asking for patches.
    const base = recent.get(path);
    // A warm base already gives us the entire history for the cost of a patch.
    const query = threadQuery(base, options);
    const read = await get(query ? path + (path.includes('?') ? '&' : '?') + query : path);
    const { message_stamp, message_patch, ...model } = read;
    if (!Array.isArray(model.thread?.messages) || model.thread.message_window) return model;
    if (message_patch) {
      const messages = applyPatch(base, read);
      if (!messages) {
        recent.delete(path);
        return get(path);
      }
      model.thread = { ...model.thread, messages };
    }
    if (message_stamp) {
      const key = resolvedPath();
      recent.delete(key);
      recent.set(key, { stamp: message_stamp, session: model.serverSession, messages: model.thread.messages });
      if (recent.size > THREAD_KEEP) recent.delete(recent.keys().next().value!);
    }
    return model;
  };
  return Object.assign(read, { forget: (path: string) => void recent.delete(path) });
}

const read = createThreadReader();

/** A cold read can discover a linked owner. Cache the result under that owner's URL. */
export function readThread(threadId: string, get: (url: string) => Promise<ThreadModel>, options?: ThreadReadOptions) {
  return read(threadReadUrl(threadId), get, () => threadUrl(threadId), options);
}

/** The window let go of its copy: the next read brings the whole thread. */
export const forgetThreadMessages = (threadId: string): void => read.forget(threadUrl(threadId));
