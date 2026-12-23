/**
 * The person's file in a write to another computer whose upload request keeps failing by itself while the link to
 * that computer stays up (inbox-outbox-file-lane.ts). Such a failure was taken for the line going down, never counted,
 * so the write waited for ever and held every later write of the person's in that thread. Now, with the link up from
 * before the failure to after it, each failure counts as a stall does, and after the outbox's tries
 * (OUTBOX_MAX_SERVER_ERRORS) the write ends refused with the lane's words, its words and files go back in Drafts
 * (keepUnsentInDrafts), and the later writes go. With the line really down, nothing is counted: the write waits.
 *
 * This computer's real outbox and store folder in a temp data folder, the lane on its own with a stand-in upload.
 */
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listInboxDrafts } from "@plannotator/shared/inbox/drafts";
import { receiveInboxUpload } from "@plannotator/shared/inbox/uploads";
import { InboxOutbox, OUTBOX_MAX_SERVER_ERRORS, type OutboxAnswer, type OutboxEntry } from "./inbox-outbox";
import { windowOutboxFiles } from "./inbox-outbox-files";
import { OutboxFileLane } from "./inbox-outbox-file-lane";

const STUDIO = "ibx_01JZ00000000000000000000S1";
const MESSAGE = "msg_01JZ0000000000000000000001";
const THREAD = "msg_01JZ0000000000000000000000";
const temp = (name: string) => mkdtempSync(join(tmpdir(), `plannotator-file-gives-up-${name}-`));

type Json = Record<string, unknown>;

/** This computer, with an upload to Studio that always fails by itself, and whether the link reads as up across it. */
function laptop(up: boolean) {
  const outbox = InboxOutbox.open(temp("laptop"));
  let kept = 0;
  let uploads = 0;
  const lane = new OutboxFileLane({
    outbox,
    machine: STUDIO,
    machineName: () => "Studio",
    upload: async () => {
      uploads += 1;
      throw new TypeError("fetch failed");
    },
    idleMs: 5_000,
    onChange: () => {},
    retryMinMs: 0,
    retryMaxMs: 0,
    stayedUp: () => up,
    onKept: () => (kept += 1),
  });
  const sent: string[] = [];
  const send = async (entry: OutboxEntry): Promise<OutboxAnswer> => {
    sent.push(entry.route);
    return { status: 200, body: {} };
  };
  /** One look of the lane (a try of the file), then of the queue. */
  const look = async () => {
    await lane.run();
    await outbox.drain(STUDIO, send);
  };
  const forward = (route: string, body: Json, thread: string | null = null) =>
    outbox.submit(STUDIO, route, body, thread, true, null, false, { files: windowOutboxFiles(outbox.storeDir, route, body) }).entry;
  const upload = async (name: string, bytes: string) => (await receiveInboxUpload(outbox.storeDir, name, new Response(bytes).body, { at: new Date().toISOString() })).upload_id;
  return { outbox, storeDir: outbox.storeDir, look, forward, upload, sent, kept: () => kept, uploads: () => uploads };
}

describe("a person's file whose upload keeps failing while the link stays up", () => {
  test("the reply holds the person's later write in that thread through the outbox's tries, then ends refused, its words and file go to Drafts, and the later write goes", async () => {
    const studio = laptop(true);
    const shot = await studio.upload("shot.png", "png-bytes");
    const reply = studio.forward(`messages/${MESSAGE}/reply`, { idempotency_key: "r1", words: "With a file.", questions: [], seen_through_seq: 3, uploads: [shot] }, THREAD);
    studio.forward(`threads/${THREAD}/read`, { idempotency_key: "r2" });
    // The first failure is judged at the next try; each one after counts, until the last of the tries.
    for (let i = 0; i < OUTBOX_MAX_SERVER_ERRORS; i++) await studio.look();
    expect(studio.outbox.get(reply.key)).toMatchObject({ state: "queued", errors: OUTBOX_MAX_SERVER_ERRORS - 1 });
    expect(studio.sent).toEqual([]);
    expect(listInboxDrafts(studio.storeDir)).toEqual([]);

    await studio.look();
    expect(studio.outbox.get(reply.key)).toMatchObject({ state: "refused", answer: { code: "upload_failed", error: "shot.png could not be sent to Studio." }, notice: { kind: "refused" } });
    expect(studio.sent).toEqual([`threads/${THREAD}/read`]);
    const drafts = listInboxDrafts(studio.storeDir);
    expect(drafts.map((d) => [d.body, d.to, d.project, d.files.map((f) => f.upload_id)])).toEqual([["With a file.", null, null, [shot]]]);
    expect(studio.kept()).toBe(1);
    // Nothing more is tried for it.
    const tries = studio.uploads();
    await studio.look();
    expect(studio.uploads()).toBe(tries);
  });

  test("a new message ends the same way: its words, the name the person typed and its file back in Drafts", async () => {
    const studio = laptop(true);
    const notes = await studio.upload("notes.md", "# Notes\n");
    studio.forward("messages", { idempotency_key: "m1", body: "See the notes.", thread_name: "Export", to: { host: "claude-code", session: "ses_far" }, uploads: [notes] });
    for (let i = 0; i <= OUTBOX_MAX_SERVER_ERRORS; i++) await studio.look();
    const drafts = listInboxDrafts(studio.storeDir);
    expect(drafts.map((d) => [d.body, d.thread_name, d.files.map((f) => f.upload_id)])).toEqual([["See the notes.", "Export", [notes]]]);
  });

  test("with the line really down (the link not up across the failure), nothing is counted: the reply waits with its file and the later write waits behind it", async () => {
    const studio = laptop(false);
    const shot = await studio.upload("shot.png", "png-bytes");
    const reply = studio.forward(`messages/${MESSAGE}/reply`, { idempotency_key: "d1", words: "Later.", questions: [], seen_through_seq: 3, uploads: [shot] }, THREAD);
    studio.forward(`threads/${THREAD}/read`, { idempotency_key: "d2" });
    for (let i = 0; i < OUTBOX_MAX_SERVER_ERRORS * 3; i++) await studio.look();
    expect(studio.outbox.get(reply.key)).toMatchObject({ state: "queued", errors: 0 });
    expect(studio.sent).toEqual([]);
    expect(listInboxDrafts(studio.storeDir)).toEqual([]);
  });
});
