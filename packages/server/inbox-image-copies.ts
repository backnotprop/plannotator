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
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { inboxBlobCopiesDir, inboxBlobCopyPath, onInboxImageBlobStored, type StoredImageBlob } from "@plannotator/shared/inbox/blob-copies";
import { MAX_REVIEW_IMAGE_PREVIEW_PIXELS } from "@plannotator/shared/diff-paths";
import { readImageDimensions, sniffImageContentType } from "@plannotator/shared/review-image";
import { inboxImageScales, scaleInboxImage, type ScaledImage } from "./inbox-image-scale";

/** The copies made when a picture is stored: the viewer's (a desktop, then a phone). Tiles' icons stay on first request. */
export const STORED_COPY_WIDTHS = [1600, 800] as const;
/** How long after the store the copies start: the send's answer goes first. */
const STORE_DELAY_MS = 250;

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
  try {
    const target = inboxBlobCopyPath(inboxDirPath, sha, to);
    if (existsSync(target)) return;
    mkdirSync(inboxBlobCopiesDir(inboxDirPath), { recursive: true, mode: 0o700 });
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, scaled.bytes, { mode: 0o600 });
    renameSync(temp, target);
  } catch {
    // A copy is an optimisation: the route scales again next time.
  }
}

/** The widths worth making for a stored picture now (none for a small, animated, vector or over-cap one). */
export function storedCopyWidths(blob: StoredImageBlob, contentType: string | null): number[] {
  if (!contentType || blob.width === undefined || blob.height === undefined) return [];
  if (blob.width * blob.height > MAX_REVIEW_IMAGE_PREVIEW_PIXELS) return [];
  return STORED_COPY_WIDTHS.filter((to) => inboxImageScales(contentType, blob.width, to, blob.size));
}

/** Make a stored picture's copies now (one after another), keeping each on disk. */
export async function makeInboxImageCopies(inboxDirPath: string, blob: StoredImageBlob): Promise<number> {
  const path = inboxBlobPath(inboxDirPath, blob.sha256);
  let bytes: Uint8Array;
  try {
    if (statSync(path).size !== blob.size) return 0;
    bytes = new Uint8Array(readFileSync(path));
  } catch {
    return 0;
  }
  const etag = `"${blob.sha256}"`;
  const contentType = sniffImageContentType(bytes.subarray(0, 64));
  let made = 0;
  for (const to of storedCopyWidths(blob, contentType)) {
    if (existsSync(inboxBlobCopyPath(inboxDirPath, blob.sha256, to))) continue;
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
    if (stopped || blob.width === undefined || blob.width <= STORED_COPY_WIDTHS[STORED_COPY_WIDTHS.length - 1]) return;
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
