/**
 * Code-review image preview (#1598): `GET /api/review-image`.
 *
 * Every decision lives here so the Bun server and the Pi mirror only do
 * transport: which requests are allowed (a file in the current patch, with no
 * hunks and an image extension), which side exists, the byte and pixel caps,
 * the content type (sniffed from magic bytes, never the extension), the image
 * header parse, the error mapping, and the response headers. The two servers
 * supply one thing each: how to read a side's bytes in their current mode.
 */

import {
  MAX_REVIEW_IMAGE_PREVIEW_BYTES,
  MAX_REVIEW_IMAGE_PREVIEW_PIXELS,
  isReviewImagePath,
  type LfsPointer,
} from "./diff-paths";
import { ReviewLfsMismatchError } from "./review-lfs";
import {
  type DiffSide,
  type FileBytesRead,
  type PatchFileEntry,
  type ReviewGitRuntime,
  findPatchFileEntry,
  readDiffSideBytes,
  validateFilePath,
} from "./review-core";
export { createLocalLfsImageReader } from "./review-lfs";
import { parseDiffToFiles } from "@plannotator/core/diff-files";

export const REVIEW_IMAGE_ENDPOINT = "/api/review-image";

/** Server-side ceiling on concurrent side reads (git spawns, gh/glab calls). */
export const REVIEW_IMAGE_READ_CONCURRENCY = 4;

export type ReviewImageErrorReason =
  | "unavailable"
  | "bad-request"
  | "not-in-diff"
  | "absent"
  | "missing"
  | "stale"
  | "too-large"
  | "not-image"
  | "lfs-pointer"
  | "lfs-mismatch"
  | "fetch-failed"
  | "aborted"
  /** `/api/review-markdown-image` only: the source climbs above the repository root. */
  | "outside-repo"
  /** `/api/review-markdown-image` only: the Markdown file does not show that image. */
  | "not-referenced";

export interface ReviewImageErrorBody {
  reason: ReviewImageErrorReason;
  error: string;
  /** Size in bytes, on `too-large` when the byte cap was the limit. */
  bytes?: number;
  /** Dimensions, on `too-large` when the pixel cap was the limit. */
  width?: number;
  height?: number;
}

/** A transport-neutral HTTP response the servers write out verbatim. */
export interface ReviewImageResponse {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array | string | null;
}

// --- Content sniffing ---------------------------------------------------------

const LFS_POINTER_PREFIX = "version https://git-lfs.github.com/spec/v1";

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.byteLength < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < Math.min(end, bytes.byteLength); i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/** True when the bytes are a Git LFS pointer rather than the file itself. */
export function isLfsPointer(bytes: Uint8Array): boolean {
  return ascii(bytes, 0, LFS_POINTER_PREFIX.length) === LFS_POINTER_PREFIX;
}

function isIsoBmffAvif(bytes: Uint8Array): boolean {
  if (ascii(bytes, 4, 8) !== "ftyp") return false;
  const boxSize = (bytes[0] << 24 | bytes[1] << 16 | bytes[2] << 8 | bytes[3]) >>> 0;
  const end = Math.min(boxSize || 32, bytes.byteLength, 64);
  const major = ascii(bytes, 8, 12);
  if (major === "avif" || major === "avis") return true;
  for (let offset = 16; offset + 4 <= end; offset += 4) {
    const brand = ascii(bytes, offset, offset + 4);
    if (brand === "avif" || brand === "avis") return true;
  }
  return false;
}

/**
 * SVG: UTF-8 text whose first element is `<svg`, after an optional BOM, XML
 * declaration, comments, processing instructions, and doctype. An HTML file
 * named `.svg` is rejected, so it can never be served as an image.
 */
function isSvg(bytes: Uint8Array): boolean {
  let text = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 64 * 1024));
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text.startsWith("<?", i)) {
      const end = text.indexOf("?>", i + 2);
      if (end === -1) return false;
      i = end + 2;
    } else if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end === -1) return false;
      i = end + 3;
    } else if (text.slice(i, i + 9).toUpperCase() === "<!DOCTYPE") {
      const bracket = text.indexOf("[", i);
      const close = text.indexOf(">", i);
      if (close === -1) return false;
      if (bracket !== -1 && bracket < close) {
        const subsetEnd = text.indexOf("]", bracket);
        if (subsetEnd === -1) return false;
        const after = text.indexOf(">", subsetEnd);
        if (after === -1) return false;
        i = after + 1;
      } else {
        i = close + 1;
      }
    } else {
      return /^<svg[\s>/]/.test(text.slice(i, i + 5));
    }
  }
  return false;
}

/** The image content type from magic bytes, or null when it is not an image we serve. */
export function sniffImageContentType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  const head6 = ascii(bytes, 0, 6);
  if (head6 === "GIF87a" || head6 === "GIF89a") return "image/gif";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (isIsoBmffAvif(bytes)) return "image/avif";
  if (ascii(bytes, 0, 2) === "BM" && bytes.byteLength >= 26) return "image/bmp";
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00]) && bytes.byteLength >= 22) return "image/x-icon";
  if (isSvg(bytes)) return "image/svg+xml";
  return null;
}

// --- Header dimensions ---------------------------------------------------------

export interface ImageDimensions {
  width: number;
  height: number;
}

const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u24le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8) | (b[o + 2] << 16);
const u32be = (b: Uint8Array, o: number) =>
  ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const i32le = (b: Uint8Array, o: number) =>
  b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24);

function jpegDimensions(b: Uint8Array): ImageDimensions | null {
  let offset = 2;
  while (offset + 9 < b.byteLength) {
    if (b[offset] !== 0xff) return null;
    const marker = b[offset + 1];
    if (marker === 0xff) {
      offset++;
      continue;
    }
    // Standalone markers carry no length.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = u16be(b, offset + 2);
    if (length < 2) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) return { height: u16be(b, offset + 5), width: u16be(b, offset + 7) };
    offset += 2 + length;
  }
  return null;
}

/**
 * A JPEG's EXIF Orientation (1 to 8; 1 when it has none), read from its APP1 header only. 5 to 8 turn the picture a
 * quarter: a browser (and `Bun.Image`, which orients by default) shows it with width and height swapped from the
 * frame's, which is what readImageDimensions reads.
 */
export function jpegOrientation(b: Uint8Array): number {
  let offset = 2;
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  while (offset + 4 < b.byteLength && b[offset] === 0xff) {
    const marker = b[offset + 1];
    if (marker === 0xda || marker === 0xd9) return 1;
    const length = u16be(b, offset + 2);
    if (length < 2) return 1;
    // APP1 "Exif\0\0", then a TIFF header (II or MM), IFD0's offset, and its 12-byte entries.
    if (marker === 0xe1 && ascii(b, offset + 4, offset + 10) === "Exif\0\0") {
      const tiff = offset + 10;
      const little = b[tiff] === 0x49;
      const u16 = (o: number) => (little ? u16le(b, o) : u16be(b, o));
      const u32 = (o: number) => (little ? (u16le(b, o) | (u16le(b, o + 2) << 16)) >>> 0 : u32be(b, o));
      const ifd = tiff + u32(tiff + 4);
      if (ifd + 2 > b.byteLength) return 1;
      const count = u16(ifd);
      for (let i = 0; i < count && ifd + 2 + i * 12 + 12 <= b.byteLength; i++) {
        const entry = ifd + 2 + i * 12;
        if (u16(entry) === 0x0112) {
          const value = u16(entry + 8);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    offset += 2 + length;
  }
  return 1;
}

/** Whether a picture is shown a quarter turned from its frame (a JPEG with EXIF Orientation 5 to 8): its recorded size reads sideways. */
export function imageQuarterTurned(bytes: Uint8Array, contentType: string): boolean {
  return contentType === "image/jpeg" && jpegOrientation(bytes) >= 5;
}

export const SVG_DEFAULT_SIZE: ImageDimensions = { width: 300, height: 150 };

function svgLength(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^\s*([0-9]*\.?[0-9]+)\s*(px)?\s*$/i.exec(value);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

const SVG_COMMENT = new RegExp("<!--[\\s\\S]*?-->", "g");

export function svgDimensions(b: Uint8Array): ImageDimensions {
  const text = new TextDecoder().decode(b.subarray(0, 8192)).replace(SVG_COMMENT, "");
  const tag = /<svg\b([^>]*)>/i.exec(text)?.[1] ?? "";
  const attr = (name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])(.*?)\\1`, "i").exec(tag)?.[2];
  const width = svgLength(attr("width"));
  const height = svgLength(attr("height"));
  const box = attr("viewBox")?.trim().split(/[\s,]+/).map(Number);
  const boxWidth = box && box.length === 4 && box[2]! > 0 ? box[2]! : null;
  const boxHeight = box && box.length === 4 && box[3]! > 0 ? box[3]! : null;
  if (width && height) return { width, height };
  if (width && boxWidth && boxHeight) return { width, height: Math.max(1, Math.round((width * boxHeight) / boxWidth)) };
  if (height && boxWidth && boxHeight) return { width: Math.max(1, Math.round((height * boxWidth) / boxHeight)), height };
  if (boxWidth && boxHeight) return { width: Math.max(1, Math.round(boxWidth)), height: Math.max(1, Math.round(boxHeight)) };
  return { ...SVG_DEFAULT_SIZE };
}

function avifDimensions(b: Uint8Array): ImageDimensions | null {
  const limit = Math.min(b.byteLength, 64 * 1024) - 16;
  for (let i = 0; i < limit; i++) {
    if (b[i] === 0x69 && b[i + 1] === 0x73 && b[i + 2] === 0x70 && b[i + 3] === 0x65) {
      return { width: u32be(b, i + 8), height: u32be(b, i + 12) };
    }
  }
  return null;
}

/**
 * Dimensions from the image header, read from the first bytes only. Null when
 * the format has no fixed raster size (SVG) or the header is truncated; the
 * caller then serves without the pixel guard (the browser decodes at display
 * size for SVG).
 */
export function readImageDimensions(bytes: Uint8Array, contentType: string): ImageDimensions | null {
  const b = bytes;
  let dims: ImageDimensions | null = null;
  switch (contentType) {
    case "image/png":
      if (b.byteLength >= 24 && ascii(b, 12, 16) === "IHDR") dims = { width: u32be(b, 16), height: u32be(b, 20) };
      break;
    case "image/gif":
      if (b.byteLength >= 10) dims = { width: u16le(b, 6), height: u16le(b, 8) };
      break;
    case "image/jpeg":
      dims = jpegDimensions(b);
      break;
    case "image/webp": {
      const chunk = ascii(b, 12, 16);
      if (chunk === "VP8 " && b.byteLength >= 30) {
        dims = { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
      } else if (chunk === "VP8L" && b.byteLength >= 25 && b[20] === 0x2f) {
        dims = {
          width: 1 + (((b[22] & 0x3f) << 8) | b[21]),
          height: 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)),
        };
      } else if (chunk === "VP8X" && b.byteLength >= 30) {
        dims = { width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
      }
      break;
    }
    case "image/avif":
      dims = avifDimensions(b);
      break;
    case "image/bmp": {
      const headerSize = b.byteLength >= 18 ? (b[14] | (b[15] << 8) | (b[16] << 16) | (b[17] << 24)) : 0;
      if (headerSize === 12 && b.byteLength >= 22) dims = { width: u16le(b, 18), height: u16le(b, 20) };
      else if (headerSize >= 40 && b.byteLength >= 26) dims = { width: Math.abs(i32le(b, 18)), height: Math.abs(i32le(b, 22)) };
      break;
    }
    case "image/svg+xml":
      dims = svgDimensions(b);
      break;
    case "image/x-icon":
      if (b.byteLength >= 8) dims = { width: b[6] || 256, height: b[7] || 256 };
      break;
  }
  return dims && dims.width > 0 && dims.height > 0 ? dims : null;
}

// --- Concurrency -----------------------------------------------------------------

/** Thrown for work whose request went away before it ran. */
export class ReviewImageAbortError extends Error {
  constructor() {
    super("The image request was aborted");
    this.name = "AbortError";
  }
}

/** Throw when the request that asked for this work is already gone. */
export function throwIfReviewImageAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ReviewImageAbortError();
}

/**
 * A FIFO semaphore: at most `limit` tasks run at once. A task whose `signal`
 * aborts while it is still queued leaves the queue without ever running, so a
 * burst of cards scrolled past cannot hold the slots (and the `gh api` quota)
 * that the card now on screen is waiting for.
 */
export function createConcurrencyLimiter(limit: number) {
  let active = 0;
  const queue: Array<{ start: () => void; cancel: () => void; signal?: AbortSignal }> = [];
  const pump = () => {
    while (active < limit && queue.length > 0) {
      const entry = queue.shift()!;
      if (entry.signal?.aborted) entry.cancel();
      else entry.start();
    }
  };
  return function run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new ReviewImageAbortError());
        return;
      }
      const onAbort = () => {
        const index = queue.indexOf(entry);
        if (index !== -1) {
          queue.splice(index, 1);
          reject(new ReviewImageAbortError());
        }
      };
      const entry = {
        signal,
        cancel: () => {
          signal?.removeEventListener("abort", onAbort);
          reject(new ReviewImageAbortError());
        },
        start: () => {
          signal?.removeEventListener("abort", onAbort);
          active++;
          task()
            .then(resolve, reject)
            .finally(() => {
              active--;
              pump();
            });
        },
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      queue.push(entry);
      pump();
    });
  };
}

// --- Side readers shared by both servers ----------------------------------------

/**
 * PR layer mode: read from the local checkout first (fixed merge-base / head
 * commits, never the pool's worktree, which agents may edit), and fall back to
 * the platform API when the checkout is not ready or lacks the object (the
 * warmup's base fetch is shallow and best effort).
 */
export async function readPRImageSide(options: {
  gitRuntime: ReviewGitRuntime;
  poolCwd?: string;
  oldSha: string;
  headSha: string;
  side: DiffSide;
  filePath: string;
  oldPath?: string;
  maxBytes: number;
  fetchBytes: (sha: string, path: string, maxBytes: number) => Promise<FileBytesRead>;
  /** The request's abort signal: no platform call is made for a request that is gone. */
  signal?: AbortSignal;
}): Promise<FileBytesRead> {
  const sha = options.side === "old" ? options.oldSha : options.headSha;
  const path = options.side === "old" ? options.oldPath ?? options.filePath : options.filePath;
  if (options.poolCwd) {
    const local = await readDiffSideBytes(
      options.gitRuntime,
      { kind: "object", rev: sha, path },
      options.maxBytes,
      options.poolCwd,
    );
    if (local.kind === "ok" || local.kind === "too-large") return local;
  }
  throwIfReviewImageAborted(options.signal);
  return options.fetchBytes(sha, path, options.maxBytes);
}

// --- The request -------------------------------------------------------------------

export interface ReviewImageRequest {
  /** Query parameters of the request (`path`, `side`, `snapshot`). */
  params: URLSearchParams;
  /** `If-None-Match` request header, for the 304 path. */
  ifNoneMatch?: string | null;
  /** False for static-patch and P4 sessions: nothing is ever read. */
  available: boolean;
  /** The session's current patch; only its files are servable. */
  patch: string;
  /** Whether `snapshot` names the snapshot the server is serving right now. */
  isCurrentSnapshot: (snapshot: string) => boolean;
  /** Aborts when the client goes away; queued and not-yet-started reads are dropped. */
  signal?: AbortSignal;
  /**
   * Read one side in the server's current mode. `filePath` / `oldPath` are the
   * chunk's own display paths (the client never supplies the old path).
   */
  readSide: (
    side: DiffSide,
    filePath: string,
    oldPath: string | undefined,
    maxBytes: number,
    signal?: AbortSignal,
  ) => Promise<FileBytesRead>;
  readLfsSide?: (pointer: LfsPointer, side: DiffSide, filePath: string, oldPath: string | undefined, signal?: AbortSignal) => Promise<FileBytesRead>;
}

const IMAGE_RESPONSE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

/** A JSON refusal with the image routes' no-store / nosniff headers. */
export function reviewImageErrorResponse(status: number, body: ReviewImageErrorBody): ReviewImageResponse {
  return {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
    body: JSON.stringify(body),
  };
}

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const SVG_PATH = /\.svg$/i;

function isEligibleEntry(entry: PatchFileEntry): boolean {
  if (SVG_PATH.test(entry.newPath ?? "") || SVG_PATH.test(entry.oldPath ?? "")) return true;
  return !entry.hasHunks && (isReviewImagePath(entry.newPath) || isReviewImagePath(entry.oldPath));
}

/** Resolve one `GET /api/review-image` request to a transport-neutral response. */
export async function handleReviewImageRequest(request: ReviewImageRequest): Promise<ReviewImageResponse> {
  if (!request.available) {
    return reviewImageErrorResponse(400, { reason: "unavailable", error: "Image preview is unavailable for this review" });
  }
  const path = request.params.get("path");
  const side = request.params.get("side");
  const snapshot = request.params.get("snapshot");
  if (!path || (side !== "old" && side !== "new") || !snapshot) {
    return reviewImageErrorResponse(400, { reason: "bad-request", error: "Expected path, side=old|new and snapshot" });
  }
  if (!request.isCurrentSnapshot(snapshot)) {
    return reviewImageErrorResponse(409, { reason: "stale", error: "Diff snapshot is stale; refresh the review" });
  }

  const entry = findPatchFileEntry(request.patch, path);
  const lfsEntry = entry?.lfsPointers && request.readLfsSide && (isReviewImagePath(entry.newPath) || isReviewImagePath(entry.oldPath));
  if (!entry || (!isEligibleEntry(entry) && !lfsEntry)) {
    return reviewImageErrorResponse(404, { reason: "not-in-diff", error: "No previewable image by that path in this diff" });
  }
  const sidePath = side === "old" ? entry.oldPath : entry.newPath;
  if (!sidePath) {
    return reviewImageErrorResponse(404, { reason: "absent", error: `This file has no ${side === "old" ? "before" : "after"} version` });
  }
  try {
    validateFilePath(sidePath);
    if (entry.newPath) validateFilePath(entry.newPath);
  } catch {
    return reviewImageErrorResponse(404, { reason: "not-in-diff", error: "Invalid file path" });
  }

  let read: FileBytesRead;
  try {
    if (entry.lfsPointers && request.readLfsSide) {
      if (entry.lfsPointers.old?.oid === entry.lfsPointers.new?.oid) {
        return { status: 204, headers: { "Cache-Control": "no-store" }, body: null };
      }
      const pointer = entry.lfsPointers[side];
      if (!pointer) return reviewImageErrorResponse(404, { reason: "absent", error: "This side has no image" });
      read = await request.readLfsSide(pointer, side, entry.newPath ?? sidePath, entry.oldPath, request.signal);
    } else {
      // The display path keys the new side; a deleted file's only path is its old one.
      read = await request.readSide(
        side,
        entry.newPath ?? sidePath,
        entry.oldPath,
        MAX_REVIEW_IMAGE_PREVIEW_BYTES,
        request.signal,
      );
    }
    if (request.signal?.aborted) throw new ReviewImageAbortError();
    if (!request.isCurrentSnapshot(snapshot)) return reviewImageErrorResponse(409, { reason: "stale", error: "Diff snapshot is stale; refresh the review" });
    if (lfsEntry && read.kind === "missing") return reviewImageErrorResponse(415, { reason: "lfs-pointer", error: "The Git LFS image is not available locally" });
  } catch (error) {
    if (error instanceof ReviewImageAbortError || request.signal?.aborted) {
      // Nobody is listening; the status only matters to logs.
      return reviewImageErrorResponse(499, { reason: "aborted", error: "The request was aborted" });
    }
    return reviewImageErrorResponse(502, {
      reason: error instanceof ReviewLfsMismatchError ? "lfs-mismatch" : "fetch-failed",
      error: error instanceof Error ? error.message : "Failed to read the image",
    });
  }

  return reviewImageBytesResponse(read, request.ifNoneMatch);
}

/**
 * The image answer for bytes a side reader returned: the read's own refusals,
 * the byte and pixel caps, the LFS-pointer refusal, the magic-byte content
 * type, the dimension headers, and the sandboxed response headers (with the
 * ETag / 304 path). Shared by `/api/review-image` and the Markdown preview's
 * `/api/review-markdown-image`, so both answer an image exactly alike.
 */
export function reviewImageBytesResponse(
  read: FileBytesRead,
  ifNoneMatch?: string | null,
): ReviewImageResponse {
  switch (read.kind) {
    case "unavailable":
      return reviewImageErrorResponse(400, { reason: "unavailable", error: "Image preview is unavailable for this review" });
    case "missing":
      return reviewImageErrorResponse(404, { reason: "missing", error: "The file could not be found at this version" });
    case "too-large":
      return reviewImageErrorResponse(413, {
        reason: "too-large",
        error: `The file is larger than ${formatMegabytes(MAX_REVIEW_IMAGE_PREVIEW_BYTES)}`,
        bytes: read.size,
      });
  }

  const bytes = read.bytes;
  if (bytes.byteLength > MAX_REVIEW_IMAGE_PREVIEW_BYTES) {
    return reviewImageErrorResponse(413, {
      reason: "too-large",
      error: `The file is larger than ${formatMegabytes(MAX_REVIEW_IMAGE_PREVIEW_BYTES)}`,
      bytes: bytes.byteLength,
    });
  }
  if (isLfsPointer(bytes)) {
    return reviewImageErrorResponse(415, { reason: "lfs-pointer", error: "The file is stored in Git LFS" });
  }
  const contentType = sniffImageContentType(bytes);
  if (!contentType) {
    return reviewImageErrorResponse(415, { reason: "not-image", error: "The file is not a recognized image format" });
  }
  const dims = readImageDimensions(bytes, contentType);
  if (dims && dims.width * dims.height > MAX_REVIEW_IMAGE_PREVIEW_PIXELS) {
    return reviewImageErrorResponse(413, {
      reason: "too-large",
      error: `The image is ${dims.width} × ${dims.height} px, over the preview limit`,
      width: dims.width,
      height: dims.height,
    });
  }

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": "private, no-cache",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": IMAGE_RESPONSE_CSP,
    "Cross-Origin-Resource-Policy": "same-origin",
    ...(read.etag ? { ETag: read.etag } : {}),
    ...(dims ? { "X-Image-Width": String(dims.width), "X-Image-Height": String(dims.height) } : {}),
  };
  if (read.etag && ifNoneMatch && ifNoneMatch === read.etag) {
    const { "Content-Length": _length, ...rest } = headers;
    return { status: 304, headers: rest, body: null };
  }
  return { status: 200, headers, body: bytes };
}

export const REVIEW_IMAGE_SIZES_ENDPOINT = "/api/review-image-sizes";
export const MAX_REVIEW_IMAGE_SIZE_FILES = 48;

export interface ReviewImageSideSize {
  bytes: number;
  width?: number;
  height?: number;
  /** On the `new` side only: byte-for-byte the `old` side (the card shows one picture, "contents unchanged"). */
  same?: true;
  /** A Git LFS side with no verified object in the local cache: it cannot be shown. */
  unavailable?: true;
}

export type ReviewImageSizes = Record<string, Partial<Record<DiffSide, ReviewImageSideSize>>>;

/**
 * Reads of Git LFS object sizes by a `readLfsSide`, by object id: the id names
 * the bytes, so a verified answer (size and SHA-256 checked against the
 * pointer) holds for every later payload. The read itself is kept, not only its
 * answer, so the sizes sent with the diff and the sizes route share one read
 * per object even while it runs. A read that verifies nothing is dropped, so a
 * later request reads again. Kept per reader, so a server passes the same
 * `readLfsSide` for every request of its session.
 */
const lfsSizeReads = new WeakMap<NonNullable<ReviewImageRequest["readLfsSide"]>, Map<string, Promise<ReviewImageSideSize>>>();
const MAX_LFS_SIZE_READS = 1024;

function sizeOf(bytes: Uint8Array): ReviewImageSideSize {
  const contentType = sniffImageContentType(bytes);
  const dims = contentType ? readImageDimensions(bytes, contentType) : null;
  return { bytes: bytes.byteLength, ...(dims ? { width: dims.width, height: dims.height } : {}) };
}

/**
 * One side's size, with its bytes when they were read here (an ordinary file),
 * so the caller can tell a byte-for-byte unchanged side. A Git LFS side carries
 * no bytes: its entry is eligible only when the object ids differ.
 */
async function sideSize(request: Pick<ReviewImageRequest, "signal" | "readSide" | "readLfsSide">, entry: PatchFileEntry, side: DiffSide): Promise<{ size: ReviewImageSideSize; bytes?: Uint8Array } | null> {
  const sidePath = side === "old" ? entry.oldPath : entry.newPath;
  if (!sidePath) return null;
  try {
    validateFilePath(sidePath);
    if (entry.lfsPointers) {
      const pointer = entry.lfsPointers[side];
      if (!pointer || !request.readLfsSide) return null;
      if (pointer.size > MAX_REVIEW_IMAGE_PREVIEW_BYTES) return { size: { bytes: pointer.size } };
      const readLfsSide = request.readLfsSide;
      let reads = lfsSizeReads.get(readLfsSide);
      if (!reads) lfsSizeReads.set(readLfsSide, (reads = new Map()));
      const running = reads.get(pointer.oid);
      if (running) return { size: await running };
      // Only a verified read answers: the reader checks size and SHA-256 before it returns bytes.
      // Shared by every request that asks for this object, so no one request's abort ends it.
      // A side with no verified object says so: its image read fails the same check, so the page draws its final state at once.
      const unavailable: ReviewImageSideSize = { bytes: pointer.size, unavailable: true };
      const read = readLfsSide(pointer, side, entry.newPath ?? sidePath, entry.oldPath, undefined).then(
        (result): ReviewImageSideSize => (result.kind === "too-large" ? { bytes: result.size } : result.kind === "ok" ? sizeOf(result.bytes) : unavailable),
        () => unavailable,
      );
      if (reads.size >= MAX_LFS_SIZE_READS) reads.delete(reads.keys().next().value as string);
      reads.set(pointer.oid, read);
      const size = await read;
      if (size.unavailable && reads.get(pointer.oid) === read) reads.delete(pointer.oid);
      return { size };
    }
    const read = await request.readSide(side, entry.newPath ?? sidePath, entry.oldPath, MAX_REVIEW_IMAGE_PREVIEW_BYTES, request.signal);
    if (read.kind === "too-large") return { size: { bytes: read.size } };
    if (read.kind !== "ok") return null;
    return { size: sizeOf(read.bytes), bytes: read.bytes };
  } catch {
    return null;
  }
}

function sameBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

export const REVIEW_IMAGE_SIZES_BUDGET_MS = 250;

type ReviewImageSizesSource = Pick<ReviewImageRequest, "available" | "patch" | "signal" | "readSide" | "readLfsSide">;

/** A changed Git LFS image the preview would show (not one whose object id stayed the same). */
const isLfsImageEntry = (entry: PatchFileEntry): boolean =>
  !!entry.lfsPointers
  && entry.lfsPointers.old?.oid !== entry.lfsPointers.new?.oid
  && (isReviewImagePath(entry.newPath) || isReviewImagePath(entry.oldPath));

function eligibleImageEntries(patch: string, lfs: boolean): PatchFileEntry[] {
  return parseDiffToFiles(patch)
    .map((file) => findPatchFileEntry(patch, file.path))
    .filter((entry): entry is PatchFileEntry => !!entry && (entry.lfsPointers ? lfs && isLfsImageEntry(entry) : isEligibleEntry(entry)))
    .slice(0, MAX_REVIEW_IMAGE_SIZE_FILES);
}

/** Reads every eligible entry's sizes; each entry is written into `sizes` as soon as its own reads finish. */
function readImageSizesInto(source: ReviewImageSizesSource, entries: PatchFileEntry[], sizes: ReviewImageSizes): Promise<unknown>[] {
  return entries.map(async (entry) => {
    const [old, next] = await Promise.all([sideSize(source, entry, "old"), sideSize(source, entry, "new")]);
    const same = sameBytes(old?.bytes, next?.bytes);
    if (old || next) sizes[entry.path] = { ...(old ? { old: old.size } : {}), ...(next ? { new: same ? { ...next.size, same: true as const } : next.size } : {}) };
  });
}

export async function collectReviewImageSizes(source: ReviewImageSizesSource): Promise<ReviewImageSizes> {
  const sizes: ReviewImageSizes = {};
  if (!source.available) return sizes;
  await Promise.all(readImageSizesInto(source, eligibleImageEntries(source.patch, !!source.readLfsSide), sizes));
  return sizes;
}

/**
 * The sizes sent with the diff, within `budgetMs`. Every entry whose reads
 * finished in time is sent; when some did not (a slow Git LFS read), the
 * answer says so with `imageSizesPartial` (alone when none did) and the page
 * asks the sizes route, which shares the reads still running, for the rest.
 */
export async function reviewImageSizesAdvert(source: ReviewImageSizesSource, budgetMs = REVIEW_IMAGE_SIZES_BUDGET_MS): Promise<{ imageSizes?: ReviewImageSizes; imageSizesPartial?: true }> {
  const entries = source.available ? eligibleImageEntries(source.patch, !!source.readLfsSide) : [];
  if (entries.length === 0) return {};
  const sizes: ReviewImageSizes = {};
  let unfinished = entries.length;
  const reads = readImageSizesInto(source, entries, sizes).map((read) => read.catch(() => undefined).finally(() => {
    unfinished--;
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
  });
  await Promise.race([Promise.all(reads), late]);
  if (timer) clearTimeout(timer);
  if (unfinished === 0) return { imageSizes: sizes };
  // Nothing read in time still says the rest follows: a refreshed page that holds an older answer then asks the route.
  const ready = Object.keys(sizes).length > 0 ? { ...sizes } : null;
  return ready ? { imageSizes: ready, imageSizesPartial: true } : { imageSizesPartial: true };
}

export async function handleReviewImageSizesRequest(request: Omit<ReviewImageRequest, "ifNoneMatch">): Promise<ReviewImageResponse> {
  const json = (status: number, body: unknown): ReviewImageResponse => ({
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    body: JSON.stringify(body),
  });
  if (!request.available) return json(200, { sizes: {} });
  const snapshot = request.params.get("snapshot");
  if (!snapshot) return json(400, { reason: "bad-request", error: "Expected snapshot" });
  if (!request.isCurrentSnapshot(snapshot)) return json(409, { reason: "stale", error: "Diff snapshot is stale; refresh the review" });
  return json(200, { sizes: await collectReviewImageSizes(request) });
}
