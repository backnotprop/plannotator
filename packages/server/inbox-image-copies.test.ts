/**
 * The smaller copies of a picture blob kept on disk (inbox-image-copies.ts, packages/shared/inbox/blob-copies.ts).
 * What regresses without them: the viewer's first look at a picture waits while the Inbox scales the original (empty
 * frames on a slow link), copies left behind on disk once their picture is gone, or copies made for pictures that
 * gain nothing (small ones, GIFs, SVGs). No Inbox is started: the store's own functions on a temp folder.
 */
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import * as realFsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { InboxAttachment } from "@plannotator/core/inbox-types";
import { inboxAttachmentCurrentInfo, inboxBlobPath, recordInboxAttachments, removeUnusedInboxBlobs } from "@plannotator/shared/inbox/attachments";
import { inboxBlobCopiesDir, inboxBlobCopyPath, inboxImageBlobStored, onInboxImageBlobStored, removeOrphanInboxBlobCopies, type StoredImageBlob } from "@plannotator/shared/inbox/blob-copies";
import { captureInboxInlineImages } from "@plannotator/shared/inbox/inline-images";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { imageQuarterTurned, jpegOrientation } from "@plannotator/shared/review-image";
import { createInboxAttachmentRoutes } from "./inbox-attachments";
import { inboxMessageImageRoute } from "./inbox-message-images";
import { makeInboxImageCopies, makeInboxImageCopiesOnStore, readStoredInboxImageCopy, recentInboxPictures, storedCopyWidths, trimInboxImageCopies, COPIES_QUEUE_MAX } from "./inbox-image-copies";
import { everyThreadWorld, unindexed, withReads } from "../../tests/helpers/every-thread-world";

const hasImage = typeof (globalThis as { Bun?: { Image?: unknown } }).Bun?.Image === "function";

/** A PNG of `width` by `height` (RGB, a gradient so it does not compress to nothing). */
function png(width: number, height: number): Uint8Array {
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) raw.set([x % 256, y % 256, 90], row + 1 + x * 3);
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (bytes: Uint8Array) => {
    let c = 0xffffffff;
    for (const b of bytes) c = table[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))];
  return new Uint8Array(parts.flatMap((part) => [...part]));
}

let root = "";
let restoreDataDir: string | undefined;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "inbox-image-copies-"));
  restoreDataDir = process.env.PLANNOTATOR_DATA_DIR;
  process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
});
afterAll(() => {
  onInboxImageBlobStored(null);
  if (restoreDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = restoreDataDir;
});

/** A fresh Inbox folder and a project folder holding `files`. */
function world(files: Record<string, Uint8Array | string>) {
  const dir = mkdtempSync(join(root, "inbox-"));
  const work = join(dir, "..", `${dir.split("/").pop()}-harbor`);
  mkdirSync(work, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(work, name), bytes);
  return { dir: join(dir, "inbox"), work };
}

describe("copies made when a picture is stored", () => {
  test.skipIf(!hasImage)("an agent's picture is announced as stored, and its viewer copies are made and kept beside the blob", async () => {
    const { dir, work } = world({ "checkout.png": png(2000, 1250) });
    const stored: StoredImageBlob[] = [];
    onInboxImageBlobStored((_, blob) => stored.push(blob));
    const [attachment] = await recordInboxAttachments(dir, ["checkout.png"], { base: work, at: "2026-12-08T10:00:00.000Z" });
    onInboxImageBlobStored(null);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ sha256: attachment!.sent_sha256, size: attachment!.size, width: 2000, height: 1250 });

    expect(await makeInboxImageCopies(dir, stored[0]!)).toBe(4);
    const copy = readStoredInboxImageCopy(dir, `"${attachment!.sent_sha256}"`, 1600);
    expect(copy).toMatchObject({ contentType: "image/webp", width: 1600, height: 1000 });
    expect(readStoredInboxImageCopy(dir, `"${attachment!.sent_sha256}"`, 800)).toMatchObject({ width: 800, height: 500 });
    // A tile's and a card's too: no first view scales.
    expect(readStoredInboxImageCopy(dir, `"${attachment!.sent_sha256}"`, 320)).toMatchObject({ width: 320, height: 200 });
    expect(readStoredInboxImageCopy(dir, `"${attachment!.sent_sha256}"`, 128)).toMatchObject({ width: 128, height: 80 });
    // Made once: a second pass finds them.
    expect(await makeInboxImageCopies(dir, stored[0]!)).toBe(0);
  });

  test("no copy for a picture too small to gain, a GIF, an SVG, or one past the pixel cap", () => {
    const blob = (width: number, height: number): StoredImageBlob => ({ sha256: "c".repeat(64), size: 500_000, width, height });
    expect(storedCopyWidths(blob(2880, 1800), "image/png")).toEqual([1600, 800, 320, 128]);
    expect(storedCopyWidths(blob(1200, 800), "image/jpeg")).toEqual([800, 320, 128]);
    expect(storedCopyWidths(blob(700, 500), "image/png")).toEqual([320, 128]);
    expect(storedCopyWidths(blob(120, 90), "image/png")).toEqual([]);
    expect(storedCopyWidths(blob(2880, 1800), "image/gif")).toEqual([]);
    expect(storedCopyWidths(blob(2880, 1800), "image/svg+xml")).toEqual([]);
    expect(storedCopyWidths(blob(10_000, 8_000), "image/png")).toEqual([]);
  });

  test.skipIf(!hasImage)("the running Inbox makes them shortly after the send, off the send itself", async () => {
    const { dir, work } = world({ "wide.png": png(1900, 1000) });
    const stop = makeInboxImageCopiesOnStore();
    try {
      const started = performance.now();
      const [attachment] = await recordInboxAttachments(dir, ["wide.png"], { base: work, at: "2026-12-08T10:00:00.000Z" });
      const target = inboxBlobCopyPath(dir, attachment!.sent_sha256, 1600);
      // Not made inside the send.
      expect(existsSync(target)).toBe(false);
      while (!existsSync(target) && performance.now() - started < 10_000) await new Promise((resolve) => setTimeout(resolve, 50));
      expect(existsSync(target)).toBe(true);
    } finally {
      stop();
    }
  });
});

describe("copies removed with their blob", () => {
  test.skipIf(!hasImage)("a blob no record uses goes, and its copies with it; a used one keeps them", async () => {
    const { dir, work } = world({ "a.png": png(1800, 900), "b.png": png(1700, 900) });
    const [a, b] = await recordInboxAttachments(dir, ["a.png", "b.png"], { base: work, at: "2026-12-08T10:00:00.000Z" });
    for (const record of [a!, b!]) await makeInboxImageCopies(dir, { sha256: record.sent_sha256, size: record.size, width: record.width, height: record.height, media_type: record.media_type });
    expect(existsSync(inboxBlobCopyPath(dir, a!.sent_sha256, 1600))).toBe(true);
    expect(existsSync(inboxBlobCopyPath(dir, b!.sent_sha256, 800))).toBe(true);

    removeUnusedInboxBlobs(dir, new Set([b!.sent_sha256]));
    expect(existsSync(inboxBlobPath(dir, a!.sent_sha256))).toBe(false);
    expect(existsSync(inboxBlobCopyPath(dir, a!.sent_sha256, 1600))).toBe(false);
    expect(existsSync(inboxBlobCopyPath(dir, a!.sent_sha256, 800))).toBe(false);
    expect(existsSync(inboxBlobCopyPath(dir, b!.sent_sha256, 1600))).toBe(true);
    expect(existsSync(inboxBlobCopyPath(dir, b!.sent_sha256, 800))).toBe(true);
  });

  test("a copy's write left half done goes once it is an hour old; a fresh one (a write in progress) stays", () => {
    const { dir } = world({});
    const copies = inboxBlobCopiesDir(dir);
    mkdirSync(copies, { recursive: true });
    const old = join(copies, `${"d".repeat(64)}.w1600.webp.123.1700000000000.tmp`);
    const fresh = join(copies, `${"e".repeat(64)}.w800.webp.123.1700000000001.tmp`);
    writeFileSync(old, "half");
    writeFileSync(fresh, "half");
    const now = Date.now();
    utimesSync(old, new Date(now - 61 * 60_000), new Date(now - 61 * 60_000));
    removeOrphanInboxBlobCopies(dir, now);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });
});

/** An APP1 EXIF segment holding only an Orientation, big- or little-endian. */
function exif(orientation: number, little = false): Uint8Array {
  const u16 = (n: number) => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
  const u32 = (n: number) => (little ? [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24] : [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
  const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
  const payload = [...new TextEncoder().encode("Exif"), 0, 0, ...tiff];
  return new Uint8Array([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload]);
}

/** A JFIF header, then `segment`, then a frame header for `width` by `height`: enough for the header readers. */
function jpegHead(segment: Uint8Array, width: number, height: number): Uint8Array {
  const jfif = [0xff, 0xe0, 0, 16, ...new TextEncoder().encode("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof = [0xff, 0xc0, 0, 11, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0];
  return new Uint8Array([0xff, 0xd8, ...jfif, ...segment, ...sof, 0xff, 0xd9]);
}

describe("a photo turned a quarter by EXIF", () => {
  test("its orientation is read from the header, either byte order; no EXIF reads as upright", () => {
    expect(jpegOrientation(jpegHead(exif(6), 4000, 3000))).toBe(6);
    expect(jpegOrientation(jpegHead(exif(8, true), 4000, 3000))).toBe(8);
    expect(jpegOrientation(jpegHead(exif(3), 4000, 3000))).toBe(3);
    expect(jpegOrientation(jpegHead(new Uint8Array(0), 4000, 3000))).toBe(1);
    expect(imageQuarterTurned(jpegHead(exif(6), 4000, 3000), "image/jpeg")).toBe(true);
    // Turned half (3) or mirrored (2, 4): the same width and height, so a copy still fits.
    expect(imageQuarterTurned(jpegHead(exif(3), 4000, 3000), "image/jpeg")).toBe(false);
    expect(imageQuarterTurned(png(4, 4), "image/png")).toBe(false);
  });

  test.skipIf(!hasImage)("gets no stored copies (laid out at its recorded, unturned size it would read sideways); an upright one does", async () => {
    const Image = (globalThis as unknown as { Bun: { Image: new (bytes: Uint8Array) => { jpeg(o?: { quality?: number }): { bytes(): Promise<Uint8Array> } } } }).Bun.Image;
    const plain = await new Image(png(2000, 1000)).jpeg({ quality: 70 }).bytes();
    const turned = new Uint8Array([0xff, 0xd8, ...exif(6), ...plain.subarray(2)]);
    const upright = new Uint8Array([0xff, 0xd8, ...exif(1), ...plain.subarray(2)]);
    const { dir, work } = world({ "portrait.jpg": turned, "landscape.jpg": upright });
    const [p, l] = await recordInboxAttachments(dir, ["portrait.jpg", "landscape.jpg"], { base: work, at: "2026-12-08T10:00:00.000Z" });
    const blob = (r: InboxAttachment): StoredImageBlob => ({ sha256: r.sent_sha256, size: r.size, width: r.width, height: r.height, media_type: r.media_type });
    expect(p!.media_type).toBe("image/jpeg");
    expect(await makeInboxImageCopies(dir, blob(p!))).toBe(0);
    expect(existsSync(inboxBlobCopyPath(dir, p!.sent_sha256, 1600))).toBe(false);
    expect(await makeInboxImageCopies(dir, blob(l!))).toBe(4);
  });
});

/** The attachment routes over a stand-in store that knows `records` (no Inbox started). */
function routes(dir: string, records: InboxAttachment[]) {
  const store = {
    dir,
    attachment: (id: string) => {
      const attachment = records.find((r) => r.id === id);
      return attachment ? { attachment, message: { id: "msg_01K7M1MMMMMMMMMMMMMMMMMMMM" } } : null;
    },
  } as unknown as InboxStore;
  const handle = createInboxAttachmentRoutes({ store, serverSession: "s", readBody: async () => ({}) });
  return (query: string, id = records[0]!.id, headers?: Record<string, string>) => {
    const url = `http://127.0.0.1/api/inbox/attachments/${id}/image${query}`;
    return handle(new Request(url, { headers }), new URL(url));
  };
}

describe("the image route's copies and their cache", () => {
  test.skipIf(!hasImage)("an address naming the bytes served is kept for good; another hash or none is revalidated as before", async () => {
    const { dir, work } = world({ "checkout.png": png(2000, 1250) });
    const [record] = await recordInboxAttachments(dir, ["checkout.png"], { base: work, at: "2026-12-08T10:00:00.000Z" });
    const get = routes(dir, [record!]);
    const sha = record!.sent_sha256;
    const named = (await get(`?w=1600&h=${sha}`))!;
    expect(named.status).toBe(200);
    expect(named.headers.get("content-type")).toBe("image/webp");
    expect(named.headers.get("x-image-width")).toBe("1600");
    expect(named.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(named.headers.get("etag")).toBe(`"${sha}-w1600"`);
    const again = (await get(`?w=1600&h=${sha}`, record!.id, { "if-none-match": `"${sha}-w1600"` }))!;
    expect(again.status).toBe(304);
    expect(again.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    // The file is no longer those bytes (or the window's hash is behind), or an older window: revalidated.
    expect((await get(`?w=1600&h=${"f".repeat(64)}`))!.headers.get("cache-control")).toBe("private, no-cache");
    expect((await get("?w=1600"))!.headers.get("cache-control")).toBe("private, no-cache");
    const original = (await get(`?h=${sha}`))!;
    expect(original.headers.get("content-type")).toBe("image/png");
    expect(original.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    // The guards are the hash's: a file the route refuses is refused with a valid hash too.
    await expect(get(`?h=${sha}`, "att_01K7M1NNNNNNNNNNNNNNNNNNNN")).rejects.toThrow();
  });

  test("a file rewritten between its hash and its open is served without that hash, never kept for good under it", async () => {
    const { dir, work } = world({ "live.png": png(400, 300) });
    const [record] = await recordInboxAttachments(dir, ["live.png"], { base: work, at: "2026-12-08T10:00:00.000Z" });
    const sha = record!.sent_sha256;
    const known = await inboxAttachmentCurrentInfo(record!, { hash: "always" });
    expect(known.ok && known.sha256).toBe(sha);
    const next = png(500, 300);
    const later = new Date(Date.now() + 60_000);
    const promises = { ...realFsPromises };
    let rewritten = false;
    mock.module("node:fs/promises", () => ({
      ...promises,
      open: (path: string, ...rest: unknown[]) => {
        if (!rewritten && path === record!.path) (rewritten = true, writeFileSync(path, next), utimesSync(path, later, later));
        return (promises.open as (...args: unknown[]) => unknown)(path, ...rest);
      },
    }));
    try {
      const answer = (await routes(dir, [record!])(`?h=${sha}`))!;
      expect(rewritten).toBe(true);
      expect(new Uint8Array(await answer.arrayBuffer())).toEqual(next);
      expect(answer.headers.get("cache-control")).toBe("private, no-cache");
      expect(answer.headers.get("etag")).not.toBe(`"${sha}"`);
    } finally {
      mock.module("node:fs/promises", () => promises);
    }
  });

  test.skipIf(!hasImage)("a picture that cannot be scaled is the original, kept for good when asked for by its hash", async () => {
    // A PNG header for 2000 x 1250 over pixel data that does not decode.
    const broken = png(2000, 1250);
    broken.fill(7, 60, broken.length - 12);
    const { dir, work } = world({ "broken.png": broken });
    const [record] = await recordInboxAttachments(dir, ["broken.png"], { base: work, at: "2026-12-08T10:00:00.000Z" });
    const answer = (await routes(dir, [record!])(`?w=1600&h=${record!.sent_sha256}`))!;
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("image/png");
    expect(answer.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(broken);
  });

  test.skipIf(!hasImage)("the copy kept on disk is the one served, and the route keeps the copies it makes", async () => {
    const { dir, work } = world({ "kept.png": png(1900, 1200) });
    const [record] = await recordInboxAttachments(dir, ["kept.png"], { base: work, at: "2026-12-08T10:00:00.000Z" });
    const sha = record!.sent_sha256;
    // A copy on disk that is not what scaling this picture would make: served as it is, so it was read, not made.
    const Image = (globalThis as unknown as { Bun: { Image: new (bytes: Uint8Array) => { webp(o?: { quality?: number }): { bytes(): Promise<Uint8Array> } } } }).Bun.Image;
    const stored = await new Image(png(1600, 1010)).webp({ quality: 50 }).bytes();
    mkdirSync(inboxBlobCopiesDir(dir), { recursive: true });
    writeFileSync(inboxBlobCopyPath(dir, sha, 1600), stored);
    const get = routes(dir, [record!]);
    const answer = (await get(`?w=1600&h=${sha}`))!;
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(new Uint8Array(stored));
    expect(answer.headers.get("x-image-height")).toBe("1010");
    // The 800 copy was not kept: the route makes it, and keeps it for next time.
    expect(existsSync(inboxBlobCopyPath(dir, sha, 800))).toBe(false);
    expect((await get(`?w=800&h=${sha}`))!.status).toBe(200);
    expect(readFileSync(inboxBlobCopyPath(dir, sha, 800)).byteLength).toBeGreaterThan(0);
    // A hit reads neither the file nor its blob (the file's stat only): with the blob gone the copy is still served.
    unlinkSync(inboxBlobPath(dir, sha));
    const hit = (await get(`?w=1600&h=${sha}`))!;
    expect(new Uint8Array(await hit.arrayBuffer())).toEqual(new Uint8Array(stored));
    // A hash never answers for a file that is gone: the address is read as one without it.
    unlinkSync(join(work, "kept.png"));
    await expect(get(`?w=1600&h=${sha}`)).rejects.toThrow();
    await expect(get("?w=1600")).rejects.toThrow();
  });
});

describe("a picture a message's text shows", () => {
  test("is announced once its capture is committed (at send or on open), so its copies are made then, not on its first view", async () => {
    const { dir, work } = world({ "shot.png": png(400, 300) });
    const stored: StoredImageBlob[] = [];
    onInboxImageBlobStored((_, blob) => stored.push(blob));
    try {
      const captured = await captureInboxInlineImages(dir, { body: "![shot](shot.png)", root: work, anywhere: true, sentAt: "2026-12-08T10:00:00.000Z", stage: true });
      // Staged: a send the store may still refuse makes nothing.
      expect(stored).toHaveLength(0);
      await captured.commit();
      expect(stored).toEqual([{ sha256: captured.images[0]!.sent_sha256, size: captured.images[0]!.size, width: 400, height: 300, media_type: "image/png" }]);
    } finally {
      onInboxImageBlobStored(null);
    }
  });

  test.skipIf(!hasImage)("its route serves the copy kept on disk, kept for good by its hash, and revalidated once the file is other bytes", async () => {
    const folder = realpathSync(mkdtempSync(join(root, "text-picture-")));
    const store = InboxStore.open(join(folder, "data"));
    const project = store.ensureProject({ name: "harbor", root: folder });
    writeFileSync(join(folder, "shot.png"), png(1900, 1000));
    const captured = await captureInboxInlineImages(store.dir, { body: "![shot](shot.png)", root: folder, anywhere: true, sentAt: new Date().toISOString() });
    const image = captured.images[0]!;
    const message = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" }, body: "![shot](shot.png)" }).message;
    store.addCapturedImages(message.id, [image], ["shot.png"]);
    expect(await makeInboxImageCopies(store.dir, { sha256: image.sent_sha256, size: image.size, width: image.width, height: image.height, media_type: image.media_type })).toBe(4);
    // A copy on disk that scaling would not make: served as it is, so no scale ran on the view.
    const Image = (globalThis as unknown as { Bun: { Image: new (bytes: Uint8Array) => { webp(o?: { quality?: number }): { bytes(): Promise<Uint8Array> } } } }).Bun.Image;
    const kept = await new Image(png(320, 170)).webp({ quality: 40 }).bytes();
    writeFileSync(inboxBlobCopyPath(store.dir, image.sent_sha256, 320), kept);
    const get = (query: string) => {
      const url = new URL(`http://127.0.0.1/api/inbox/messages/${message.id}/image?path=shot.png${query}`);
      return inboxMessageImageRoute(new Request(url), url, store);
    };
    const tile = (await get(`&w=320&h=${image.sent_sha256}`))!;
    expect(new Uint8Array(await tile.arrayBuffer())).toEqual(new Uint8Array(kept));
    expect(tile.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect((await get("&w=320"))!.headers.get("cache-control")).toBe("private, no-cache");
    // The agent wrote other bytes at that path: a hash kept from before (a window not yet told, a copied link) gets
    // the bytes now, revalidated, never the old copy; the window names the file's hash now once told (fileNowSha).
    const now = png(1900, 1001);
    writeFileSync(join(folder, "shot.png"), now);
    const stale = (await get(`&w=320&h=${image.sent_sha256}`))!;
    expect(stale.headers.get("cache-control")).toBe("private, no-cache");
    expect(new Uint8Array(await stale.arrayBuffer())).not.toEqual(new Uint8Array(kept));
    const changed = (await get(`&w=320&h=${createHash("sha256").update(now).digest("hex")}`))!;
    expect(changed.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(new Uint8Array(await changed.arrayBuffer())).not.toEqual(new Uint8Array(kept));
    // With the file gone, a hash names nothing: the address is read as one without it, and the file is not there.
    unlinkSync(join(folder, "shot.png"));
    expect((await get(`&w=320&h=${image.sent_sha256}`))!.status).toBeGreaterThanOrEqual(400);
    expect((await get(`&w=320`))!.status).toBeGreaterThanOrEqual(400);
  });
});

describe("copies in Settings → Storage", () => {
  test("count with their picture and go with it", async () => {
    const folder = realpathSync(mkdtempSync(join(root, "copies-storage-")));
    const store = InboxStore.open(join(folder, "data"));
    const project = store.ensureProject({ name: "harbor", root: folder });
    writeFileSync(join(folder, "wide.png"), png(1000, 600));
    const attachments = await recordInboxAttachments(store.dir, ["wide.png"], { base: folder, at: new Date().toISOString() });
    const message = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "ses_a", name: "Claude Code" }, body: "Wide", attachments }).message;
    const before = store.diskUsage();
    mkdirSync(inboxBlobCopiesDir(store.dir), { recursive: true });
    const sha = attachments[0]!.sent_sha256;
    writeFileSync(inboxBlobCopyPath(store.dir, sha, 320), new Uint8Array(3_000));
    writeFileSync(inboxBlobCopyPath(store.dir, sha, 128), new Uint8Array(1_000));
    const after = store.diskUsage();
    expect(after.bytes - before.bytes).toBe(4_000);
    expect(after.projects[0]!.bytes - before.projects[0]!.bytes).toBe(4_000);
    expect(after.projects[0]!.threads[0]!.bytes - before.projects[0]!.threads[0]!.bytes).toBe(4_000);

    const handle = createInboxAttachmentRoutes({ store, serverSession: "s", readBody: async (req) => (await req.json()) as Record<string, unknown> });
    const req = new Request(`http://127.0.0.1:4100/api/inbox/threads/${message.thread_id}/delete`, { method: "POST", headers: { "Content-Type": "application/json", origin: "http://127.0.0.1:4100", host: "127.0.0.1:4100" }, body: JSON.stringify({ serverSession: "s" }) });
    const answer = (await handle(req, new URL(req.url)))!;
    expect(answer.status).toBe(200);
    expect(existsSync(inboxBlobCopyPath(store.dir, sha, 320))).toBe(false);
    expect(existsSync(inboxBlobCopyPath(store.dir, sha, 128))).toBe(false);
  });
});

describe("the copies folder's limit", () => {
  test("over it, the copies used longest ago go first, down to 90%; under it nothing goes", async () => {
    const dir = realpathSync(mkdtempSync(join(root, "copies-limit-")));
    mkdirSync(inboxBlobCopiesDir(dir), { recursive: true });
    const now = Date.now();
    const names = ["a", "b", "c", "d"].map((c, i) => {
      const path = inboxBlobCopyPath(dir, c.repeat(64), 800);
      writeFileSync(path, new Uint8Array(1_000));
      utimesSync(path, new Date(now - (4 - i) * 86_400_000), new Date(now - (4 - i) * 86_400_000));
      return path;
    });
    expect(await trimInboxImageCopies(dir, 4_000)).toBe(4_000);
    expect(names.every((path) => existsSync(path))).toBe(true);
    // Used today: the oldest by mtime, read now, moves to the back.
    readStoredInboxImageCopy(dir, `"${"a".repeat(64)}"`, 800);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await trimInboxImageCopies(dir, 3_000)).toBe(2_000);
    expect(names.map((path) => existsSync(path))).toEqual([true, false, false, true]);
  });

  test("removes only copies: a blob, a write in progress and any other file stay", async () => {
    const dir = realpathSync(mkdtempSync(join(root, "copies-limit-only-")));
    mkdirSync(inboxBlobCopiesDir(dir), { recursive: true });
    mkdirSync(join(dir, "blobs"), { recursive: true });
    const old = new Date(Date.now() - 30 * 86_400_000);
    const copy = inboxBlobCopyPath(dir, "e".repeat(64), 800);
    const kept = [join(inboxBlobCopiesDir(dir), "notes.webp"), `${copy}.123.456.tmp`, inboxBlobPath(dir, "e".repeat(64))];
    for (const path of [copy, ...kept]) (writeFileSync(path, new Uint8Array(1_000)), utimesSync(path, old, old));
    expect(await trimInboxImageCopies(dir, 0)).toBe(0);
    expect(existsSync(copy)).toBe(false);
    expect(kept.every((path) => existsSync(path))).toBe(true);
  });
});

describe("an import of hundreds of pictures", () => {
  test.skipIf(!hasImage)("at most 128 wait for their copies; the rest are made on their first request", async () => {
    const dir = realpathSync(mkdtempSync(join(root, "copies-import-")));
    mkdirSync(join(dir, "blobs"), { recursive: true });
    const blobs: StoredImageBlob[] = [];
    for (let i = 0; i < 300; i++) {
      const bytes = png(200 + i, 100);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      writeFileSync(inboxBlobPath(dir, sha256), bytes);
      blobs.push({ sha256, size: bytes.length, width: 200 + i, height: 100, media_type: "image/png" });
    }
    const stop = makeInboxImageCopiesOnStore();
    try {
      for (const blob of blobs) inboxImageBlobStored(dir, blob);
      let made = -1;
      for (let same = 0; same < 8; ) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const now = blobs.filter((blob) => existsSync(inboxBlobCopyPath(dir, blob.sha256, 128))).length;
        same = now === made && now >= COPIES_QUEUE_MAX ? same + 1 : 0;
        made = now;
      }
      expect(made).toBe(COPIES_QUEUE_MAX);
    } finally {
      stop();
    }
  }, 30_000);
});

test("the backfill's pictures read only recent threads with a picture, and are the ones it found reading every thread", () => {
  const w = everyThreadWorld();
  try {
    const now = Date.parse("2026-10-20T00:00:00.000Z");
    const before = recentInboxPictures(unindexed(w.store), now);
    expect(before.length).toBeGreaterThan(4);
    expect(recentInboxPictures(w.store, now)).toEqual(before);
    const evicted = w.evicted();
    const { value, reads } = withReads(evicted, () => recentInboxPictures(evicted, now));
    expect(value).toEqual(before);
    const since = now - 14 * 86_400_000;
    const recent = w.store.threadIds().filter((id) => {
      const ids = w.store.threadMessageIds(id);
      const messages = ids.map((m) => w.store.message(m)!);
      return Date.parse(messages.at(-1)!.created_at) >= since && messages.some((m) => [...(m.attachments ?? []), ...(m.inline_images ?? [])].some((f) => f.kind === "image"));
    });
    expect(reads).toBeLessThanOrEqual(recent.length);
    // A window that takes in the generated threads' pictures too.
    const wide = Date.parse("2026-10-14T00:00:00.000Z");
    expect(recentInboxPictures(w.evicted(), wide)).toEqual(recentInboxPictures(unindexed(w.store), wide));
  } finally {
    w.remove();
  }
});
