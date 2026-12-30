/**
 * Link cards' previews (inbox-link-previews.ts), over a scripted fetch and DNS. What regresses: this computer asked
 * for a private or loopback page, by its name or by a redirect; a picture fetched at an address no page named (an
 * open proxy); an SVG served from the Inbox's origin; a page's head read wrong.
 */
import { describe, expect, test } from "bun:test";
import { createLinkPreviews, readHead, type LinkPreviewOptions } from "./inbox-link-previews";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Fallback</title>
<meta property="og:title" content="Harbor &amp; Co &#8212; release notes">
<meta property="og:site_name" content="Harbor">
<meta property="og:image" content="/cover.png">
<link rel="icon" href="/icon.svg"><link rel="icon" href="/icon.png">
</head><body><meta property="og:title" content="Not in the head"></body></html>`;

function scripted(answer: (url: string) => Response, options: Partial<LinkPreviewOptions> = {}) {
  const asked: string[] = [];
  const addresses: Record<string, string[]> = { "harbor.example": ["93.184.216.34"], "cdn.example": ["93.184.216.35"], "intranet.example": ["10.0.0.4"] };
  const previews = createLinkPreviews({
    lookup: async (host) => addresses[host] ?? ["93.184.216.36"],
    ...options,
    fetch: async (url) => {
      asked.push(url);
      return answer(url);
    },
  });
  return { previews, asked };
}

const html = (body: string, headers: Record<string, string> = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });

describe("link previews", () => {
  test("reads the page's head: og title and site, its picture and its icon, relative to the page", () => {
    expect(readHead(PAGE, new URL("https://harbor.example/notes"))).toEqual({
      title: "Harbor & Co — release notes",
      site: "Harbor",
      image: "https://harbor.example/cover.png",
      icon: "https://harbor.example/icon.png",
    });
    expect(readHead("<title> Only\n a title </title>", new URL("https://a.example/")).title).toBe("Only a title");
  });

  test("never asks a private page: by its name, its address, or a redirect to one", async () => {
    const { previews, asked } = scripted((url) => (url.startsWith("https://harbor.example") ? new Response(null, { status: 302, headers: { location: "https://intranet.example/" } }) : html(PAGE)));
    for (const url of ["https://localhost/", "https://127.0.0.1/", "https://printer/", "https://nas.local/", "https://intranet.example/", "http://harbor.example/", "https://me:pw@harbor.example/"]) {
      expect((await previews.get(url)).ok).toBe(false);
    }
    expect(await previews.get("https://harbor.example/")).toEqual({ ok: false, miss: "not_public" });
    expect(asked).toEqual(["https://harbor.example/"]);
  });

  test("serves only the pictures the page named, sniffed, never SVG", async () => {
    const { previews, asked } = scripted((url) => {
      if (url === "https://harbor.example/notes") return html(PAGE);
      if (url === "https://harbor.example/cover.png") return new Response(PNG, { headers: { "content-type": "image/png" } });
      return new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", { headers: { "content-type": "image/png" } });
    });
    expect(await previews.get("https://harbor.example/notes")).toEqual({
      ok: true,
      preview: { url: "https://harbor.example/notes", title: "Harbor & Co — release notes", site: "Harbor", image: true, icon: true },
    });
    expect(await previews.picture("https://harbor.example/notes", "image")).toMatchObject({ ok: true, type: "image/png" });
    expect(await previews.picture("https://harbor.example/notes", "icon")).toEqual({ ok: false, miss: "not_image" });
    // Asked again: from memory, nothing fetched.
    await previews.get("https://harbor.example/notes");
    await previews.picture("https://harbor.example/notes", "image");
    expect(asked).toEqual(["https://harbor.example/notes", "https://harbor.example/cover.png", "https://harbor.example/icon.png"]);
  });

  test("a long page is read up to its cap and still previews; one fetch for two askers", async () => {
    const { previews, asked } = scripted(() => html(`<head><title>Big</title></head><body>${"x".repeat(800_000)}</body>`));
    const [a, b] = await Promise.all([previews.get("https://cdn.example/big"), previews.get("https://cdn.example/big")]);
    expect(a).toMatchObject({ ok: true, preview: { title: "Big", image: false } });
    expect(b).toEqual(a);
    expect(asked).toHaveLength(1);
  });

  test("the pictures kept stay under their byte budget, the least recently served dropped first", async () => {
    let n = 0;
    const { previews, asked } = scripted(
      (url) => (url.endsWith(".png") ? new Response(PNG, { headers: { "content-type": "image/png" } }) : html(`<meta property="og:image" content="/p${n++}.png">`)),
      { pictureBytes: PNG.byteLength * 2 },
    );
    const pictures = () => asked.filter((url) => url.endsWith(".png")).length;
    for (const page of ["a", "b", "c"]) await previews.picture(`https://cdn.example/${page}`, "image");
    expect(pictures()).toBe(3);
    await previews.picture("https://cdn.example/c", "image");
    expect(pictures()).toBe(3);
    await previews.picture("https://cdn.example/a", "image");
    expect(pictures()).toBe(4);
  });
});
