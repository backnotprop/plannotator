/**
 * Plannotator Inbox: the smaller copies of a picture blob kept on disk (`blob-copies/`, packages/shared/inbox/
 * blob-copies.ts), so the viewer's first look at a picture draws a copy at about the size it shows it instead of
 * waiting for the Inbox to scale the original (or decoding a 4K original to draw it 700 pixels wide).
 *
 * Made when a picture is stored (an agent's send, an upload, a picture a message's text shows), off the request: a short while after, one picture at a
 * time, through the same two-at-once scaler the image routes use. Not made for a picture too small to gain from it,
 * an SVG, a GIF, an animated PNG, or one past the scaler's byte or pixel cap. Made on first request otherwise (the
 * route then keeps it here too). Removed with the blob (removeOrphanInboxBlobCopies), or as the least recently used
 * once the folder is past its limit (trimInboxImageCopies).
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { readdir, readFile, stat, unlink, utimes } from "node:fs/promises";
import { join } from "node:path";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { INBOX_BLOB_COPY_RE, inboxBlobCopiesDir, inboxBlobCopyPath, onInboxImageBlobStored, type StoredImageBlob } from "@plannotator/shared/inbox/blob-copies";
import { MAX_REVIEW_IMAGE_PREVIEW_PIXELS } from "@plannotator/shared/diff-paths";
import { imageQuarterTurned, readImageDimensions, sniffImageContentType } from "@plannotator/shared/review-image";
import { inboxImageScales, scaleInboxImage, type ScaledImage } from "./inbox-image-scale";

/**
 * The copies made when a picture is stored: every width the window asks for (the viewer's, then a tile's and a card's),
 * so no first view waits on a scale. One still missing (an older store, a stop before the job ran) is made on its first
 * request and kept here too.
 */
export const STORED_COPY_WIDTHS = [1600, 800, 320, 128] as const;
/** How long after the store the copies start: the send's answer goes first. */
const STORE_DELAY_MS = 250;
/** The header read to sniff a picture and find its EXIF orientation (APP1 sits at the front, at most 64 KB). */
const HEAD_BYTES = 64 * 1024 + 16;

const SHA256_RE = /^[0-9a-f]{64}$/;

/** The blob's hash an image route's ETag (`"<sha256>"`) names, or null. */
function shaOf(etag: string): string | null {
  const sha = etag.replace(/^W\//, "").replace(/"/g, "");
  return SHA256_RE.test(sha) ? sha : null;
}

/** The copy `to` wide kept on disk for the picture whose ETag is `etag`, or null. */
export function readStoredInboxImageCopy(inboxDirPath: string, etag: string, to: number): ScaledImage | null {
  const sha = shaOf(etag);
  if (!sha) return null;
  try {
    const path = inboxBlobCopyPath(inboxDirPath, sha, to);
    const bytes = new Uint8Array(readFileSync(path));
    const dims = readImageDimensions(bytes, "image/webp");
    // Its use, for the folder's limit (`trimInboxImageCopies`): a day's precision is enough, and spares a write per view.
    const now = Date.now();
    if (now - statSync(path).mtimeMs > 86_400_000) void utimes(path, now / 1000, now / 1000).catch(() => {});
    return dims ? { bytes, contentType: "image/webp", width: dims.width, height: dims.height } : null;
  } catch {
    return null;
  }
}

/** Keep a copy on disk, only while its blob is stored (a changed file on disk has no blob: its copy stays in memory). */
export function keepInboxImageCopy(inboxDirPath: string, etag: string, to: number, scaled: ScaledImage): void {
  const sha = shaOf(etag);
  if (!sha || !existsSync(inboxBlobPath(inboxDirPath, sha))) return;
  let temp: string | null = null;
  try {
    const target = inboxBlobCopyPath(inboxDirPath, sha, to);
    if (existsSync(target)) return;
    mkdirSync(inboxBlobCopiesDir(inboxDirPath), { recursive: true, mode: 0o700 });
    temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, scaled.bytes, { mode: 0o600 });
    renameSync(temp, target);
  } catch {
    // A copy is an optimisation: the route scales again next time. A half-written temp goes (the sweep takes any left).
    if (temp) {
      try {
        unlinkSync(temp);
      } catch {
        // Never written.
      }
    }
  }
}

/** The widths worth making for a stored picture now (none for a small, animated, vector or over-cap one). */
export function storedCopyWidths(blob: StoredImageBlob, contentType: string | null): number[] {
  if (!contentType || blob.width === undefined || blob.height === undefined) return [];
  if (blob.width * blob.height > MAX_REVIEW_IMAGE_PREVIEW_PIXELS) return [];
  return STORED_COPY_WIDTHS.filter((to) => inboxImageScales(contentType, blob.width, to, blob.size));
}

/** The first bytes of a file (its header), or null. */
function readHead(path: string, length: number): Uint8Array | null {
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const head = new Uint8Array(length);
    return head.subarray(0, readSync(fd, head, 0, length, 0));
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Make a stored picture's copies now (one after another), keeping each on disk. Everything that can say no is asked
 * before the picture is read whole: its recorded type, size and dimensions, the copies already kept, the file's size
 * on disk, and its header (the type sniffed again, and a JPEG turned a quarter by EXIF: the viewer lays a copy out at
 * the recorded size, which reads such a picture sideways, so it gets none).
 */
export async function makeInboxImageCopies(inboxDirPath: string, blob: StoredImageBlob): Promise<number> {
  const contentType = blob.media_type === "image/png" || blob.media_type === "image/jpeg" ? blob.media_type : null;
  const widths = storedCopyWidths(blob, contentType).filter((to) => !existsSync(inboxBlobCopyPath(inboxDirPath, blob.sha256, to)));
  if (widths.length === 0) return 0;
  const path = inboxBlobPath(inboxDirPath, blob.sha256);
  let bytes: Uint8Array;
  try {
    if (statSync(path).size !== blob.size) return 0;
    const head = readHead(path, HEAD_BYTES);
    if (!head || sniffImageContentType(head) !== contentType || imageQuarterTurned(head, contentType!)) return 0;
    bytes = new Uint8Array(await readFile(path));
  } catch {
    return 0;
  }
  const etag = `"${blob.sha256}"`;
  let made = 0;
  for (const to of widths) {
    const scaled = await scaleInboxImage(bytes, contentType!, to, etag);
    if (!scaled) break;
    keepInboxImageCopy(inboxDirPath, etag, to, scaled);
    made++;
  }
  return made;
}

/** At most this many pictures wait for their copies (an import of hundreds); past it, a picture's are made on its first request. */
export const COPIES_QUEUE_MAX = 128;
/**
 * The copies folder's limit: about 2,000 pictures' four copies (about 0.5 MB a picture). Over it, the copies used
 * longest ago go first (a copy's mtime is its last use, refreshed at most daily), down to 90%. A removed copy is made
 * again on its next request: the folder only saves time.
 */
export const COPIES_MAX_BYTES = 1024 ** 3;
/** The quiet pass over pictures stored before this job existed: once, this long after start, newest threads first. */
const BACKFILL_AFTER_MS = 30_000;
const BACKFILL_DAYS = 14;
const BACKFILL_MAX = 500;
/** The pass waits while a request came in this recently, or a timer ran this late (the loop is behind). */
const QUIET_MS = 500;
const LATE_MS = 20;

let lastRequestAt = 0;
/** Every request into the Inbox: the quiet pass gives way to it. */
export function noteInboxRequest(): void {
  lastRequestAt = performance.now();
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Until no request came in for `QUIET_MS` and a short timer runs on time; false once stopped. */
async function quiet(stopped: () => boolean): Promise<boolean> {
  while (!stopped()) {
    const asked = performance.now();
    await sleep(50);
    if (performance.now() - asked - 50 < LATE_MS && performance.now() - lastRequestAt >= QUIET_MS) return true;
    await sleep(QUIET_MS);
  }
  return false;
}

/** The copies folder's files, oldest use first, with its total size. Read in small steps: the folder can hold thousands. */
async function copiesOnDisk(inboxDirPath: string): Promise<{ files: { name: string; size: number; used: number }[]; bytes: number }> {
  const dir = inboxBlobCopiesDir(inboxDirPath);
  const names = await readdir(dir).catch(() => [] as string[]);
  const files: { name: string; size: number; used: number }[] = [];
  let bytes = 0;
  for (let i = 0; i < names.length; i += 64) {
    const batch = await Promise.all(names.slice(i, i + 64).filter((name) => INBOX_BLOB_COPY_RE.test(name)).map((name) => stat(join(dir, name)).then((st) => ({ name, size: st.size, used: st.mtimeMs }), () => null)));
    for (const file of batch) if (file) (files.push(file), (bytes += file.size));
  }
  return { files: files.sort((a, b) => a.used - b.used), bytes };
}

/** Bring the copies folder under its limit, least recently used first; returns its size after. */
export async function trimInboxImageCopies(inboxDirPath: string, max = COPIES_MAX_BYTES): Promise<number> {
  const { files, bytes } = await copiesOnDisk(inboxDirPath);
  let left = bytes;
  if (left <= max) return left;
  for (const file of files) {
    if (left <= max * 0.9) break;
    await unlink(join(inboxBlobCopiesDir(inboxDirPath), file.name)).then(() => (left -= file.size), () => {});
  }
  return left;
}

/** The pictures of threads active in the last `BACKFILL_DAYS`, newest thread and message first, each blob once. */
export function recentInboxPictures(store: InboxStore, now = Date.now()): StoredImageBlob[] {
  const since = now - BACKFILL_DAYS * 86_400_000;
  const threads: { id: string; at: number }[] = [];
  for (const id of store.threadIds()) {
    const ids = store.threadMessageIds(id);
    const at = Date.parse(store.message(ids[ids.length - 1] ?? id)?.created_at ?? "");
    if (at >= since) threads.push({ id, at });
  }
  threads.sort((a, b) => b.at - a.at);
  const seen = new Set<string>();
  const out: StoredImageBlob[] = [];
  for (const { id } of threads) {
    const ids = store.threadMessageIds(id);
    for (let i = ids.length - 1; i >= 0; i--) {
      const message = store.message(ids[i]!);
      for (const file of [...(message?.attachments ?? []), ...(message?.inline_images ?? [])]) {
        if (file.kind !== "image" || seen.has(file.sent_sha256)) continue;
        seen.add(file.sent_sha256);
        out.push({ sha256: file.sent_sha256, size: file.size, width: file.width, height: file.height, media_type: file.media_type });
        if (out.length >= BACKFILL_MAX) return out;
      }
    }
  }
  return out;
}

/**
 * Start making copies as pictures are stored; returns the stop. One picture at a time, each a short while after its
 * store, at most `COPIES_QUEUE_MAX` waiting. With `store`: once, after start, the same job makes the missing copies of
 * recent threads' pictures (`recentInboxPictures`), one at a time and only while the Inbox is quiet, and stops at the
 * folder's limit. A copy that exists is never made again, so a restart only finishes what is missing.
 */
export function makeInboxImageCopiesOnStore(store?: InboxStore): () => void {
  let queue: Promise<unknown> = Promise.resolve();
  let waiting = 0;
  let trimmedAt = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let stopped = false;
  const run = (inboxDirPath: string, blob: StoredImageBlob): Promise<number> => {
    waiting++;
    const done = queue.then(() => (stopped ? 0 : makeInboxImageCopies(inboxDirPath, blob))).catch(() => 0).finally(() => {
      // The queue ran dry: the folder is held to its limit (at most every 10 minutes; copies made on request count too).
      if (--waiting === 0 && !stopped && Date.now() - trimmedAt > 600_000) (trimmedAt = Date.now()), void trimInboxImageCopies(inboxDirPath).catch(() => 0);
    });
    queue = done;
    return done;
  };
  onInboxImageBlobStored((inboxDirPath, blob) => {
    if (stopped || blob.width === undefined || blob.width <= STORED_COPY_WIDTHS[STORED_COPY_WIDTHS.length - 1] || waiting + timers.size >= COPIES_QUEUE_MAX) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      void run(inboxDirPath, blob);
    }, STORE_DELAY_MS);
    timers.add(timer);
  });
  if (store) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      void (async () => {
        let bytes = await trimInboxImageCopies(store.dir);
        for (const blob of recentInboxPictures(store)) {
          if (bytes >= COPIES_MAX_BYTES || !(await quiet(() => stopped))) return;
          if ((await run(store.dir, blob)) === 0) continue;
          for (const to of STORED_COPY_WIDTHS) bytes += await stat(inboxBlobCopyPath(store.dir, blob.sha256, to)).then((st) => st.size, () => 0);
        }
        await trimInboxImageCopies(store.dir);
      })().catch(() => {});
    }, BACKFILL_AFTER_MS);
    timers.add(timer);
  }
  return () => {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    onInboxImageBlobStored(null);
  };
}
