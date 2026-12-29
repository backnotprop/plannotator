/**
 * The person's files in a write to another computer (inbox-outbox-files.ts `windowOutboxFiles`): New message uploads
 * its files to this Inbox whatever its To says, so a new message, a launch, or compose's "Send to that thread" to a
 * linked computer names this Inbox's pending uploads. The forward holds them with the write, the file lane sends each
 * to that computer's `uploads` route, and the write goes with each one's id there in its place in `uploads`.
 *
 * This computer's real outbox, store folder and upload sweep in a temp data folder; the other computer is a stand-in
 * door (its `uploads`, `messages` and reply routes), reached through PeerLink's own send and file lane, as the forward
 * submits (window write, files from `windowOutboxFiles`). What regresses: this Inbox's upload ids sent there as they
 * are (that computer refuses "uploads[0]: that file is no longer here"); order or that computer's own ids lost; a file
 * lost while that computer is away, or sent twice after a retry; a refusal there with its words lost; a later write of
 * the person's in the thread passing a reply still sending its files; a write with no file of this Inbox's changed.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { inboxDir } from "@plannotator/shared/inbox/schema";
import { listInboxUploads, receiveInboxUpload, sweepInboxUploads } from "@plannotator/shared/inbox/uploads";
import { InboxOutbox, type OutboxEntry } from "./inbox-outbox";
import { outboxHeldUploadsOnDisk, windowOutboxFiles } from "./inbox-outbox-files";
import type { OutboxFileLane } from "./inbox-outbox-file-lane";
import { PeerLink } from "./inbox-peer-link";
import type { InboxPeerTransport } from "./inbox-transport";

const STUDIO = "ibx_01JZ00000000000000000000S1";
const MESSAGE = "msg_01JZ0000000000000000000001";
const THREAD = "msg_01JZ0000000000000000000000";
const FAR_OWN = "upl_01JZ000000000000000000FAR0";
const DAY = 24 * 3600_000;
const temp = (name: string) => mkdtempSync(join(tmpdir(), `plannotator-window-far-files-${name}-`));

type Json = Record<string, any>;
type DoorScript = {
  upload?: (n: number) => Response | undefined;
  /** Held until it resolves: a file still on its way. */
  gate?: Promise<void>;
  write?: (route: string, body: Json, n: number) => Response | undefined;
};

/** The other computer's door: its uploads (bytes kept by id, one answer per key, as its `claim` gives) and the writes it took. */
function studioDoor(script: DoorScript = {}) {
  const uploads = new Map<string, { name: string; bytes: string }>();
  const answered = new Map<string, string>();
  const writes: { route: string; body: Json }[] = [];
  let tries = 0;
  let w = 0;
  const transport = {
    spec: { kind: "tailnet", address: "studio.test.ts.net:8443" },
    describe: () => "studio",
    events: () => new Promise<Response>(() => {}),
    request: async (route: string, search: string, init: { body?: BodyInit | null }) => {
      if (route === "uploads") {
        const query = new URLSearchParams(search);
        const key = query.get("idempotency_key")!;
        if (answered.has(key)) return Response.json({ upload: { upload_id: answered.get(key) } });
        const scripted = script.upload?.(tries);
        tries += 1;
        if (scripted) return scripted;
        const bytes = await new Response(init.body).text();
        if (script.gate) await script.gate;
        const id = `upl_01JZ00000000000000000000${String(uploads.size).padStart(2, "0")}`;
        uploads.set(id, { name: query.get("name")!, bytes });
        answered.set(key, id);
        return Response.json({ upload: { upload_id: id } });
      }
      const body = JSON.parse(String(init.body)) as Json;
      const scripted = script.write?.(route, body, w);
      w += 1;
      if (scripted) return scripted;
      writes.push({ route, body });
      // Its store refuses an id it does not hold, in its own words (inboxUploadAttachments).
      const ids = (body.uploads ?? []) as string[];
      const missing = ids.findIndex((id) => id !== FAR_OWN && !uploads.has(id));
      if (missing >= 0) return Response.json({ code: "upload_not_found", error: `uploads[${missing}]: that file is no longer here; attach it again.`, field: `uploads[${missing}]` }, { status: 404 });
      return Response.json({ thread_id: THREAD, files: ids.map((id) => uploads.get(id)?.bytes ?? id) });
    },
  };
  return { transport: transport as unknown as InboxPeerTransport, uploads, writes, uploadTries: () => tries };
}

/** This computer: its real outbox and store folder; `door` plays the other computer. */
function laptop(door: ReturnType<typeof studioDoor>, dataDir = temp("laptop")) {
  const outbox = InboxOutbox.open(dataDir);
  const storeDir = inboxDir(dataDir);
  const link = new PeerLink({
    timings: { fileRetryMinMs: 0 },
    link: { id: STUDIO, name: "Studio", token: "tok_laptop", transport: { kind: "tailnet", address: "studio.test.ts.net:8443" } as never, device_id: null, linked_at: "2026-11-24T09:00:00.000Z" },
    transport: door.transport,
    outbox,
    onRecord: () => {},
    onChange: () => {},
    onRevoked: () => {},
  });
  const send = (entry: OutboxEntry) => (link as unknown as { send: (e: OutboxEntry) => Promise<unknown> }).send(entry) as never;
  const lane = (link as unknown as { files: OutboxFileLane }).files;
  /** That computer is reachable: the lane, then the queue, and once more for files that go again. */
  const back = async () => {
    for (let i = 0; i < 3; i++) {
      await lane.run();
      await outbox.drain(STUDIO, send);
    }
  };
  /** The forward's submit of a window write (inbox-machines.ts): the files it names that this Inbox holds go with it. */
  const forward = (route: string, body: Json, thread: string | null = null) =>
    outbox.submit(STUDIO, route, body, thread, true, null, false, { files: windowOutboxFiles(storeDir, route, body) });
  /** A file the window uploaded to this Inbox (`POST /api/inbox/uploads`). */
  const upload = async (name: string, bytes: string) => (await receiveInboxUpload(storeDir, name, new Response(bytes).body, { at: new Date().toISOString() })).upload_id;
  return { outbox, storeDir, dataDir, send, lane, back, forward, upload };
}

const only = (outbox: InboxOutbox) => {
  const entries = outbox.list(STUDIO);
  expect(entries).toHaveLength(1);
  return entries[0]!;
};

describe("the person's files in a write to another computer", () => {
  test("a new message's files go there first, then the message with their ids there in place: order and that computer's own ids kept", async () => {
    const door = studioDoor();
    const { forward, upload, back, outbox } = laptop(door);
    const shot = await upload("shot.png", "png-bytes");
    const notes = await upload("notes.md", "# Notes\n");
    const { entry } = forward("messages", { idempotency_key: "m1", body: "See these.", to: { host: "claude-code", session: "ses_far" }, uploads: [shot, FAR_OWN, notes, shot] });
    expect(entry.files).toEqual([
      { upload: shot, name: "shot.png" },
      { upload: notes, name: "notes.md" },
    ]);
    await back();
    expect(door.writes).toHaveLength(1);
    const [first, second] = [...door.uploads.keys()];
    expect(door.writes[0]!.body.uploads).toEqual([first, FAR_OWN, second, first]);
    expect([...door.uploads.values()]).toEqual([
      { name: "shot.png", bytes: "png-bytes" },
      { name: "notes.md", bytes: "# Notes\n" },
    ]);
    // The rest of the body as the window sent it.
    expect(door.writes[0]!.body).toMatchObject({ idempotency_key: "m1", body: "See these.", to: { host: "claude-code", session: "ses_far" } });
    expect(only(outbox)).toMatchObject({ state: "delivered", status: 200, answer: { thread_id: THREAD, files: ["png-bytes", FAR_OWN, "# Notes\n", "png-bytes"] } });
  });

  test("a reply into a thread there (Send to that thread) carries them the same way; a reply naming only that computer's ids goes as it is", async () => {
    const door = studioDoor();
    const { forward, upload, back, outbox } = laptop(door);
    const shot = await upload("shot.png", "png-bytes");
    forward(`messages/${MESSAGE}/reply`, { idempotency_key: "r1", words: "Here.", questions: [], seen_through_seq: 3, uploads: [shot] }, THREAD);
    // The thread's own reply box uploads straight there: no file of this Inbox's, so no file step.
    const { entry: theirs } = forward(`messages/${MESSAGE}/reply`, { idempotency_key: "r2", words: "Again.", questions: [], seen_through_seq: 3, uploads: [FAR_OWN] }, THREAD);
    expect(theirs.files).toBeUndefined();
    await back();
    expect(door.uploadTries()).toBe(1);
    expect(door.writes.map((w) => [w.route, w.body.uploads])).toEqual([
      [`messages/${MESSAGE}/reply`, [[...door.uploads.keys()][0]]],
      [`messages/${MESSAGE}/reply`, [FAR_OWN]],
    ]);
    expect(outbox.list(STUDIO).map((e) => e.state)).toEqual(["delivered", "delivered"]);
    // Only a new message or a reply names the person's files: any other write keeps none.
    expect(windowOutboxFiles(laptop(door).storeDir, `threads/${THREAD}/read`, { uploads: [shot] })).toEqual([]);
  });

  test("that computer away: the files wait here with the message, no sweep takes them, and they go once when it is back; a retried Send adds nothing", async () => {
    const door = studioDoor();
    const { forward, upload, back, outbox, storeDir, dataDir } = laptop(door);
    const shot = await upload("shot.png", "png-bytes");
    const [held] = listInboxUploads(storeDir);
    forward("messages", { idempotency_key: "a1", body: "Later.", to: { host: "claude-code", session: "ses_far" }, uploads: [shot] });
    expect(only(outbox)).toMatchObject({ state: "queued", left: false });
    // A day and more later, still waiting: the upload sweep keeps the file and its bytes.
    expect(await sweepInboxUploads(storeDir, { keep: () => new Set(outboxHeldUploadsOnDisk(dataDir)), usedBlobs: () => new Set(), now: Date.now() + 2 * DAY })).toEqual([]);
    expect(existsSync(inboxBlobPath(storeDir, held!.sha256))).toBe(true);
    // The page lost the answer and sends again under the same key: the same entry, nothing more held.
    expect(forward("messages", { idempotency_key: "a1", body: "Later.", to: { host: "claude-code", session: "ses_far" }, uploads: [shot] }).fresh).toBe(false);
    await back();
    expect(door.uploadTries()).toBe(1);
    expect(door.writes).toHaveLength(1);
    expect(door.writes[0]!.body.uploads).toEqual([...door.uploads.keys()]);
    expect(only(outbox).state).toBe("delivered");
  });

  test("restarted while it waits: the outbox read from disk still sends the files, then the message", async () => {
    const door = studioDoor();
    const first = laptop(door);
    const shot = await first.upload("shot.png", "png-bytes");
    first.forward("messages", { idempotency_key: "c1", body: "After a restart.", to: { host: "claude-code", session: "ses_far" }, uploads: [shot] });
    const restarted = laptop(door, first.dataDir);
    await restarted.back();
    expect([...door.uploads.values()]).toEqual([{ name: "shot.png", bytes: "png-bytes" }]);
    expect(door.writes[0]!.body.uploads).toEqual([...door.uploads.keys()]);
  });

  test("that computer refuses a file (its own size rule): the write is refused with its words, nothing lands, and the file is kept until the notice goes", async () => {
    const words = { code: "upload_too_large", error: "Not attached: a file is at most 100 MB." };
    const door = studioDoor({ upload: () => Response.json(words, { status: 413 }) });
    const { forward, upload, back, outbox, storeDir, dataDir } = laptop(door);
    const shot = await upload("shot.png", "png-bytes");
    forward("messages", { idempotency_key: "x1", body: "Too big there.", to: { host: "claude-code", session: "ses_far" }, uploads: [shot] });
    await back();
    expect(door.writes).toEqual([]);
    // The forward answers the window with this status and body (`outboxAnswer`): compose shows the words and keeps its own.
    expect(only(outbox)).toMatchObject({ state: "refused", status: 413, answer: words, notice: { kind: "refused" } });
    const sweep = () => sweepInboxUploads(storeDir, { keep: () => new Set(outboxHeldUploadsOnDisk(dataDir)), usedBlobs: () => new Set(), now: Date.now() + DAY + 60_000 });
    expect(await sweep()).toEqual([]);
    outbox.dismiss(only(outbox).key);
    expect(await sweep()).toEqual([shot]);
  });

  test("an older Inbox there without the uploads route: refused in its words, never a silent loss", async () => {
    const door = studioDoor({ upload: () => Response.json({ code: "device_route_not_found", error: "Not a phone route." }, { status: 404 }) });
    const { forward, upload, back, outbox } = laptop(door);
    forward("messages", { idempotency_key: "o1", body: "Old.", to: { host: "claude-code", session: "ses_far" }, uploads: [await upload("shot.png", "png-bytes")] });
    await back();
    expect(door.writes).toEqual([]);
    expect(only(outbox)).toMatchObject({ state: "refused", status: 404, answer: { code: "device_route_not_found", error: "Not a phone route." } });
  });

  test("ids that computer forgot before the message got there (`uploads[0]` not held) go again once, then the message lands", async () => {
    // Its first answer to the message: the ids are gone there (its upload sweep, a day away).
    const door = studioDoor({ write: (_route, _body, n) => (n === 0 ? Response.json({ code: "upload_not_found", error: "uploads[0]: that file is no longer here; attach it again.", field: "uploads[0]" }, { status: 404 }) : undefined) });
    const { forward, upload, back, outbox } = laptop(door);
    forward("messages", { idempotency_key: "f1", body: "Forgot.", to: { host: "claude-code", session: "ses_far" }, uploads: [await upload("shot.png", "png-bytes")] });
    await back();
    expect(door.uploadTries()).toBe(2);
    expect(door.writes).toHaveLength(1);
    expect(door.writes[0]!.body.uploads).toEqual([[...door.uploads.keys()][1]]);
    expect(only(outbox).state).toBe("delivered");
  });

  test("a later write of the person's in that thread waits behind a reply still sending its files; another thread's goes meanwhile", async () => {
    let release!: () => void;
    const door = studioDoor({ gate: new Promise<void>((resolve) => (release = resolve)) });
    const { forward, upload, lane, send, outbox } = laptop(door);
    forward(`messages/${MESSAGE}/reply`, { idempotency_key: "t1", words: "With a file.", questions: [], seen_through_seq: 3, uploads: [await upload("shot.png", "png-bytes")] }, THREAD);
    forward(`threads/${THREAD}/read`, { idempotency_key: "t2" });
    forward("threads/msg_01JZ0000000000000000000009/read", { idempotency_key: "t3" });
    const files = lane.run();
    await outbox.drain(STUDIO, send);
    expect(door.writes.map((w) => w.route)).toEqual(["threads/msg_01JZ0000000000000000000009/read"]);
    release();
    await files;
    await outbox.drain(STUDIO, send);
    expect(door.writes.map((w) => w.route)).toEqual(["threads/msg_01JZ0000000000000000000009/read", `messages/${MESSAGE}/reply`, `threads/${THREAD}/read`]);
  });
});
