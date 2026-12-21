/**
 * Plannotator Inbox: files the person uploads from the window for a thread
 * they start (compose, "send a new message to a connected agent") or a reply
 * (pasted into the reply box).
 *
 *   inbox/uploads/pending/<upl_id>.json   an upload not sent yet; a draft may name it
 *   inbox/uploads/<att_id>/<name>         a sent upload: a read-only copy of its blob
 *   inbox/blobs/<sha256>                  the bytes, in the store agents' files use
 *
 * Agents attach paths; the person uploads bytes. Both end as the same
 * `InboxAttachment` record, so the window's tiles, viewers, download route and
 * the phone door carry an upload unchanged. At send each upload becomes a
 * real file with its real name (a copy of the blob, a clone where the
 * filesystem has them, never a hard link), so the agent can open it; it is
 * read-only, so it reads as the version sent.
 *
 * Rules: the name is a plain file name (no path separator, no control
 * character, at most 255 bytes) outside the dotenv family; the body is
 * streamed, never held whole, and at most INBOX_UPLOAD_MAX_BYTES (under the
 * Inbox's 128 MiB request bound: no chunked protocol, owner's "don't
 * overengineer"). The kind is decided by the same rules as an agent's file.
 * An upload no draft names is swept after INBOX_UPLOAD_KEEP_MS.
 */

import { reviewAnchorBlock, reviewBatchBlock, reviewFollowUpLine, type InboxReviewAnchor } from "@plannotator/core/review-threads";
import { INBOX_ROWS_ASK_BLOCK, inboxSentFromLine } from "@plannotator/core/inbox-types";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { copyFile, open, readdir, readFile, stat, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import {
  inboxAttachmentId,
  inboxAttachmentNameRefusal,
  inboxBoardRequestBlock,
  INBOX_DECISION_ASK_BLOCK,
  inboxId,
  INBOX_UPLOAD_MAX_BYTES,
  isInboxId,
  THREAD_NAME_BIDI,
  THREAD_NAME_CONTROL,
  type InboxAttachment,
  type InboxReplySketch,
  type InboxReplyViewing,
  type InboxUpload,
} from "@plannotator/core/inbox-types";
import { cutText } from "@plannotator/core/inbox-questions";
import { inboxImageBlobStored, removeOrphanInboxBlobCopies, removeOrphanInboxBlobCopiesAsync } from "./blob-copies";
import { decideInboxAttachmentKind, inboxAttachmentCurrentInfo, inboxBlobPath, inboxBlobsDir, sentDiagramIdentity, openInboxAttachmentVersion, scanInboxFile } from "./attachments";
import { InboxError } from "./schema";

export const INBOX_UPLOADS_DIR = "uploads";

/** The name the window gives a long paste it attaches (packages/inbox/compose/pastedText.ts pastedTextName). */
const PASTED_TEXT_NAME = /^pasted-text-[^/\\]+\.txt$/;

/**
 * The lines an agent reads under a message's words for the files the person
 * attached, each with its path so the agent can open it: `Attached: name (path)`.
 * Empty when it carries none. The wake appends them; read_thread gives the attachment records.
 */
export function inboxAttachedLines(message: { attachments?: readonly InboxAttachment[] | null }): string {
  return (message.attachments ?? []).map((attachment) => `Attached: ${attachment.name} (${attachment.path})`).join("\n");
}

/** The longest file name `inboxViewingLine` prints; a longer one is cut. */
const VIEWING_NAME_MAX = 120;
/** The longest time `inboxViewingLine` prints. */
const VIEWING_TIME_MAX = 24;
/** A time as the window words it (`whenTime`, always en-US): "8:47 PM", "Nov 5, 8:47 PM", "Nov 5, 2025, 8:47 PM". It is the one part of the line outside its quotes. */
export const INBOX_VIEWING_TIME = /^(?:[A-Z][a-z]{2} \d{1,2}, (?:\d{4}, )?)?\d{1,2}:\d{2} [AP]M$/;

/**
 * A file name or a time for `inboxViewingLine`: text anyone can write (an agent names its files, a page names its links)
 * going into an agent's prompt. One line, no controls or invisible format characters, no backtick to close the quote around it, a sane length.
 */
export function inboxViewingText(text: string, max = VIEWING_NAME_MAX): string {
  const line = text
    .replace(/\p{Cf}/gu, "")
    .replace(new RegExp(THREAD_NAME_CONTROL.source, "g"), " ")
    .replace(/\s+/g, " ")
    .replace(/`/g, "'")
    .trim();
  return cutText(line, max);
}

/**
 * The one line an agent reads for a reply sent from full screen's floating box: what was on screen. It explains itself
 * and is no more than that: never a pick, an annotation or an answer. Empty when the reply has none.
 */
export function inboxViewingLine(message: { viewing?: InboxReplyViewing | null }): string {
  const viewing = message.viewing;
  // A record of another shape (a newer Inbox wrote it) must not take the session's poll or read_thread down with it.
  if (!viewing || typeof viewing.name !== "string" || typeof viewing.message_id !== "string") return "";
  const name = inboxViewingText(viewing.name) || "a file";
  const page = typeof viewing.page === "string" ? inboxViewingText(viewing.page) : "";
  const time = typeof viewing.time === "string" ? inboxViewingText(viewing.time, VIEWING_TIME_MAX) : "";
  const from = `the ${time ? `${time} ` : ""}message ${inboxViewingText(viewing.message_id)}`;
  const what = page ? `\`${page}\`, linked from \`${name}\` in ${from}` : `\`${name}\`${viewing.as_sent ? " as first sent" : ""}, from ${from}`;
  return `(They sent this while viewing ${what}.)`;
}

/**
 * The one line an agent is handed with a reply sent from the thread's canvas, under what the person drew or picked:
 * where the how-to is (`plannotator inbox canvas --help`). Words agents act on: the owner's to approve.
 */
export const INBOX_CANVAS_REPLY_HOW = "(To read or change the canvas: plannotator inbox canvas --help)";

/**
 * What an agent reads for a reply sent from the thread's canvas (prototype): that it came from the canvas and at
 * which revision, the things the person drew or picked, one line each as `plannotator inbox canvas` reads them, and
 * where the how-to is (`INBOX_CANVAS_REPLY_HOW`). The pictures are the reply's attachments. Empty when the reply has none.
 */
export function inboxSketchBlock(message: { thread_id?: string; sketch?: InboxReplySketch | null }): string {
  const sketch = message.sketch;
  // A record of another shape must not take the session's poll or read_thread down with it.
  if (!sketch || typeof sketch.reading !== "string" || !Number.isInteger(sketch.rev) || !Array.isArray(sketch.things)) return "";
  const count = sketch.things.length;
  const head =
    sketch.kind === "selection"
      ? `(Sent from this thread's canvas, rev ${sketch.rev}. They selected ${count === 1 ? "one thing" : `${count} things`} on it and ask you to work on ${count === 1 ? "it" : "them"}; the attached picture shows only ${count === 1 ? "it" : "them"}.)`
      : `(Sent from this thread's canvas, rev ${sketch.rev}: what they drew, as text. The attached pictures show it.)`;
  return [head, sketch.reading.trimEnd(), message.thread_id ? INBOX_CANVAS_REPLY_HOW : ""].filter(Boolean).join("\n");
}

/**
 * The words an agent reads for a person's message: its body, then `inboxViewingLine`, then
 * `inboxSentFromLine` (written away from this computer), then `inboxSketchBlock` (sent from the thread's canvas),
 * then `inboxAttachedLines`, then, on a message sent with compose's Board chip on,
 * the Board request (`inboxBoardRequestBlock`), or on an Ask from Decision data its
 * instructions (`INBOX_DECISION_ASK_BLOCK`). The stored body never holds them.
 */
export function inboxBodyForAgent(message: {
  body: string;
  thread_id?: string;
  attachments?: readonly InboxAttachment[] | null;
  board_request?: true;
  decision_ask?: true;
  rows_ask?: true;
  viewing?: InboxReplyViewing | null;
  sent_from?: unknown;
  sketch?: InboxReplySketch | null;
  id?: string;
  review_anchor?: InboxReviewAnchor | null;
}, batch: readonly { id: string; body: string; review_anchor?: InboxReviewAnchor | null }[] = [], within: InboxReviewAnchor | null = null): string {
  const review = message.id
    ? batch.length > 0
      ? reviewBatchBlock({ id: message.id }, batch)
      : message.review_anchor
        ? reviewAnchorBlock({ id: message.id, review_anchor: message.review_anchor })
        : reviewFollowUpLine({ id: message.id }, within)
    : "";
  const after = [review, inboxViewingLine(message), inboxSentFromLine(message), inboxSketchBlock(message), inboxAttachedLines(message)].filter((part) => part !== "").join("\n\n");
  // A reply of pasted files alone may have no words.
  let words = !after ? message.body : message.body.trim() ? `${message.body}\n\n${after}` : after;
  if (message.board_request === true && message.thread_id) words = `${words}\n\n${inboxBoardRequestBlock(message.thread_id)}`;
  if (message.decision_ask === true) words = `${words}\n\n${INBOX_DECISION_ASK_BLOCK}`;
  if (message.rows_ask === true) words = `${words}\n\n${INBOX_ROWS_ASK_BLOCK}`;
  return words;
}
const PENDING_DIR = "pending";
/** Defined in core so the window can name it; re-exported for the servers. */
export { INBOX_UPLOAD_MAX_BYTES };
/** An upload no draft names is kept this long, then swept. */
export const INBOX_UPLOAD_KEEP_MS = 24 * 60 * 60 * 1000;
export const INBOX_UPLOAD_NAME_MAX_BYTES = 255;
const ATTACHMENT_DIR_RE = /^att_[0-9A-HJKMNP-TV-Z]{26}$/;
const UPLOAD_TEMP_RE = /^\.upload\..*\.tmp$/;
/** How a thread's listing names a big changed file it did not read: `stat:<size>:<mtimeMs>` (`hash: "small"`). */
const INBOX_STAT_HASH_RE = /^stat:\d+:\d+(\.\d+)?$/;

function uploadsDir(inboxDirPath: string): string {
  return join(inboxDirPath, INBOX_UPLOADS_DIR);
}

function pendingDir(inboxDirPath: string): string {
  return join(uploadsDir(inboxDirPath), PENDING_DIR);
}

function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
}

/** Why a name cannot be uploaded, or null. */
export function inboxUploadNameRefusal(name: unknown): string | null {
  if (typeof name !== "string" || name.trim() === "") return "A file needs a name.";
  if (name === "." || name === "..") return "Not a file name.";
  if (/[/\\]/.test(name)) return "A file name cannot hold a path separator.";
  // The thread-name sets: C0 and C1 controls, line and paragraph separators, bidi controls.
  if (THREAD_NAME_CONTROL.test(name)) return "A file name cannot hold control characters or line breaks.";
  if (THREAD_NAME_BIDI.test(name)) return "A file name cannot hold bidirectional control characters.";
  if (Buffer.byteLength(name, "utf8") > INBOX_UPLOAD_NAME_MAX_BYTES) return `A file name is at most ${INBOX_UPLOAD_NAME_MAX_BYTES} bytes.`;
  const dotenv = inboxAttachmentNameRefusal(name);
  if (dotenv) return "Not attached: .env files often hold secrets.";
  return null;
}

function parseUpload(text: string): InboxUpload | null {
  try {
    const value = JSON.parse(text) as InboxUpload;
    if (!value || !isInboxId("upl", value.upload_id) || typeof value.name !== "string" || typeof value.sha256 !== "string") return null;
    return value;
  } catch {
    return null;
  }
}

/** One upload not sent yet, by id. */
export function readInboxUpload(inboxDirPath: string, id: unknown): InboxUpload | null {
  if (!isInboxId("upl", id)) return null;
  try {
    return parseUpload(readFileSync(join(pendingDir(inboxDirPath), `${id}.json`), "utf8"));
  } catch {
    return null;
  }
}

/**
 * The words of one pending long paste (a pasted-text-….txt upload the window
 * attached, approval "inbox-paste-attachment"), so Put back works after a
 * reload or in another window. Null when the id is not a pending pasted text
 * (sent, swept, never was, a text file the person dropped, or another kind of
 * file) or its bytes are gone.
 */
export function readInboxUploadText(inboxDirPath: string, id: unknown): string | null {
  const upload = readInboxUpload(inboxDirPath, id);
  if (!upload || upload.kind !== "text" || !PASTED_TEXT_NAME.test(upload.name)) return null;
  try {
    return readFileSync(inboxBlobPath(inboxDirPath, upload.sha256), "utf8");
  } catch {
    return null;
  }
}

/** Every upload not sent yet. */
export function listInboxUploads(inboxDirPath: string): InboxUpload[] {
  let names: string[];
  try {
    names = readdirSync(pendingDir(inboxDirPath));
  } catch {
    return [];
  }
  const out: InboxUpload[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const upload = readInboxUpload(inboxDirPath, name.slice(0, -5));
    if (upload) out.push(upload);
  }
  return out;
}

/** The blobs the uploads not sent yet hold: the store's blob sweep keeps them. */
export function pendingInboxUploadBlobs(inboxDirPath: string): Set<string> {
  return new Set(listInboxUploads(inboxDirPath).map((upload) => upload.sha256));
}

function recordPendingUpload(inboxDirPath: string, upload: InboxUpload): void {
  try {
    const dir = pendingDir(inboxDirPath);
    ensureDir(dir);
    const file = join(dir, `${upload.upload_id}.json`);
    writeFileSync(`${file}.tmp`, `${JSON.stringify(upload)}\n`, { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  } catch (error) {
    throw inboxDiskFullError(error, INBOX_FILE_NOT_ADDED) ?? error;
  }
}

const INBOX_FILE_NOT_ADDED = "The disk is full, so the file could not be added. Free some space and try again.";

/** The error for a write the disk had no room for, or null for any other failure. Every path that writes says the same. */
export function inboxDiskFullError(error: unknown, words = "The disk is full, so that could not be saved. Free some space and try again."): InboxError | null {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOSPC" || code === "EDQUOT" ? new InboxError("upload_no_space", words) : null;
}

/**
 * Take one file the person uploaded: the body streamed to a temp file in the
 * blob store (never held whole), refused past INBOX_UPLOAD_MAX_BYTES, then
 * hashed, renamed to `blobs/<sha256>` and recorded as pending. Nothing is
 * kept when anything fails, the request is aborted included.
 */
export async function receiveInboxUpload(
  inboxDirPath: string,
  name: unknown,
  body: ReadableStream<Uint8Array> | null,
  options: { at: string; maxBytes?: number; shownSha256?: string },
): Promise<InboxUpload> {
  const refusal = inboxUploadNameRefusal(name);
  if (refusal) throw new InboxError("upload_refused", refusal, { field: "name" });
  if (!body) throw new InboxError("validation_error", "body: the file's bytes are required.", { field: "body" });
  const max = options.maxBytes ?? INBOX_UPLOAD_MAX_BYTES;
  const blobs = inboxBlobsDir(inboxDirPath);
  ensureDir(blobs);
  const temp = join(blobs, `.upload.${process.pid}.${Date.now()}.${randomBytes(6).toString("hex")}.tmp`);
  let out: FileHandle | null = null;
  let size = 0;
  try {
    out = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      size += value.length;
      if (size > max) {
        await reader.cancel().catch(() => {});
        throw new InboxError("upload_too_large", `Not attached: a file is at most ${Math.round(max / (1024 * 1024))} MB.`, { max_bytes: max });
      }
      let written = 0;
      while (written < value.length) written += (await out.write(value, written, value.length - written)).bytesWritten;
    }
    await out.close();
    out = null;
    const scan = await scanInboxFile(temp);
    const path = inboxBlobPath(inboxDirPath, scan.sha256);
    if (existsSync(path)) unlinkSync(temp);
    else renameSync(temp, path);
    const decided = decideInboxAttachmentKind(name as string, scan.head, scan.text, scan.size, scan.video);
    const upload: InboxUpload = {
      upload_id: inboxId("upl"),
      name: name as string,
      size: scan.size,
      kind: decided.kind,
      sha256: scan.sha256,
      created_at: options.at,
      ...(decided.media_type ? { media_type: decided.media_type } : {}),
      ...(decided.width !== undefined && decided.height !== undefined ? { width: decided.width, height: decided.height } : {}),
      ...(decided.duration_ms !== undefined ? { duration_ms: decided.duration_ms } : {}),
      ...(options.shownSha256 ? { shown_sha256: options.shownSha256 } : {}),
    };
    recordPendingUpload(inboxDirPath, upload);
    if (upload.kind === "image") inboxImageBlobStored(inboxDirPath, upload);
    return upload;
  } catch (error) {
    if (out) await out.close().catch(() => {});
    try {
      unlinkSync(temp);
    } catch {
      // Renamed, or never written.
    }
    if (error instanceof InboxError) throw error;
    throw inboxDiskFullError(error, INBOX_FILE_NOT_ADDED) ?? new InboxError("upload_refused", "The file could not be received; try again.", { field: "body" });
  }
}

function streamOfFile(handle: FileHandle): ReadableStream<Uint8Array> {
  let position = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) return controller.close();
      position += bytesRead;
      controller.enqueue(buffer.subarray(0, bytesRead));
    },
  });
}

/**
 * A file already in the Inbox, for the message being written (the attachment's
 * reuse button): a pending upload naming the blob the file already has, so no
 * bytes are written. From here it lives as any upload does: a draft keeps it,
 * the sweep ages it, and Send gives it its own record and read-only file. It
 * keeps no thread, message or path of where it came from, so deleting the
 * original touches nothing here.
 *
 * `current` of an agent's file that changed since it was sent has no blob yet:
 * its bytes come in once, through the same door as an upload, and a second add
 * finds the blob. The version is fixed now: the agent changing the file later
 * moves nothing.
 *
 * `sha256` is the version the page showed. A tab that read the thread before the
 * agent changed the file gets what it showed, or a refusal if those bytes have
 * gone, never newer bytes under the same tile. A big changed file is listed by
 * its stat rather than a hash, so only a real hash is held to this.
 */
export async function inboxUploadFromAttachment(
  inboxDirPath: string,
  attachment: InboxAttachment,
  version: "current" | "sent",
  options: { at: string; sha256?: string },
): Promise<InboxUpload> {
  const refusal = inboxUploadNameRefusal(attachment.name);
  if (refusal) throw new InboxError("upload_refused", refusal, { field: "name" });
  const shown = options.sha256 && /^[0-9a-f]{64}$/.test(options.sha256) ? options.sha256 : null;
  if (version === "current" && shown !== attachment.sent_sha256) {
    const info = await inboxAttachmentCurrentInfo(attachment);
    if (!info.ok) throw new InboxError("upload_not_found", `${info.unavailable.message} Add the version it sent.`);
    if (shown && info.sha256 !== shown) throw new InboxError("upload_not_found", `${attachment.name} changed since this page showed it. Look at it again, then add it.`);
    if (info.sha256 !== attachment.sent_sha256) {
      const opened = await openInboxAttachmentVersion(inboxDirPath, attachment, "current", { hash: "none" });
      if (!opened.ok) throw new InboxError("upload_not_found", opened.message);
      try {
        return await receiveInboxUpload(inboxDirPath, attachment.name, streamOfFile(opened.handle), { at: options.at, maxBytes: Number.MAX_SAFE_INTEGER, ...(options.sha256 && INBOX_STAT_HASH_RE.test(options.sha256) ? { shownSha256: options.sha256 } : {}) });
      } finally {
        await opened.handle.close().catch(() => {});
      }
    }
  }
  if (!existsSync(inboxBlobPath(inboxDirPath, attachment.sent_sha256))) {
    throw new InboxError("upload_not_found", `${attachment.name} is no longer here.`);
  }
  const upload: InboxUpload = {
    upload_id: inboxId("upl"),
    name: attachment.name,
    size: attachment.size,
    kind: attachment.kind,
    sha256: attachment.sent_sha256,
    created_at: options.at,
    ...(attachment.media_type ? { media_type: attachment.media_type } : {}),
    ...(attachment.width !== undefined && attachment.height !== undefined ? { width: attachment.width, height: attachment.height } : {}),
    ...(attachment.duration_ms !== undefined ? { duration_ms: attachment.duration_ms } : {}),
  };
  recordPendingUpload(inboxDirPath, upload);
  return upload;
}

/**
 * The uploads a message carries, as attachment records: each blob copied to
 * `uploads/<att_id>/<name>` (a clone where the filesystem has them, so it
 * costs no space; read-only outside Windows), its realpath the record's path,
 * so the agent opens a real file with its real name. A copy, never a hard
 * link: an agent that writes to its file must not change the stored blob the
 * window shows as the version sent. Every id is checked before anything is
 * written. `removeInboxAttachmentFiles` takes them back when the message is
 * not written after all.
 */
export async function inboxUploadAttachments(inboxDirPath: string, ids: readonly unknown[], at: string, into = uploadsDir(inboxDirPath)): Promise<InboxAttachment[]> {
  const uploads = ids.map((id, index) => {
    const upload = readInboxUpload(inboxDirPath, id);
    if (!upload || !existsSync(inboxBlobPath(inboxDirPath, upload.sha256))) {
      throw new InboxError("upload_not_found", `uploads[${index}]: that file is no longer here; attach it again.`, { field: `uploads[${index}]` });
    }
    return upload;
  });
  const made: string[] = [];
  const attachments: InboxAttachment[] = [];
  const blobsDir = inboxBlobsDir(inboxDirPath);
  let temp: string | null = null;
  try {
    for (const upload of uploads) {
      const id = inboxAttachmentId();
      const dir = join(into, id);
      const target = join(dir, upload.name);
      const blob = inboxBlobPath(inboxDirPath, upload.sha256);
      // A clone where the disk has them, else a full copy. Never a hard link: the read-only mode stops no agent that
      // chmods the file and writes it in place, and with a link that write would change the blob and every other
      // message's copy of these bytes, in any project (uploads-reuse.test.ts).
      // Not the sync call: where a disk has no clones, a big file would stop the whole Inbox while it copies.
      // Under a temp name the upload sweep knows, so a crash mid-copy leaves nothing in uploads/, which no sweep reads.
      temp = join(blobsDir, `.upload.${process.pid}.${Date.now()}.${randomBytes(6).toString("hex")}.tmp`);
      await copyFile(blob, temp, constants.COPYFILE_FICLONE);
      // Read-only, so the file reads as the version sent. Not on Windows,
      // where a read-only file cannot be deleted by the sweep.
      if (process.platform !== "win32") {
        try {
          chmodSync(temp, 0o400);
        } catch {
          // Best effort (a filesystem without modes).
        }
      }
      ensureDir(dir);
      made.push(dir);
      renameSync(temp, target);
      temp = null;
      const real = realpathSync(target);
      attachments.push({
        id,
        path: real,
        named_path: null,
        name: upload.name,
        kind: upload.kind,
        ...await sentDiagramIdentity(upload.kind, upload.size, blob),
        sent_sha256: upload.sha256,
        size: upload.size,
        sent_at: at,
        sent_mtime: statSync(real).mtime.toISOString(),
        ...(upload.media_type ? { media_type: upload.media_type } : {}),
        ...(upload.width !== undefined && upload.height !== undefined ? { width: upload.width, height: upload.height } : {}),
        ...(upload.duration_ms !== undefined ? { duration_ms: upload.duration_ms } : {}),
      });
    }
    return attachments;
  } catch (error) {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
    if (temp) rmSync(temp, { force: true });
    if (error instanceof InboxError) throw error;
    throw inboxDiskFullError(error, "The disk is full, so the file could not be attached and nothing was sent. Free some space and send again.") ?? new InboxError("upload_not_found", "An uploaded file could not be attached; attach it again.");
  }
}

/**
 * Whether these uploads are still pending after their files were copied. A Send that took them while this one
 * copied has them, so this one refuses, as it would have had the copy not left the event loop.
 */
export function assertInboxUploadsPending(inboxDirPath: string, ids: readonly unknown[], attachments: readonly InboxAttachment[]): void {
  const gone = ids.findIndex((id) => !readInboxUpload(inboxDirPath, id));
  if (gone < 0) return;
  removeInboxAttachmentFiles(inboxDirPath, attachments);
  throw new InboxError("upload_not_found", `uploads[${gone}]: that file was just sent; attach it again.`, { field: `uploads[${gone}]` });
}

/** Remove the files `inboxUploadAttachments` wrote, for a message that was not written (a replay, a refusal). */
export function removeInboxAttachmentFiles(inboxDirPath: string, attachments: readonly InboxAttachment[]): void {
  for (const attachment of attachments) {
    if (!ATTACHMENT_DIR_RE.test(attachment.id)) continue;
    rmSync(join(uploadsDir(inboxDirPath), attachment.id), { recursive: true, force: true });
  }
}

/** Forget pending uploads (sent, or swept); their blobs go with the store's next blob sweep. */
export function removeInboxUploads(inboxDirPath: string, ids: readonly string[]): void {
  for (const id of ids) {
    if (!isInboxId("upl", id)) continue;
    try {
      unlinkSync(join(pendingDir(inboxDirPath), `${id}.json`));
    } catch {
      // Already gone.
    }
  }
}

/**
 * Remove a sent upload's file once no message carries its attachment (a
 * deleted thread or project). Called by the store after a deletion.
 */
export function removeUnusedInboxUploadFiles(inboxDirPath: string, attachmentIds: ReadonlySet<string>): void {
  let names: string[];
  try {
    names = readdirSync(uploadsDir(inboxDirPath));
  } catch {
    return;
  }
  for (const name of names) {
    if (!ATTACHMENT_DIR_RE.test(name) || attachmentIds.has(name)) continue;
    rmSync(join(uploadsDir(inboxDirPath), name), { recursive: true, force: true });
  }
}

/**
 * The periodic sweep: pending uploads older than INBOX_UPLOAD_KEEP_MS that no
 * draft names are forgotten, and the blobs only they held are removed (never
 * a blob a message or another upload uses). Temp files a crash left go too.
 * Returns the ids it forgot. `keep` and `usedBlobs` may read every message: `keep` is asked only when an upload is
 * old enough to go, `usedBlobs` only when one goes. `stage` runs each part under its name, for the caller's timings.
 */
export function sweepInboxUploads(
  inboxDirPath: string,
  options: { keep: () => ReadonlySet<string>; usedBlobs: () => ReadonlySet<string>; now?: number; stage?: InboxSweepStage },
): string[] {
  const now = options.now ?? Date.now();
  const stage: InboxSweepStage = options.stage ?? ((_name, run) => run());
  const uploads = stage("pending", () => listInboxUploads(inboxDirPath));
  const old = uploads.filter((u) => now - Date.parse(u.created_at) > INBOX_UPLOAD_KEEP_MS);
  const staleIds = old.length > 0 ? stage("expired", () => forgetOldUploads(inboxDirPath, uploads, old, options)) : new Set<string>();
  stage("temp", () => removeStaleUploadTemps(inboxDirPath, now));
  // Last, once every blob this sweep removes is gone: their copies go with them.
  stage("copies", () => removeOrphanInboxBlobCopies(inboxDirPath, now));
  return [...staleIds];
}

/** Runs one named, synchronous part of the sweep. */
export type InboxSweepStage = <T>(name: "pending" | "expired" | "temp" | "copies", run: () => T) => T;

/** Forget those of the `old` uploads nothing keeps, with the blobs only they held: the ids forgotten. */
function forgetOldUploads(
  inboxDirPath: string,
  uploads: readonly InboxUpload[],
  old: readonly InboxUpload[],
  options: { keep: () => ReadonlySet<string>; usedBlobs: () => ReadonlySet<string> },
): Set<string> {
  const keep = options.keep();
  const stale = old.filter((u) => !keep.has(u.upload_id));
  const staleIds = new Set(stale.map((u) => u.upload_id));
  if (stale.length === 0) return staleIds;
  const usedBlobs = options.usedBlobs();
  removeInboxUploads(inboxDirPath, [...staleIds]);
  const stillHeld = new Set(uploads.filter((u) => !staleIds.has(u.upload_id)).map((u) => u.sha256));
  for (const upload of stale) {
    if (usedBlobs.has(upload.sha256) || stillHeld.has(upload.sha256)) continue;
    try {
      unlinkSync(inboxBlobPath(inboxDirPath, upload.sha256));
    } catch {
      // Already gone.
    }
  }
  return staleIds;
}

/** Temp files a crash left in the blob folder, once they are too old to be a write in progress. */
function removeStaleUploadTemps(inboxDirPath: string, now: number): void {
  const blobs = inboxBlobsDir(inboxDirPath);
  try {
    for (const name of readdirSync(blobs)) {
      if (!UPLOAD_TEMP_RE.test(name)) continue;
      const path = join(blobs, name);
      try {
        if (now - statSync(path).mtimeMs > 10 * 60_000) unlinkSync(path);
      } catch {
        // Gone already.
      }
    }
  } catch {
    // No blobs yet.
  }
}

async function listInboxUploadsAsync(inboxDirPath: string): Promise<InboxUpload[]> {
  let names: string[];
  try {
    names = await readdir(pendingDir(inboxDirPath));
  } catch {
    return [];
  }
  const out: InboxUpload[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    if (!isInboxId("upl", id)) continue;
    try {
      const upload = parseUpload(await readFile(join(pendingDir(inboxDirPath), name), "utf8"));
      if (upload) out.push(upload);
    } catch {
      // Gone or unreadable.
    }
  }
  return out;
}

async function forgetOldUploadsAsync(
  inboxDirPath: string,
  uploads: readonly InboxUpload[],
  old: readonly InboxUpload[],
  options: { keep: () => ReadonlySet<string>; usedBlobs: () => ReadonlySet<string> },
): Promise<Set<string>> {
  const keep = options.keep();
  const stale = old.filter((u) => !keep.has(u.upload_id));
  const staleIds = new Set(stale.map((u) => u.upload_id));
  if (stale.length === 0) return staleIds;
  const usedBlobs = options.usedBlobs();
  await Promise.all(
    [...staleIds].map((id) =>
      unlink(join(pendingDir(inboxDirPath), `${id}.json`)).catch(() => {
        // Already gone.
      }),
    ),
  );
  const stillHeld = new Set(uploads.filter((u) => !staleIds.has(u.upload_id)).map((u) => u.sha256));
  for (const upload of stale) {
    if (usedBlobs.has(upload.sha256) || stillHeld.has(upload.sha256)) continue;
    try {
      await unlink(inboxBlobPath(inboxDirPath, upload.sha256));
    } catch {
      // Already gone.
    }
  }
  return staleIds;
}

async function removeStaleUploadTempsAsync(inboxDirPath: string, now: number): Promise<Set<string>> {
  const blobs = inboxBlobsDir(inboxDirPath);
  const liveBlobs = new Set<string>();
  let names: string[];
  try {
    names = await readdir(blobs);
  } catch {
    return liveBlobs;
  }
  for (const name of names) {
    if (!UPLOAD_TEMP_RE.test(name)) {
      liveBlobs.add(name);
      continue;
    }
    const path = join(blobs, name);
    try {
      if (now - (await stat(path)).mtimeMs > 10 * 60_000) await unlink(path);
    } catch {
      // Gone already.
    }
  }
  return liveBlobs;
}

/**
 * Non-blocking `sweepInboxUploads` for the background sweep timer: runs directory scans, stats, and unlinks via
 * `node:fs/promises` and reuses the single `blobs/` listing when sweeping orphan blob copies so the event loop never
 * stalls on large blob directories.
 */
export async function sweepInboxUploadsAsync(
  inboxDirPath: string,
  options: { keep: () => ReadonlySet<string>; usedBlobs: () => ReadonlySet<string>; now?: number },
): Promise<string[]> {
  const now = options.now ?? Date.now();
  const uploads = await listInboxUploadsAsync(inboxDirPath);
  const old = uploads.filter((u) => now - Date.parse(u.created_at) > INBOX_UPLOAD_KEEP_MS);
  const staleIds = old.length > 0 ? await forgetOldUploadsAsync(inboxDirPath, uploads, old, options) : new Set<string>();
  const liveBlobs = await removeStaleUploadTempsAsync(inboxDirPath, now);
  // Last, once every blob this sweep removes is gone: their copies go with them using the already-read blob set.
  await removeOrphanInboxBlobCopiesAsync(inboxDirPath, now, liveBlobs);
  return [...staleIds];
}
