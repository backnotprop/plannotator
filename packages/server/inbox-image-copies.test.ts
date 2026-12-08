/**
 * The smaller copies of a picture blob kept on disk (inbox-image-copies.ts, packages/shared/inbox/blob-copies.ts).
 * What regresses without them: the viewer's first look at a picture waits while the Inbox scales the original (empty
 * frames on a slow link), copies left behind on disk once their picture is gone, or copies made for pictures that
 * gain nothing (small ones, GIFs, SVGs). No Inbox is started: the store's own functions on a temp folder.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { inboxBlobPath, recordInboxAttachments, removeUnusedInboxBlobs } from "@plannotator/shared/inbox/attachments";
import { inboxBlobCopyPath, onInboxImageBlobStored, type StoredImageBlob } from "@plannotator/shared/inbox/blob-copies";
import { makeInboxImageCopies, makeInboxImageCopiesOnStore, readStoredInboxImageCopy, storedCopyWidths } from "./inbox-image-copies";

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

    expect(await makeInboxImageCopies(dir, stored[0]!)).toBe(2);
    const copy = readStoredInboxImageCopy(dir, `"${attachment!.sent_sha256}"`, 1600);
    expect(copy).toMatchObject({ contentType: "image/webp", width: 1600, height: 1000 });
    expect(readStoredInboxImageCopy(dir, `"${attachment!.sent_sha256}"`, 800)).toMatchObject({ width: 800, height: 500 });
    // Made once: a second pass finds them.
    expect(await makeInboxImageCopies(dir, stored[0]!)).toBe(0);
  });

  test("no copy for a picture too small to gain, a GIF, an SVG, or one past the pixel cap", () => {
    const blob = (width: number, height: number): StoredImageBlob => ({ sha256: "c".repeat(64), size: 500_000, width, height });
    expect(storedCopyWidths(blob(2880, 1800), "image/png")).toEqual([1600, 800]);
    expect(storedCopyWidths(blob(1200, 800), "image/jpeg")).toEqual([800]);
    expect(storedCopyWidths(blob(700, 500), "image/png")).toEqual([]);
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
    for (const record of [a!, b!]) await makeInboxImageCopies(dir, { sha256: record.sent_sha256, size: record.size, width: record.width, height: record.height });
    expect(existsSync(inboxBlobCopyPath(dir, a!.sent_sha256, 1600))).toBe(true);
    expect(existsSync(inboxBlobCopyPath(dir, b!.sent_sha256, 800))).toBe(true);

    removeUnusedInboxBlobs(dir, new Set([b!.sent_sha256]));
    expect(existsSync(inboxBlobPath(dir, a!.sent_sha256))).toBe(false);
    expect(existsSync(inboxBlobCopyPath(dir, a!.sent_sha256, 1600))).toBe(false);
    expect(existsSync(inboxBlobCopyPath(dir, a!.sent_sha256, 800))).toBe(false);
    expect(existsSync(inboxBlobCopyPath(dir, b!.sent_sha256, 1600))).toBe(true);
    expect(existsSync(inboxBlobCopyPath(dir, b!.sent_sha256, 800))).toBe(true);
  });
});
