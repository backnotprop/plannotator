/**
 * Plannotator Inbox: smaller copies of a picture blob (`blob-copies/<sha256>.w<width>.webp`), beside `blobs/` and
 * named by the blob's hash, so the window can draw a picture at about the size it shows it without the Inbox scaling
 * it on that first view. The Inbox's server makes them (packages/server/inbox-image-copies.ts); this file names them,
 * tells the server when a picture blob is stored, and removes a copy once its blob is gone.
 */
import { existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { access, readdir, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { inboxBlobPath } from "./attachments";

export const BLOB_COPIES_DIR = "blob-copies";
export const INBOX_BLOB_COPY_RE = /^([0-9a-f]{64})\.w(\d+)\.webp$/;

export function inboxBlobCopiesDir(inboxDirPath: string): string {
  return join(inboxDirPath, BLOB_COPIES_DIR);
}

/** The copy `width` wide of the blob `sha256`. */
export function inboxBlobCopyPath(inboxDirPath: string, sha256: string, width: number): string {
  inboxBlobPath(inboxDirPath, sha256); // refuses a name that is not a hash
  return join(inboxBlobCopiesDir(inboxDirPath), `${sha256}.w${Math.trunc(width)}.webp`);
}

/** Each blob's size with its copies added (Settings → Storage): a copy is its blob's, counted and removed with it. */
export function withInboxBlobCopySizes(inboxDirPath: string, blobSizes: Map<string, number>): Map<string, number> {
  const dir = inboxBlobCopiesDir(inboxDirPath);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return blobSizes;
  }
  for (const name of names) {
    const sha256 = INBOX_BLOB_COPY_RE.exec(name)?.[1];
    const size = sha256 === undefined ? undefined : blobSizes.get(sha256);
    if (size === undefined) continue;
    try {
      blobSizes.set(sha256!, size + statSync(join(dir, name)).size);
    } catch {
      // Gone between the listing and the stat.
    }
  }
  return blobSizes;
}

/** What the server needs to know of a picture blob just stored. */
export interface StoredImageBlob {
  sha256: string;
  size: number;
  width?: number;
  height?: number;
  media_type?: string;
}

type ImageBlobListener = (inboxDirPath: string, blob: StoredImageBlob) => void;
let listener: ImageBlobListener | null = null;

/** The server's hook for a picture blob just stored (an agent's send, an upload); null removes it. */
export function onInboxImageBlobStored(next: ImageBlobListener | null): void {
  listener = next;
}

/** Called where a picture blob is stored. The listener schedules its own work: this never waits or throws. */
export function inboxImageBlobStored(inboxDirPath: string, blob: StoredImageBlob): void {
  try {
    listener?.(inboxDirPath, blob);
  } catch {
    // A copy is an optimisation: storing the picture never fails for it.
  }
}

/** A copy's write a crash or a full disk left half done (`<copy>.<pid>.<ms>.tmp`). */
const TEMP_RE = /^[0-9a-f]{64}\.w\d+\.webp\.\d+\.\d+\.tmp$/;
/** A temp this old is no write in progress. */
const TEMP_STALE_MS = 60 * 60_000;

/** Remove every copy whose blob is no longer on disk, and every temp a copy's write left an hour ago or more. */
export function removeOrphanInboxBlobCopies(inboxDirPath: string, now = Date.now()): void {
  const dir = inboxBlobCopiesDir(inboxDirPath);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = INBOX_BLOB_COPY_RE.exec(name);
    try {
      if (TEMP_RE.test(name)) {
        if (now - statSync(join(dir, name)).mtimeMs >= TEMP_STALE_MS) unlinkSync(join(dir, name));
        continue;
      }
      if (!match || existsSync(inboxBlobPath(inboxDirPath, match[1]!))) continue;
      unlinkSync(join(dir, name));
    } catch {
      // Already gone.
    }
  }
}

/**
 * Non-blocking `removeOrphanInboxBlobCopies`: uses `node:fs/promises` and checks `liveBlobs` (the blob directory
 * listing already read by the upload sweep) in memory instead of calling `existsSync` per copy.
 */
export async function removeOrphanInboxBlobCopiesAsync(
  inboxDirPath: string,
  now = Date.now(),
  liveBlobs?: ReadonlySet<string>,
): Promise<void> {
  const dir = inboxBlobCopiesDir(inboxDirPath);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = INBOX_BLOB_COPY_RE.exec(name);
    try {
      if (TEMP_RE.test(name)) {
        if (now - (await stat(join(dir, name))).mtimeMs >= TEMP_STALE_MS) await unlink(join(dir, name));
        continue;
      }
      if (!match) continue;
      const sha = match[1]!;
      if (liveBlobs) {
        if (liveBlobs.has(sha)) continue;
      } else {
        try {
          await access(inboxBlobPath(inboxDirPath, sha));
          continue;
        } catch {
          // Blob is gone; remove orphan copy.
        }
      }
      await unlink(join(dir, name));
    } catch {
      // Already gone.
    }
  }
}
