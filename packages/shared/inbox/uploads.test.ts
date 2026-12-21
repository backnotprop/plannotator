/**
 * The person's uploads on disk. What can regress: an oversized or aborted
 * upload leaving bytes behind, the sweep dropping a file a draft still names
 * or a blob a message uses, and the store's blob sweep (after a deletion)
 * removing a file that is uploaded but not sent yet.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mp4 } from "../../../tests/helpers/video-fixtures";
import { inboxBlobPath, inboxBlobsDir } from "./attachments";
import { inboxBlobCopiesDir, inboxBlobCopyPath } from "./blob-copies";
import { InboxError } from "./schema";
import { InboxStore } from "./store";
import { INBOX_UPLOAD_KEEP_MS, inboxUploadAttachments, listInboxUploads, receiveInboxUpload, sweepInboxUploads, sweepInboxUploadsAsync } from "./uploads";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function world() {
  const dir = mkdtempSync(join(tmpdir(), "plannotator-inbox-uploads-"));
  roots.push(dir);
  const store = InboxStore.open(dir);
  return { store, inbox: store.dir };
}

const stream = (...parts: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  });

const at = (ms: number) => new Date(ms).toISOString();

describe("uploads", () => {
  test("uploaded MP4s keep the track type, duration and video dimensions when sent", async () => {
    const { inbox } = world();
    const video = mp4({ duration: 8, width: 1280, height: 720, mdatBytes: 200_000 });
    const audio = mp4({ duration: 12, tracks: ["soun"], mdatBytes: 200_000 });
    const film = await receiveInboxUpload(inbox, "walkthrough.mp4", new Blob([new Uint8Array(video)]).stream(), { at: at(0) });
    const recording = await receiveInboxUpload(inbox, "voice.mp4", new Blob([new Uint8Array(audio)]).stream(), { at: at(0) });
    const [sentFilm, sentRecording] = await inboxUploadAttachments(inbox, [film.upload_id, recording.upload_id], at(1));
    expect(sentFilm).toMatchObject({ kind: "video", media_type: "video/mp4", duration_ms: 8_000, width: 1280, height: 720 });
    expect(sentRecording).toMatchObject({ kind: "audio", media_type: "audio/mp4", duration_ms: 12_000 });
  });

  test("a body over the cap is refused and leaves no temp file or blob", async () => {
    const { inbox } = world();
    const error = await receiveInboxUpload(inbox, "big.log", stream("1234", "5678", "9"), { at: at(0), maxBytes: 8 }).catch((e) => e);
    expect(error).toBeInstanceOf(InboxError);
    expect((error as InboxError).code).toBe("upload_too_large");
    expect(existsSync(inboxBlobsDir(inbox)) ? readdirSync(inboxBlobsDir(inbox)) : []).toEqual([]);
    expect(listInboxUploads(inbox)).toEqual([]);
  });

  test("the sweep forgets day-old uploads no draft names, keeps a draft's, and never removes a blob a message uses", async () => {
    const { store, inbox } = world();
    const now = Date.parse("2026-10-14T12:00:00Z");
    const old = now - INBOX_UPLOAD_KEEP_MS - 1;
    const forgotten = await receiveInboxUpload(inbox, "a.txt", stream("forgotten"), { at: at(old) });
    const drafted = await receiveInboxUpload(inbox, "b.txt", stream("drafted"), { at: at(old) });
    const fresh = await receiveInboxUpload(inbox, "c.txt", stream("fresh"), { at: at(now) });
    // Sent once (a message uses the blob), and uploaded again: the old pending copy goes, the blob stays.
    const sentBytes = await receiveInboxUpload(inbox, "d.txt", stream("sent"), { at: at(old) });
    const project = store.ensureProject({ name: "repo", root: "/work/repo" });
    store.startPersonThread({
      project_id: project.id,
      body: "files",
      to: { host: "pi", session: "s" },
      idempotency_key: "k",
      attachments: await inboxUploadAttachments(inbox, [sentBytes.upload_id], at(old)),
    });
    const swept = sweepInboxUploads(inbox, { keep: () => new Set([drafted.upload_id]), usedBlobs: () => store.usedBlobs(), now });
    expect(swept.sort()).toEqual([forgotten.upload_id, sentBytes.upload_id].sort());
    expect(listInboxUploads(inbox).map((u) => u.upload_id).sort()).toEqual([drafted.upload_id, fresh.upload_id].sort());
    expect(existsSync(inboxBlobPath(inbox, forgotten.sha256))).toBe(false);
    expect(existsSync(inboxBlobPath(inbox, drafted.sha256))).toBe(true);
    expect(existsSync(inboxBlobPath(inbox, sentBytes.sha256))).toBe(true);
  });

  test("a sweep with nothing old enough to go reads no messages, and still removes a copy whose picture is gone", async () => {
    const { store, inbox } = world();
    const now = Date.parse("2026-10-14T12:00:00Z");
    const fresh = await receiveInboxUpload(inbox, "a.txt", stream("fresh"), { at: at(now - INBOX_UPLOAD_KEEP_MS) });
    mkdirSync(inboxBlobCopiesDir(inbox), { recursive: true });
    const orphan = inboxBlobCopyPath(inbox, "a".repeat(64), 640);
    writeFileSync(orphan, "copy");
    const asked: string[] = [];
    const sweep = (later: number, keep: string[]) =>
      sweepInboxUploads(inbox, { keep: () => (asked.push("keep"), new Set(keep)), usedBlobs: () => (asked.push("blobs"), store.usedBlobs()), now: now + later });
    expect(sweep(0, [])).toEqual([]);
    expect(asked).toEqual([]);
    expect(existsSync(orphan)).toBe(false);
    // Old enough now: what keeps it is read, and the messages' files only once it goes.
    expect(sweep(1, [fresh.upload_id])).toEqual([]);
    expect(asked).toEqual(["keep"]);
    expect(sweep(1, [])).toEqual([fresh.upload_id]);
    expect(asked).toEqual(["keep", "keep", "blobs"]);
    expect(existsSync(inboxBlobPath(inbox, fresh.sha256))).toBe(false);
  });

  test("deleting a thread keeps uploads not sent yet and removes the sent upload's file with its message", async () => {
    const { store, inbox } = world();
    const project = store.ensureProject({ name: "repo", root: "/work/repo" });
    const pending = await receiveInboxUpload(inbox, "pending.txt", stream("not sent yet"), { at: at(Date.now()) });
    const sent = await receiveInboxUpload(inbox, "sent.txt", stream("sent with the thread"), { at: at(Date.now()) });
    const attachments = await inboxUploadAttachments(inbox, [sent.upload_id], at(Date.now()));
    const { message } = store.startPersonThread({ project_id: project.id, body: "files", to: { host: "pi", session: "s" }, idempotency_key: "k", attachments });
    expect(existsSync(attachments[0]!.path)).toBe(true);
    store.deleteThread(message.thread_id);
    expect(existsSync(inboxBlobPath(inbox, pending.sha256))).toBe(true);
    expect(existsSync(attachments[0]!.path)).toBe(false);
  });

  test("sweepInboxUploadsAsync forgets expired uploads, stale blob temps, and orphan blob copies while keeping drafted/used blobs and live copies", async () => {
    const { store, inbox } = world();
    const now = Date.parse("2026-10-14T12:00:00Z");
    const old = now - INBOX_UPLOAD_KEEP_MS - 60_000;
    const forgotten = await receiveInboxUpload(inbox, "old.txt", stream("old"), { at: at(old) });
    const drafted = await receiveInboxUpload(inbox, "keep.txt", stream("keep"), { at: at(old) });
    const fresh = await receiveInboxUpload(inbox, "fresh.txt", stream("fresh"), { at: at(now) });
    mkdirSync(inboxBlobCopiesDir(inbox), { recursive: true });
    const orphanCopy = inboxBlobCopyPath(inbox, forgotten.sha256, 640);
    const liveCopy = inboxBlobCopyPath(inbox, drafted.sha256, 640);
    writeFileSync(orphanCopy, "orphan");
    writeFileSync(liveCopy, "live");

    const swept = await sweepInboxUploadsAsync(inbox, { keep: () => new Set([drafted.upload_id]), usedBlobs: () => store.usedBlobs(), now });
    expect(swept).toEqual([forgotten.upload_id]);
    expect(listInboxUploads(inbox).map((u) => u.upload_id).sort()).toEqual([drafted.upload_id, fresh.upload_id].sort());
    expect(existsSync(inboxBlobPath(inbox, forgotten.sha256))).toBe(false);
    expect(existsSync(inboxBlobPath(inbox, drafted.sha256))).toBe(true);
    expect(existsSync(orphanCopy)).toBe(false);
    expect(existsSync(liveCopy)).toBe(true);
  });
});
