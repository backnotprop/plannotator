/**
 * The upload sweep against everything that can happen while it runs (docs/agent-guides/inbox-compose.md, Uploads). It
 * lists and reads off the event loop, so any of these lands in the middle of it. What regresses: a file the person
 * uploaded, drafted, or sent, or one an agent sent, whose bytes the sweep removes from under it. Each case runs with
 * the act at a different moment of the sweep. Compose's own sweep on a store in a temp
 * folder; an Inbox starts only for the files read at its start. Also: what cannot be read keeps the files it may name.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inboxId } from "@plannotator/core/inbox-types";
import { inboxBlobPath, recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { inboxBlobCopiesDir, inboxBlobCopyPath } from "@plannotator/shared/inbox/blob-copies";
import { saveInboxCommentDraft } from "@plannotator/shared/inbox/comment-drafts";
import { readInboxDraft, saveInboxDraft } from "@plannotator/shared/inbox/drafts";
import { captureInboxInlineImages } from "@plannotator/shared/inbox/inline-images";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { assertInboxUploadsPending, INBOX_UPLOAD_KEEP_MS, inboxUploadAttachments, listInboxUploads, readInboxUpload, receiveInboxUpload, removeInboxUploads } from "@plannotator/shared/inbox/uploads";
import { startInboxServer } from "./inbox";
import { createInboxCompose } from "./inbox-compose";
import { keepInboxImageCopy } from "./inbox-image-copies";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const OLD = new Date(Date.now() - INBOX_UPLOAD_KEEP_MS - 60_000).toISOString();
const now = () => new Date().toISOString();
const MOMENTS = 40;
const OTHERS = 200;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const upload = (dir: string, name: string, bytes: Uint8Array, at: string) => receiveInboxUpload(dir, name, new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(), { at });

/** Compose on this store, for its sweep alone. */
function sweeper(store: InboxStore) {
  let asked = () => {};
  /** The sweep asks what is kept now: the moment just before it deletes. */
  const deciding = new Promise<void>((resolve) => (asked = resolve));
  const lines: string[] = [];
  const compose = createInboxCompose({ store, now: () => new Date(), keepUploads: () => (asked(), []), log: (line: string) => lines.push(line) } as unknown as Parameters<typeof createInboxCompose>[0]);
  return { compose, deciding, lines };
}

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-upload-sweep-")));
  roots.push(root);
  const store = InboxStore.open(join(root, "data"));
  const project = store.ensureProject({ name: "repo", root });
  const thread = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "pi", session: "s", name: null }, body: "Here." }).message.thread_id;
  // Enough that the sweep is under way for a while on either side of the one looked at.
  const old = await upload(store.dir, "shot.png", PNG, OLD);
  for (let i = 0; i < OTHERS; i++) {
    const other = { ...old, upload_id: inboxId("upl"), name: `other-${i}.txt`, sha256: i.toString(16).padStart(64, "0") };
    writeFileSync(join(store.dir, "uploads", "pending", `${other.upload_id}.json`), JSON.stringify(other));
  }
  return { root, dir: store.dir, store, project, thread, old, ...sweeper(store) };
}
type World = Awaited<ReturnType<typeof world>>;

/** Run `act` at each of many moments of a sweep; it answers what must still be there once the sweep ends. */
async function during(act: (w: World, moment: number) => Promise<() => void> | (() => void), prepare?: (w: World) => void): Promise<void> {
  for (let moment = 0; moment < MOMENTS; moment++) {
    const w = await world();
    prepare?.(w);
    const sweep = w.compose.sweep();
    // Half from its start, half from when it decides.
    if (moment % 2) await Promise.race([w.deciding, sweep]);
    for (let i = 0; i < moment >> 1; i++) await new Promise((next) => setImmediate(next));
    const check = await act(w, moment);
    await sweep;
    check();
  }
}

const holds = (w: World, id: string) => {
  const kept = readInboxUpload(w.dir, id);
  expect(kept).not.toBeNull();
  expect(readFileSync(inboxBlobPath(w.dir, kept!.sha256)).equals(PNG)).toBe(true);
};
/** The save took the file, so it must be there; one that refused it told the person. */
const kept = (w: World, took: boolean) => () => {
  if (took) holds(w, w.old.upload_id);
};

describe("a file used again while the sweep runs stays", () => {
  test("the same bytes uploaded again", async () => {
    await during(async (w) => {
      const again = await upload(w.dir, "again.png", PNG, now());
      return () => holds(w, again.upload_id);
    });
  });

  test("a New message draft saved with it", async () => {
    await during((w) => {
      const id = inboxId("drf");
      try {
        saveInboxDraft(w.dir, id, { body: "Look", files: [w.old.upload_id], base: null }, now());
      } catch {}
      return kept(w, readInboxDraft(w.dir, id) !== null);
    });
  });

  test("a comment draft saved with it", async () => {
    await during((w) => {
      const saved = saveInboxCommentDraft(w.dir, w.thread, { key: "c", text: "See", images: [{ path: `${w.old.upload_id}/shot.png`, name: "shot.png" }], base: null });
      return kept(w, "draft" in saved && saved.draft!.images.length > 0);
    });
  });

  test("a reply draft saved with it", async () => {
    await during((w) => {
      let took = false;
      try {
        took = !!w.store.saveReplyDraft(w.thread, { base: null, body: "See", files: [w.old.upload_id], all_files: true })?.files?.length;
      } catch {}
      return kept(w, took);
    });
  });

  test("a Send that is copying it", async () => {
    await during(async (w) => {
      if (!readInboxUpload(w.dir, w.old.upload_id)) return () => {};
      const ids = [w.old.upload_id];
      const attachments = await inboxUploadAttachments(w.dir, ids, now());
      assertInboxUploadsPending(w.dir, ids, attachments);
      // Trust and start waits here before the thread is written.
      await Bun.sleep(2);
      w.store.startPersonThread({ project_id: w.project.id, body: "files", to: { host: "pi", session: "s" }, idempotency_key: "k", attachments });
      removeInboxUploads(w.dir, ids);
      return () => expect(existsSync(inboxBlobPath(w.dir, w.old.sha256))).toBe(true);
    });
  });

  test("an agent's message with the same file attached, or shown in its words", async () => {
    for (const how of ["attached", "shown"] as const) {
      await during(async (w) => {
        const path = join(w.root, "agent.png");
        writeFileSync(path, PNG);
        const body = how === "shown" ? `![shot](${path})` : "Here.";
        const attachments = how === "attached" ? await recordInboxAttachments(w.dir, [path], { base: w.root, at: now() }) : undefined;
        const inline = how === "shown" ? (await captureInboxInlineImages(w.dir, { body, root: w.root, sentAt: now() })).images : undefined;
        expect((attachments ?? inline)!).toHaveLength(1);
        await Bun.sleep(2);
        w.store.sendMessage({ project_id: w.project.id, author: { kind: "agent", host: "pi", session: "s", name: null }, body, attachments, inline_images: inline });
        return () => expect(existsSync(inboxBlobPath(w.dir, w.old.sha256))).toBe(true);
      });
    }
  });

  test("a picture's smaller copy, once the picture is back", async () => {
    let copy = "";
    await during(
      async (w, moment) => {
        // Once the sweep is this far into the copies folder.
        const left = () => readdirSync(inboxBlobCopiesDir(w.dir)).length;
        for (let i = 0; i < 2_000 && left() > OTHERS + 1 - moment * 4; i++) await new Promise((next) => setImmediate(next));
        await upload(w.dir, "again.png", PNG, now());
        keepInboxImageCopy(w.dir, `"${w.old.sha256}"`, 640, { bytes: PNG, contentType: "image/webp", width: 1, height: 1 });
        return () => expect(existsSync(copy)).toBe(true);
      },
      (w) => {
        // Left from before: its picture is gone, so the sweep is after it.
        removeInboxUploads(w.dir, [w.old.upload_id]);
        rmSync(inboxBlobPath(w.dir, w.old.sha256));
        mkdirSync(inboxBlobCopiesDir(w.dir), { recursive: true });
        for (let i = 0; i < OTHERS; i++) writeFileSync(inboxBlobCopyPath(w.dir, i.toString(16).padStart(64, "0"), 640), "copy");
        copy = inboxBlobCopyPath(w.dir, w.old.sha256, 640);
        writeFileSync(copy, "copy");
      },
    );
  });

  test("another process uploading the same bytes to the same folder", async () => {
    const w = await world();
    const script = join(w.root, "uploader.ts");
    writeFileSync(
      script,
      `import { receiveInboxUpload, removeInboxUploads } from ${JSON.stringify(join(import.meta.dir, "../shared/inbox/uploads.ts"))};
const [dir, old] = process.argv.slice(2);
const bytes = Buffer.from(${JSON.stringify(PNG.toString("base64"))}, "base64");
const put = (at) => receiveInboxUpload(dir, "x.png", new Blob([bytes]).stream(), { at });
for await (const line of console) {
  if (line === "old") { await put(old); console.log("ok"); continue; }
  await Bun.sleep(Number(line) / 10);
  console.log((await put(new Date().toISOString())).upload_id);
}`,
    );
    const child = Bun.spawn([process.execPath, script, w.dir, OLD], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
    const lines = child.stdout.pipeThrough(new TextDecoderStream()).getReader();
    const ask = async (line: string) => {
      child.stdin.write(`${line}\n`);
      child.stdin.flush();
      return (await lines.read()).value!.trim();
    };
    try {
      for (let i = 0; i < 150; i++) {
        await ask("old");
        const told = ask(String(i % 50));
        await w.compose.sweep();
        const id = await told;
        await w.compose.sweep();
        holds(w, id);
        removeInboxUploads(w.dir, [id]);
      }
    } finally {
      child.kill();
      await child.exited;
    }
  }, 30_000);
});

/** A real file nobody may read: root reads it all the same, and Windows has no such mode. */
const canLock = process.platform !== "win32" && process.getuid?.() !== 0;
const left = (w: World) => listInboxUploads(w.dir).map((u) => u.upload_id);

test.skipIf(!canLock)("a draft that cannot be read keeps every old upload, said once; temp files still go", async () => {
  const w = await world();
  const id = inboxId("drf");
  saveInboxDraft(w.dir, id, { body: "Look", files: [w.old.upload_id], base: null }, now());
  const draft = join(w.dir, "drafts", `${id}.json`);
  const temp = join(w.dir, "blobs", ".upload.1.1.aa.tmp");
  writeFileSync(temp, "half");
  utimesSync(temp, 1, 1);
  chmodSync(draft, 0);
  await w.compose.sweep();
  await w.compose.sweep();
  expect(left(w)).toHaveLength(OTHERS + 1);
  expect(existsSync(temp)).toBe(false);
  expect(w.lines).toEqual([expect.stringContaining(draft)]);
  chmodSync(draft, 0o600);
  await w.compose.sweep();
  expect(left(w)).toEqual([w.old.upload_id]);
  holds(w, w.old.upload_id);
});

test.skipIf(!canLock)("a reply draft the store could not read at its start keeps its files", async () => {
  const w = await world();
  w.store.saveReplyDraft(w.thread, { base: null, body: "See", files: [w.old.upload_id], all_files: true });
  const draft = join(w.dir, "reply-drafts", `${w.thread}.json`);
  chmodSync(draft, 0);
  const again = sweeper(InboxStore.open(join(w.root, "data")));
  await again.compose.sweep();
  expect(left(w)).toHaveLength(OTHERS + 1);
  // Readable again, the store still has not read it.
  chmodSync(draft, 0o600);
  await again.compose.sweep();
  expect(left(w)).toEqual([w.old.upload_id]);
  // Cut short on disk: what it still names stays.
  writeFileSync(draft, readFileSync(draft, "utf8").slice(0, -3));
  await sweeper(InboxStore.open(join(w.root, "data"))).compose.sweep();
  holds(w, w.old.upload_id);
});

test("a folder named as a draft stops nothing", async () => {
  const w = await world();
  for (const dir of ["drafts", "comment-drafts", "reply-drafts", "uploads/pending"]) mkdirSync(join(w.dir, dir, dir === "uploads/pending" ? `${inboxId("upl")}.json` : "bad.json"), { recursive: true });
  await w.compose.sweep();
  expect(left(w)).toEqual([]);
  expect(w.lines).toEqual([]);
});

test("what a start cannot read of the Combines, the assistant's messages and the scheduled ones keeps its files, restart after restart", async () => {
  const w = await world();
  const [combined, waiting, scheduled] = left(w).filter((id) => id !== w.old.upload_id) as [string, string, string];
  writeFileSync(join(w.dir, "combines.json"), `{"v":1,"combines":[{"files":[{"upload":"${combined}"}`);
  writeFileSync(join(w.dir, "assistant-pending.json"), `[{"ticket":"t","uploads":["${waiting}"]`);
  writeFileSync(join(w.dir, "later.jsonl"), `{"id":"l","request":{"uploads":["${scheduled}"]\n`);
  for (let i = 0; i < 2; i++) {
    const server = await startInboxServer({ dataDir: join(w.root, "data"), phones: false });
    await server.uploadsSwept;
    server.stop();
    expect(left(w).sort()).toEqual([combined, waiting, scheduled].sort());
  }
  const names = readdirSync(w.dir);
  for (const list of ["combines.json", "assistant-pending.json"]) expect(names.filter((name) => name.startsWith(`${list}.unread-`))).toHaveLength(1);
}, 30_000);

test("a stopped Inbox's sweep deletes nothing more", async () => {
  const w = await world();
  const sweep = w.compose.sweep();
  w.compose.stopSweep();
  await sweep;
  expect(listInboxUploads(w.dir)).toHaveLength(OTHERS + 1);
});
