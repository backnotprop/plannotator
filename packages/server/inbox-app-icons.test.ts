/**
 * The Inbox as an installed app: the manifest names only icons this server
 * serves, each at the size the file really is: Glass, for everybody.
 * The icons are the studio's files, byte for byte.
 */
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { INBOX_APP_ICON_PATHS, inboxAppIconResponse, inboxManifest } from "./inbox-app-icons";

// The studio's files. Never redrawn, resized or re-encoded here.
const ICON_SHA256: Record<string, string> = {
  // Glass: web/apple-touch-icon.png, web/icon-192.png, web/icon-512.png (the files plannotator.ai ships).
  "glass-180.png": "5f5d84c3c72bf0acbcc6e634e037108754794ff9f9c8e3b596d0e7b7c088f4fb",
  "glass-192.png": "f4616566aad3e00fc8c04ebb1dcae8e4ebcd671af99db7fc50e50eefa09a05a5",
  "glass-512.png": "801d533f995fa75efd4d3521fabeb90e98427a444b61f125d91a471c26745333",
  // Yellow: the yellow glass set's web/icon-192.png.
  "yellow-192.png": "0e835dfe38d80c017ba035bce675ec5d346262e7ee8e8a2c3c2baedfbad4c99c",
  // Face: the 256 px build.
  "face-256.png": "4e99a26b076e421f654df83472c6186b62830d5db8fcd8e97d01947dffac28fd",
};

type Icon = { src: string; sizes: string; type: string };
const icons = () => inboxManifest().icons as Icon[];

/** Width and height from a PNG's IHDR. */
function pngSize(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return `${view.getUint32(16)}x${view.getUint32(20)}`;
}

async function served(path: string): Promise<{ status: number; type: string | null; bytes: Uint8Array }> {
  const response = inboxAppIconResponse(path)!;
  return { status: response.status, type: response.headers.get("content-type"), bytes: new Uint8Array(await response.arrayBuffer()) };
}

describe("the Inbox's web app manifest", () => {
  test("every icon it names is served as a PNG of the size it declares", async () => {
    expect(icons().map((icon) => icon.src)).toEqual(["/app-icon/glass-192.png", "/app-icon/glass-512.png"]);
    for (const icon of icons()) {
      const answer = await served(icon.src);
      expect(answer.status).toBe(200);
      expect(answer.type).toBe("image/png");
      expect(pngSize(answer.bytes)).toBe(icon.sizes);
    }
  });

  test("the manifest is served as a manifest, and the touch icon is Glass's 180", async () => {
    const manifest = inboxAppIconResponse("/manifest.webmanifest")!;
    expect(manifest.headers.get("content-type")).toBe("application/manifest+json; charset=utf-8");
    expect(await manifest.json()).toEqual(inboxManifest());
    expect(pngSize((await served("/apple-touch-icon.png")).bytes)).toBe("180x180");
  });

  test("an app installed from an older manifest still gets the Yellow and Face icons it named", async () => {
    expect((await served("/app-icon/yellow-192.png")).status).toBe(200);
    expect((await served("/app-icon/face-256.png")).status).toBe(200);
  });

  test("a link launched into the installed app reuses its open window", () => {
    expect(inboxManifest().launch_handler).toEqual({ client_mode: "navigate-existing" });
  });

  test("the icons are the studio's files, byte for byte", async () => {
    expect(Object.keys(INBOX_APP_ICON_PATHS).sort()).toEqual(Object.keys(ICON_SHA256).sort());
    for (const [name, sha256] of Object.entries(ICON_SHA256)) {
      const bytes = (await served(`/app-icon/${name}`)).bytes;
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha256);
    }
  });

  test("only the listed names are served, and other paths are left to the server", async () => {
    expect((await served("/app-icon/../inbox.ts")).status).toBe(404);
    expect((await served("/app-icon/toString")).status).toBe(404);
    expect(inboxAppIconResponse("/favicon.png")).toBeNull();
  });
});
