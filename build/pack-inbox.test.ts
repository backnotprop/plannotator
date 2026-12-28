import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { openPackedApp } from "../packages/shared/packed-app";
import { INBOX_WINDOW_CSP } from "../packages/server/inbox";
import { PHONE_QUERY } from "../packages/ui/components/inbox-thread/field/phone";
import { asciiRegExpLiteral, asciiRegExps as escapeWith, INBOX_ENTRY_GONE_SCRIPT, packedInboxApp } from "./pack-inbox";

// Rollup's parser, the one the build hands in (`this.parse`), through the Inbox app's Vite.
const { parseAst } = (await import(Bun.resolveSync("vite", join(import.meta.dir, "../apps/inbox")))) as { parseAst: (code: string) => unknown };
const asciiRegExps = (code: string) => escapeWith(code, parseAst);

// The Inbox window's scripts are made ASCII so V8 keeps their source at one
// byte per character (#2593). esbuild leaves regular expression literals as
// written, so build/pack-inbox.ts escapes them; an escape that changed what a
// pattern matches would break the window with no build error.

const evaluate = (literal: string): RegExp => new Function(`return ${literal}`)() as RegExp;

/** Each literal with strings it must treat exactly as the original does. */
const CASES: Array<[literal: string, probes: string[]]> = [
  // The shapes the window's own dependencies use (KaTeX, Mermaid, the diagram parsers, the Inbox).
  ["/[îïíì]/", ["î", "i", "ì", "x"]],
  ["/ﬂ°°/g", ["ﬂ°°", "ﬂ°", "a ﬂ°° b"]],
  ["/[─━│┃└┗├┣]/", ["─", "├", "-", "|"]],
  ["/^[\\s>*_#`]*(?:[-=‐-―−]{2,}\\s*(?:BEGIN|END))/", ["‐‐ BEGIN", "―− END", "-- BEGIN", "~~ BEGIN"]],
  ["/[\\s([{\"'“‘「]/u", ["“", "「", "x", " "]],
  // A range across the escape, a quantifier after it, and a class negation.
  ["/[a-é]+/i", ["É", "ab", "z", "ê"]],
  ["/→+$/", ["→→", "->", "→ "]],
  ["/[^…]/", ["…", "."]],
  // Above the Basic Multilingual Plane: with `u` one code point, without it two code units.
  ["/😀+/u", ["😀😀", "😀", "\uD83D"]],
  ["/😀+/", ["😀\uDE00", "😀😀", "\uD83D"]],
  ["/[😀]/", ["\uD83D", "\uDE00", "x"]],
  ["/[😀]/v", ["😀", "\uD83D"]],
  // An identity escape of a non-ASCII character (allowed without `u`).
  ["/\\é/", ["é", "\\é"]],
  // ASCII escapes around it are kept as they are.
  ["/\\/é\\\\/", ["/é\\", "/é"]],
];

describe("asciiRegExpLiteral", () => {
  test.each(CASES)("%s matches what it matched, in ASCII", (literal, probes) => {
    const before = evaluate(literal);
    const escaped = asciiRegExpLiteral(literal);
    expect(escaped).not.toMatch(/[^\x00-\x7f]/);
    const after = evaluate(escaped);
    expect(after.flags).toBe(before.flags);
    for (const probe of probes) {
      expect({ probe, match: probe.match(after)?.[0] ?? null }).toEqual({ probe, match: probe.match(before)?.[0] ?? null });
    }
  });
});

describe("asciiRegExps", () => {
  test("rewrites only regular expression literals, at their own offsets", () => {
    // A non-ASCII string ahead of the literal would shift byte offsets; the parser's are UTF-16, as the code is.
    const code = 'const a="\\u2192",b=x=>x.replace(/[“”]/g,"\\""),c=/é/u.test(y);';
    const out = asciiRegExps(code);
    expect(out).toBe('const a="\\u2192",b=x=>x.replace(/[\\u201c\\u201d]/g,"\\""),c=/\\u00e9/u.test(y);');
    // Division and a regex-looking string are not literals.
    expect(asciiRegExps('const d=a/b/c,e="/é/";')).toBe('const d=a/b/c,e="/é/";');
  });

  test("leaves ASCII code untouched", () => {
    const code = "const r=/[a-z]+/g;export{r};";
    expect(asciiRegExps(code)).toBe(code);
  });
});

// The page from an older release, its entry script gone from the Inbox and from the browser: without this it stays blank.
describe("a page whose entry script cannot load", () => {
  const entry = { src: "http://localhost:1/assets/index-old.js", getAttribute: () => "/assets/index-old.js" };

  type Listener = (event: { target: unknown }) => void;

  function page(options: { head?: () => Promise<{ status: number }>; refresh?: () => Promise<{ status: number }>; stored?: Record<string, string>; storage?: "throws" | "keeps nothing" }) {
    const stored = options.stored ?? {};
    const calls: string[] = [];
    const errors: Listener[] = [];
    const loads: Listener[] = [];
    const fake = {
      addEventListener: (type: string, listener: Listener, capture: boolean) => {
        expect([type, capture]).toEqual(["error", true]); // An element's load error does not bubble.
        errors.push(listener);
      },
      document: {
        querySelector: () => entry,
        addEventListener: (type: string, listener: Listener, capture: boolean) => {
          expect([type, capture]).toEqual(["load", true]); // An element's `load` never reaches the window.
          loads.push(listener);
        },
      },
      location: { href: "http://localhost:1/#thread=t", reload: () => calls.push("reload") },
      sessionStorage:
        options.storage === "throws"
          ? { getItem: () => { throw new Error("denied"); }, setItem: () => {}, removeItem: () => { throw new Error("denied"); } }
          : {
              getItem: (key: string) => stored[key] ?? null,
              setItem: (key: string, value: string) => { if (options.storage !== "keeps nothing") stored[key] = value; },
              removeItem: (key: string) => void delete stored[key],
            },
      fetch: async (url: string, init: { method?: string; cache: string }) => {
        calls.push(`${init.method ?? "GET"} ${url} ${init.cache}`);
        return init.method === "HEAD" ? (options.head ?? (async () => ({ status: 404 })))() : (options.refresh ?? (async () => ({ status: 200 })))();
      },
    };
    const code = INBOX_ENTRY_GONE_SCRIPT.replace(/^<script>|<\/script>$/g, "");
    new Function(...Object.keys(fake), code)(...Object.values(fake));
    return { calls, stored, load: (target: unknown = entry) => loads[0]!({ target }), error: errors[0]! };
  }

  async function run(options: Parameters<typeof page>[0] & { target?: unknown }) {
    const opened = page(options);
    opened.error({ target: options.target ?? entry });
    await new Promise((done) => setTimeout(done, 0));
    return opened;
  }

  const head = "HEAD http://localhost:1/assets/index-old.js no-store";

  test("a 404: the page is read afresh past the cache and reloaded", async () => {
    expect((await run({})).calls).toEqual([head, "GET http://localhost:1/#thread=t reload", "reload"]);
  });

  test("a refresh that fails still reloads", async () => {
    expect((await run({ refresh: () => Promise.reject(new Error("offline")) })).calls).toEqual([head, "GET http://localhost:1/#thread=t reload", "reload"]);
  });

  test("the entry script loading clears the mark, so the same old page coming back later reloads again", async () => {
    const { stored } = await run({});
    expect(stored).toEqual({ "plannotator-entry-gone": "/assets/index-old.js" });
    // The page the reload brought: another element's load keeps the mark, the entry script's clears it.
    const next = page({ stored });
    next.load({ src: "a picture" });
    expect(stored).toEqual({ "plannotator-entry-gone": "/assets/index-old.js" });
    next.load();
    expect(stored).toEqual({});
    expect((await run({ stored })).calls).toContain("reload");
    // No store to clear: nothing breaks.
    expect(() => page({ storage: "throws" }).load()).not.toThrow();
  });

  test("a store that keeps nothing never reloads: it could not stop a second reload", async () => {
    expect((await run({ storage: "keeps nothing" })).calls).toEqual([head]);
  });

  test("it stays under 1 KB: it sits in every page", () => {
    expect(INBOX_ENTRY_GONE_SCRIPT.length).toBeLessThan(1024);
  });

  test("the same old page again does not reload again; another old page does", async () => {
    const { stored } = await run({});
    expect((await run({ stored })).calls).toEqual([head]);
    expect((await run({ stored: { "plannotator-entry-gone": "/assets/index-older.js" } })).calls).toContain("reload");
  });

  test("anything but a 404 reloads nothing: a passing network failure, the Inbox down, the script being there", async () => {
    expect((await run({ head: async () => ({ status: 200 }) })).calls).toEqual([head]);
    expect((await run({ head: async () => ({ status: 502 }) })).calls).toEqual([head]);
    expect((await run({ head: () => Promise.reject(new Error("offline")) })).calls).toEqual([head]);
  });

  test("another element's error is not the page's, and with no storage to keep the mark it never reloads", async () => {
    expect((await run({ target: { src: "x" } })).calls).toEqual([]);
    expect((await run({ storage: "throws" })).calls).toEqual([head]);
  });
});

// The window's fonts and pictures are packed files, not data URLs in its page (they were ~730 KB of it). Run the
// plugin over a small build: the page must name only files the pack answers, with their type, and preload the
// first screen's fonts with `crossorigin` (without it the browser downloads the font twice).
describe("packedInboxApp packs fonts and pictures as files", () => {
  const FONT = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0xff]);
  const build = (extra: Record<string, unknown> = {}) => {
    const asset = (fileName: string, source: string | Uint8Array) => ({ type: "asset", fileName, source });
    const bundle: Record<string, unknown> = {
      "index.html": asset(
        "index.html",
        '<!doctype html><html><head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width"><title>Inbox</title><script  src="/plannotator-themes.js"></script><script type="module" crossorigin src="/assets/index-AAAAAAAA.js"></script><link rel="stylesheet" crossorigin href="/assets/index-BBBBBBBB.css"></head><body><div id="root"></div></body></html>',
      ),
      "assets/index-AAAAAAAA.js": { type: "chunk", fileName: "assets/index-AAAAAAAA.js", code: 'export const mascot="/assets/tater-sidebar-2H6kayZj.webp";' },
      "assets/index-BBBBBBBB.css": asset(
        "assets/index-BBBBBBBB.css",
        '@font-face{font-family:"Inter Variable";font-display:swap;src:url(/assets/inter-latin-wght-normal-Dx4kXJAl.woff2) format("woff2-variations")}@font-face{font-family:"Geist Mono Variable";src:url(/assets/geist-mono-latin-wght-normal-XN7g48iV.woff2) format("woff2")}.mark{background:url(/assets/mark-CCCCCCCC.svg)}',
      ),
      "assets/inter-latin-wght-normal-Dx4kXJAl.woff2": asset("assets/inter-latin-wght-normal-Dx4kXJAl.woff2", FONT),
      "assets/geist-mono-latin-wght-normal-XN7g48iV.woff2": asset("assets/geist-mono-latin-wght-normal-XN7g48iV.woff2", FONT),
      "assets/tater-sidebar-2H6kayZj.webp": asset("assets/tater-sidebar-2H6kayZj.webp", new Uint8Array([0x52, 0x49])),
      "assets/mark-CCCCCCCC.svg": asset("assets/mark-CCCCCCCC.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>"),
      ...extra,
    };
    for (const [name, value] of Object.entries(bundle)) if (value === null) delete bundle[name];
    const plugin = packedInboxApp() as unknown as { generateBundle: { handler: (this: unknown, options: unknown, bundle: Record<string, unknown>) => void } };
    plugin.generateBundle.handler.call({ parse: parseAst }, {}, bundle);
    return (bundle["index.html"] as { source: string }).source;
  };

  test("every file the page names is in the pack with its type; binary as built, SVG compressed", async () => {
    const app = openPackedApp(build());
    expect(app.html).not.toContain("data:");
    const named = [...new Set([...app.html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"|url\((\/assets\/[^)]+)\)/g)].map((m) => m[1] ?? m[2]!))].sort();
    const answers: Record<string, unknown> = {};
    for (const path of named) {
      const a = await app.answer(path, "GET", "br, gzip", true);
      answers[path] = [a.status, a.headers["Content-Type"], a.headers["Content-Encoding"] ?? "none", a.headers["Cache-Control"]];
    }
    const immutable = "public, max-age=31536000, immutable";
    expect(answers).toEqual({
      "/assets/geist-mono-latin-wght-normal-XN7g48iV.woff2": [200, "font/woff2", "none", immutable],
      "/assets/index-AAAAAAAA.js": [200, "text/javascript; charset=utf-8", "br", immutable],
      "/assets/inter-latin-wght-normal-Dx4kXJAl.woff2": [200, "font/woff2", "none", immutable],
      "/assets/mark-CCCCCCCC.svg": [200, "image/svg+xml", "br", immutable],
      "/assets/tater-sidebar-2H6kayZj.webp": [200, "image/webp", "none", immutable],
    });
    expect(new Uint8Array((await app.answer("/assets/inter-latin-wght-normal-Dx4kXJAl.woff2", "GET", null, false)).body as Buffer)).toEqual(FONT);
  });

  test("the head preloads the first screen's two fonts (crossorigin) and, where the sidebar shows, the brand mark, before the stylesheet", () => {
    const html = openPackedApp(build()).html;
    const head = html.slice(0, html.indexOf("<style"));
    expect([...head.matchAll(/<link rel="preload"[^>]*>/g)].map((m) => m[0])).toEqual([
      '<link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/inter-latin-wght-normal-Dx4kXJAl.woff2">',
      '<link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/geist-mono-latin-wght-normal-XN7g48iV.woff2">',
      `<link rel="preload" as="image" href="/assets/tater-sidebar-2H6kayZj.webp" media="${head.match(/tater-sidebar[^>]*media="([^"]+)"/)?.[1]}">`,
    ]);
  });

  // A phone draws no sidebar (PHONE_QUERY), held upright or sideways, so it must not fetch the 105 KB sprite; every
  // other window draws it at once and must. The brand mark's media and PHONE_QUERY are read over the same windows.
  test("the brand mark is preloaded exactly where the window is not a phone", () => {
    const head = openPackedApp(build()).html;
    expect(head.indexOf('name="viewport"')).toBeLessThan(head.indexOf("tater-sidebar-"));
    const media = head.match(/tater-sidebar[^>]*media="([^"]+)"/)?.[1] ?? "";
    type View = { width: number; height: number; pointer: string };
    const feature = (f: string, v: View) => {
      const m = /^\((min|max)-(width|height): (\d+)px\)$|^\(pointer: (\w+)\)$/.exec(f.trim());
      if (!m) throw new Error(`unread media feature ${f}`);
      if (m[4]) return v.pointer === m[4];
      const size = v[m[2] as "width" | "height"];
      return m[1] === "min" ? size >= Number(m[3]) : size <= Number(m[3]);
    };
    const matches = (query: string, v: View) => query.split(",").some((q) => q.split(" and ").every((f) => feature(f, v)));
    const disagree: string[] = [];
    for (const width of [320, 500, 767, 768, 900, 1023, 1024, 1440])
      for (const height of [360, 500, 501, 800])
        for (const pointer of ["coarse", "fine", "none"]) {
          const v = { width, height, pointer };
          if (matches(media, v) === matches(PHONE_QUERY, v)) disagree.push(`${width}x${height} ${pointer}`);
        }
    expect({ media: media.length > 0, disagree }).toEqual({ media: true, disagree: [] });
  });

  test("a file of a type it cannot name, or a missing first-screen font, fails the build", () => {
    expect(() => build({ "assets/clip-DDDDDDDD.mp3": { type: "asset", fileName: "assets/clip-DDDDDDDD.mp3", source: new Uint8Array([1]) } })).toThrow("no content type");
    expect(() => build({ "assets/inter-latin-wght-normal-Dx4kXJAl.woff2": null })).toThrow("no file matching");
  });

  test("the window's CSP takes fonts and pictures from its own origin", () => {
    const directive = (name: string) => INBOX_WINDOW_CSP.split(";").map((d) => d.trim().split(/\s+/)).find(([n]) => n === name) ?? [];
    expect(directive("font-src")).toContain("'self'");
    expect(directive("img-src")).toContain("'self'");
  });
});
