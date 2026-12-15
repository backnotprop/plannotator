/**
 * Plannotator Inbox: the smaller copies of a picture blob kept on disk (`blob-copies/`, packages/shared/inbox/
 * blob-copies.ts), so the viewer's first look at a picture draws a copy at about the size it shows it instead of
 * waiting for the Inbox to scale the original (or decoding a 4K original to draw it 700 pixels wide).
 *
 * Made when a picture is stored (an agent's send, an upload), off the request: a short while after, one picture at a
 * time, through the same two-at-once scaler the image routes use. Not made for a picture too small to gain from it,
 * an SVG, a GIF, an animated PNG, or one past the scaler's byte or pixel cap. Made on first request otherwise (the
 * route then keeps it here too). Removed with the blob (removeOrphanInboxBlobCopies).
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { inboxBlobCopiesDir, inboxBlobCopyPath, onInboxImageBlobStored, type StoredImageBlob } from "@plannotator/shared/inbox/blob-copies";
import { MAX_REVIEW_IMAGE_PREVIEW_PIXELS } from "@plannotator/shared/diff-paths";
import { imageQuarterTurned, readImageDimensions, sniffImageContentType } from "@plannotator/shared/review-image";
import { inboxImageScales, scaleInboxImage, type ScaledImage } from "./inbox-image-scale";

/**
 * The copies made when a picture is stored: the viewer's (a desktop, then a phone), then the gallery's. A tile's icon (128 wide) is made
 * on its first request and kept on disk too (the route keeps every copy it makes): tiles are the most drawn, a few KB
 * each, and the scaler's memory cache does not outlive a restart.
 */
export const STORED_COPY_WIDTHS = [1600, 800, 640, 480] as const;
/** A picture no wider than this is drawn from its original everywhere, so it gets no copy. */
const COPIED_PAST = 800;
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
    const bytes = new Uint8Array(readFileSync(inboxBlobCopyPath(inboxDirPath, sha, to)));
    const dims = readImageDimensions(bytes, "image/webp");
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
  if (blob.width <= COPIED_PAST || blob.width * blob.height > MAX_REVIEW_IMAGE_PREVIEW_PIXELS) return [];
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
    bytes = new Uint8Array(readFileSync(path));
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

/** Start making copies as pictures are stored; returns the stop. One picture at a time, each a short while after its store. */
export function makeInboxImageCopiesOnStore(): () => void {
  let queue: Promise<unknown> = Promise.resolve();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let stopped = false;
  onInboxImageBlobStored((inboxDirPath, blob) => {
    if (stopped || blob.width === undefined || blob.width <= COPIED_PAST) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      queue = queue.then(() => (stopped ? 0 : makeInboxImageCopies(inboxDirPath, blob))).catch(() => 0);
    }, STORE_DELAY_MS);
    timers.add(timer);
  });
  return () => {
    stopped = true;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    onInboxImageBlobStored(null);
  };
}
