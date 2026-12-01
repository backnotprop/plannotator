/**
 * Sent files being written for a message not stored yet: a blob (`blobs/<sha>`) or an upload folder (`uploads/<att_id>`)
 * a send copied into a store's folder before its message line lands. A store's sweeps (its re-read after a delete or a
 * move, the hourly moved-files sweep) remove every file no message names, so they also keep these until the send lets
 * go: after its line lands, or when it fails. Kept in memory per store folder: every write into a store's folder goes
 * through this process (the Inbox server); the CLI, the stdio shim and the hooks send through its routes.
 *
 * A send takes a hold (`holdInboxSentFiles`), passes it to the copy (`recordInboxAttachments`, `inboxUploadAttachments`),
 * which adds each file before it is put in place, and releases it in a `finally`. No hold: nothing is kept (as before).
 */
import { resolve } from "node:path";

const held = new Map<string, Map<string, number>>();

const blobKey = (sha: string) => `b:${sha}`;
const uploadKey = (id: string) => `u:${id}`;

export interface InboxSentFilesHold {
  /** Keep these files in store folder `dir` until `release` (a blob by sha, an upload folder by attachment id). */
  add(dir: string, files: { sha256?: string; id?: string }): void;
  /** Let go of every file this hold added (again: nothing). */
  release(): void;
}

export function holdInboxSentFiles(): InboxSentFilesHold {
  const mine: [string, string][] = [];
  return {
    add(dir, files) {
      const at = resolve(dir);
      const counts = held.get(at) ?? held.set(at, new Map()).get(at)!;
      for (const key of [files.sha256 ? blobKey(files.sha256) : null, files.id ? uploadKey(files.id) : null]) {
        if (!key) continue;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        mine.push([at, key]);
      }
    },
    release() {
      for (const [at, key] of mine.splice(0)) {
        const counts = held.get(at);
        const left = (counts?.get(key) ?? 1) - 1;
        if (left > 0) counts!.set(key, left);
        else counts?.delete(key);
        if (counts && counts.size === 0) held.delete(at);
      }
    },
  };
}

/** The sent files sends in progress keep in store folder `dir` (none: null, nothing to add). */
export function inboxSentFilesHeld(dir: string): { blobs: Set<string>; uploads: Set<string> } | null {
  if (held.size === 0) return null;
  const counts = held.get(resolve(dir));
  if (!counts) return null;
  const blobs = new Set<string>();
  const uploads = new Set<string>();
  for (const key of counts.keys()) (key.startsWith("b:") ? blobs : uploads).add(key.slice(2));
  return { blobs, uploads };
}
