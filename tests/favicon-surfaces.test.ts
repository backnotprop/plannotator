import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { FAVICON_ICO_BYTES, FAVICON_PNG_BYTES } from "../packages/core/favicon";

// The server-served entry points link /favicon.ico with its sizes and no type:
// handleFavicon() answers the one multi-size .ico (Tater sitting), and its
// response Content-Type is the declaration.
const SERVED_FAVICON_LINK = '<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">';
// The portal is a static site with no Plannotator server, so its favicon is
// the .ico the vite plugin emits and it keeps the typed hint.
const STATIC_FAVICON_LINK =
  '<link rel="icon" type="image/x-icon" sizes="16x16 32x32 48x48" href="/favicon.ico">';
// The marketing site shows the apps' favicon (the owner, 2026-12-21: "the Plannotator inbox favicon should be the
// main site favicon as well (laptop dude)"). It is a static site, so the icons are plain files: the Inbox's own
// builds byte for byte. No SVG link: there is no vector of the sprite, and a linked SVG would win over the .ico.
const MARKETING_FAVICON_LINKS = [
  '<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
];
// The touch icon is the sprite on an opaque white ground (a phone paints a transparent one black).
const MARKETING_TOUCH_ICON_SHA256 = "beb01b4ec30f42cf97d8417cde1561c31e2a2fc463a48154fcd484718c5cd13b";

interface PngStats {
  width: number;
  height: number;
  transparentPixels: number;
  partialAlphaPixels: number;
  opaquePixels: number;
}

function paethPredictor(left: number, above: number, upperLeft: number): number {
  const prediction = left + above - upperLeft;
  const leftDistance = Math.abs(prediction - left);
  const aboveDistance = Math.abs(prediction - above);
  const upperLeftDistance = Math.abs(prediction - upperLeft);

  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left;
  return aboveDistance <= upperLeftDistance ? above : upperLeft;
}

function inspectPng(bytes: Uint8Array): PngStats {
  const buffer = Buffer.from(bytes);
  expect(Array.from(buffer.subarray(0, 8))).toEqual([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  expect(buffer[24]).toBe(8);
  // Colour type 2 is RGB, 6 is RGBA. The studio's file decides which.
  const colorType = buffer[25];
  expect([2, 6]).toContain(colorType);
  expect(buffer[28]).toBe(0);

  const idatChunks: Buffer[] = [];
  let offset = 8;
  while (offset < buffer.length) {
    const chunkLength = buffer.readUInt32BE(offset);
    const chunkType = buffer.toString("ascii", offset + 4, offset + 8);
    if (chunkType === "IDAT") {
      idatChunks.push(buffer.subarray(offset + 8, offset + 8 + chunkLength));
    }
    offset += chunkLength + 12;
  }

  const inflated = inflateSync(Buffer.concat(idatChunks));
  const bytesPerPixel = colorType === 6 ? 4 : 3;
  const stride = width * bytesPerPixel;
  const pixels = Buffer.alloc(stride * height);
  let inputOffset = 0;

  for (let y = 0; y < height; y += 1) {
    const filter = inflated[inputOffset];
    inputOffset += 1;
    expect(filter).toBeLessThanOrEqual(4);

    for (let x = 0; x < stride; x += 1) {
      const left = x >= bytesPerPixel ? pixels[y * stride + x - bytesPerPixel] : 0;
      const above = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upperLeft =
        y > 0 && x >= bytesPerPixel
          ? pixels[(y - 1) * stride + x - bytesPerPixel]
          : 0;
      const predictor =
        filter === 1
          ? left
          : filter === 2
            ? above
            : filter === 3
              ? Math.floor((left + above) / 2)
              : filter === 4
                ? paethPredictor(left, above, upperLeft)
                : 0;
      pixels[y * stride + x] = (inflated[inputOffset] + predictor) & 0xff;
      inputOffset += 1;
    }
  }

  let transparentPixels = 0;
  let partialAlphaPixels = 0;
  let opaquePixels = 0;
  for (let offset = bytesPerPixel - 1; offset < pixels.length; offset += bytesPerPixel) {
    const alpha = colorType === 6 ? pixels[offset] : 0xff;
    if (alpha === 0) transparentPixels += 1;
    else if (alpha === 0xff) opaquePixels += 1;
    else partialAlphaPixels += 1;
  }

  return { width, height, transparentPixels, partialAlphaPixels, opaquePixels };
}

async function readRepoFile(path: string): Promise<Buffer> {
  return readFile(new URL(`../${path}`, import.meta.url));
}

describe("favicon surfaces", () => {
  test("every product HTML entry point references the expected favicon", async () => {
    for (const path of ["apps/hook/index.html", "apps/review/index.html", "apps/inbox/index.html"]) {
      const html = (await readRepoFile(path)).toString();
      expect(html).toContain(SERVED_FAVICON_LINK);
      expect(html).not.toContain('rel="icon" type=');
      expect(html).not.toContain('href="/favicon.png"');
    }

    expect((await readRepoFile("apps/portal/index.html")).toString()).toContain(
      STATIC_FAVICON_LINK,
    );

    // Only the Inbox is installed as an app: its server answers the manifest
    // and the touch icon (packages/server/inbox-app-icons.ts).
    const inbox = (await readRepoFile("apps/inbox/index.html")).toString();
    expect(inbox).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">');
    expect(inbox).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');

    for (const path of [
      "apps/marketing/src/layouts/Base.astro",
      "apps/marketing/public/tui-annotate/index.html",
    ]) {
      const html = (await readRepoFile(path)).toString();
      for (const link of MARKETING_FAVICON_LINKS) expect(html).toContain(link);
      expect(html).not.toContain("/favicon.png");
      expect(html).not.toContain("/favicon.svg");
    }
  });

  test("the share portal emits its favicon from the shared application asset", async () => {
    const portalConfig = (await readRepoFile("apps/portal/vite.config.ts")).toString();
    expect(portalConfig).toContain("fileName: 'favicon.ico'");
    expect(portalConfig).toContain("source: FAVICON_ICO_BYTES");
    expect(portalConfig).toContain("fileName: 'favicon.png'");
    expect(portalConfig).toContain("source: FAVICON_PNG_BYTES");
  });

  test("/favicon.png is the one icon as a square 64 PNG, the sprite padded on a transparent ground", () => {
    const stats = inspectPng(FAVICON_PNG_BYTES);
    expect(stats).toMatchObject({ width: 64, height: 64 });
    // The sprite is taller than wide: padded, never stretched, so the sides are transparent.
    expect(stats.transparentPixels).toBeGreaterThan(0);
    expect(stats.opaquePixels).toBeGreaterThan((64 * 64) / 4);
  });

  test("the marketing site's icons are the Inbox's favicon", async () => {
    // Not linked from the head, but outside sites and caches still ask for https://plannotator.ai/favicon.png.
    expect((await readRepoFile("apps/marketing/public/favicon.ico")).equals(Buffer.from(FAVICON_ICO_BYTES))).toBe(true);
    expect((await readRepoFile("apps/marketing/public/favicon.png")).equals(Buffer.from(FAVICON_PNG_BYTES))).toBe(true);
    expect(existsSync(new URL("../apps/marketing/public/favicon.svg", import.meta.url))).toBe(false);

    const touchBytes = await readRepoFile("apps/marketing/public/apple-touch-icon.png");
    expect(createHash("sha256").update(touchBytes).digest("hex")).toBe(MARKETING_TOUCH_ICON_SHA256);
    const touch = inspectPng(touchBytes);
    expect(touch).toMatchObject({ width: 180, height: 180, transparentPixels: 0, partialAlphaPixels: 0 });
  });
});
