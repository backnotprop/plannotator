import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  CLASSIC_FAVICON_DATA_URL,
  CLASSIC_FAVICON_SVG,
  FAVICON_ICO_BYTES,
  FAVICON_PNG_BYTES,
  FAVICON_PNG_DATA_URL,
  FAVICON_SVG,
  faviconBody,
  faviconIcoBody,
} from "./favicon";

const asset = (name: string) => readFileSync(new URL(`../inbox/assets/favicon/${name}`, import.meta.url));

describe("production favicon (Tater sitting, the one icon everybody gets)", () => {
  test("the embedded icons are the committed builds, byte for byte", () => {
    // A rebuilt asset with a stale embed (or the other way round) would ship two different icons.
    expect(Buffer.from(FAVICON_ICO_BYTES).equals(asset("favicon.ico"))).toBe(true);
    expect(Buffer.from(FAVICON_PNG_BYTES).equals(asset("favicon-64.png"))).toBe(true);
  });

  test("the .ico holds square 16, 32 and 48 frames; the PNG is a square 64", () => {
    const view = new DataView(FAVICON_ICO_BYTES.buffer, FAVICON_ICO_BYTES.byteOffset, FAVICON_ICO_BYTES.byteLength);
    expect(view.getUint16(2, true)).toBe(1);
    const sizes = Array.from({ length: view.getUint16(4, true) }, (_, i) => `${view.getUint8(6 + 16 * i)}x${view.getUint8(7 + 16 * i)}`);
    expect(sizes).toEqual(["16x16", "32x32", "48x48"]);
    const png = new DataView(FAVICON_PNG_BYTES.buffer, FAVICON_PNG_BYTES.byteOffset, FAVICON_PNG_BYTES.byteLength);
    expect(png.getUint32(16)).toBe(64);
    expect(png.getUint32(20)).toBe(64);
    expect(png.getUint8(25)).toBe(6); // RGBA: the padding around the sprite is transparent.
  });

  test("the source is Plannotator Spaces' sitting sprite, unchanged", () => {
    expect(createHash("sha256").update(asset("tater-source.png")).digest("hex")).toBe(
      "ca01a0b1c59688f98df22d99e2a752cdfa60ca9669b7db8c88b0134f3b977f11",
    );
  });

  test("/favicon.ico and /favicon.png answer the one icon", () => {
    expect(faviconIcoBody()).toEqual({ body: FAVICON_ICO_BYTES, contentType: "image/x-icon" });
    expect(faviconBody()).toEqual({ body: FAVICON_PNG_BYTES, contentType: "image/png" });
  });

  test("keeps the published exports: the SVG wrapper and the archival P", () => {
    expect(FAVICON_SVG).toContain(FAVICON_PNG_DATA_URL);
    expect(createHash("sha256").update(CLASSIC_FAVICON_SVG).digest("hex")).toBe(
      "27d33cff3d4515801f48e1cbaceec777ba802a7d341b22b2c0444d82b303cb49",
    );
    expect(atob(CLASSIC_FAVICON_DATA_URL.replace("data:image/svg+xml;base64,", ""))).toBe(CLASSIC_FAVICON_SVG);
  });
});
