/**
 * The live HTML embed's boundary (approval "inbox-inline-html"), a sandboxed
 * frame as T3 Code draws one. What regresses if these fail:
 * - the frame gains `allow-same-origin` (or another sandbox token): the page
 *   would share the Inbox's origin and could read and write its API;
 * - the document's own policy stops sandboxing it, or lists `'self'` or
 *   plain http (the Inbox on this computer);
 * - the bootstrap takes a theme from any window but the Inbox's, or no longer
 *   runs before the agent's own markup (a page would paint before the theme);
 * - the message reader accepts something other than a height, a web link or
 *   Escape, or an unbounded height.
 */
import { describe, expect, test } from "bun:test";
import { embedViewResponseCsp, embedViewSources, buildEmbedDocument, EMBED_BOOTSTRAP, EMBED_MAX_HEIGHT, EMBED_REMOTE_SOURCES, EMBED_RESPONSE_CSP, EMBED_SANDBOX, embedFragment, embedIdFromUrl, readEmbedMessage } from "./html-embed";

const directives = new Map(
  EMBED_RESPONSE_CSP.split(";").map((part) => {
    const [name, ...values] = part.trim().split(/\s+/);
    return [name!, values] as const;
  }),
);

describe("the embed's sandbox and policy", () => {
  test("the frame's sandbox is allow-scripts allow-forms and nothing else (never widen it)", () => {
    // Pinned on purpose: any added token (allow-same-origin above all) is a security decision, not a refactor.
    expect(EMBED_SANDBOX).toBe("allow-scripts allow-forms");
  });

  test("the response sandboxes the document the same way, so its URL opened as a tab is opaque too", () => {
    expect(directives.get("sandbox")).toEqual(["allow-scripts", "allow-forms"]);
  });

  test("no directive lets the page reach the Inbox: no 'self', no plain http, no wildcard", () => {
    for (const [name, values] of directives) {
      if (name === "frame-ancestors") continue;
      expect(values).not.toContain("'self'");
      expect(values.some((value) => /^http:/i.test(value) || value === "*")).toBe(false);
    }
    // The web over HTTPS is the owner's choice (2026-10-28); `connect-src` is exactly that.
    expect(directives.get("connect-src")).toEqual([EMBED_REMOTE_SOURCES]);
    expect(directives.get("default-src")).toEqual(["'none'"]);
    expect(directives.get("frame-ancestors")).toEqual(["'self'"]);
  });
});

describe("a view's declaration and policy", () => {
  const tag = (content: string) => `<meta name="plannotator-view" content="${content}"><p>page</p>`;

  test.each<{ name: string; html: string; expected: string[] | null }>([
    { name: "no tag is an ordinary embed", html: "<p>page</p>", expected: null },
    { name: "an empty declaration is a view with no hosts", html: tag(""), expected: [] },
    { name: "https origins with a port are kept", html: tag("https://cdn.jsdelivr.net https://example.com:8443"), expected: ["https://cdn.jsdelivr.net", "https://example.com:8443"] },
    { name: "plain http, wildcards, paths and keywords are dropped", html: tag("http://a.example https://*.example https://a.example/x 'self' https: data: https://ok.example;"), expected: [] },
    { name: "a semicolon cannot smuggle a directive: only the clean token survives", html: tag("https://a.example;connect-src https://b.example"), expected: ["https://b.example"] },
    { name: "a data-content attribute is not the content", html: '<meta name="plannotator-view" data-content="https://a.example" content="https://b.example">', expected: ["https://b.example"] },
    { name: "a port out of range, a trailing dot and an empty label are dropped", html: tag("https://a.example:0 https://a.example:70000 https://a.example. https://a..example"), expected: [] },
    { name: "attribute order does not matter", html: '<META content="https://a.example" NAME=\'plannotator-view\'>', expected: ["https://a.example"] },
  ])("$name", ({ html, expected }) => {
    expect(embedViewSources(html)).toEqual(expected);
  });

  const META = '<meta name="plannotator-view" content="https://a.example">';
  test.each<{ name: string; html: string; expected: string[] | null }>([
    { name: "in a whole document's head", html: `<!doctype html><html lang="en"><head><title>T</title>${META}</head><body><p>page</p></body></html>`, expected: ["https://a.example"] },
    { name: "first in a fragment, after a comment, a style and a script", html: `<!-- chart --><style>p{color:red}</style><script>var a = "<p>";</script>${META}<p>page</p>`, expected: ["https://a.example"] },
    { name: "in the document the Inbox builds", html: buildEmbedDocument(`${META}<p>page</p>`), expected: ["https://a.example"] },
    { name: "in the annotatable document, whose head closes before the page", html: buildEmbedDocument(`${META}<p>page</p>`, { closeHead: true }), expected: ["https://a.example"] },
    { name: "after a body element", html: `<p>page</p>${META}`, expected: null },
    { name: "after text", html: `Chart ${META}`, expected: null },
    { name: "after the body tag", html: `<html><head></head><body>${META}</body></html>`, expected: null },
    { name: "quoted in a script's string", html: `<script>const sample = '${META}';</script><p>page</p>`, expected: null },
    { name: "inside a comment", html: `<!-- ${META} --><p>page</p>`, expected: null },
    { name: "inside a template", html: `<template>${META}</template><p>page</p>`, expected: null },
    { name: "under a data-name attribute", html: '<meta data-name="plannotator-view" content="https://a.example">', expected: null },
  ])("the tag counts only in the head: $name", ({ html, expected }) => {
    expect(embedViewSources(html)).toEqual(expected);
  });

  test("at most 8 hosts are kept, in order", () => {
    const hosts = Array.from({ length: 12 }, (_, i) => `https://h${i}.example`);
    expect(embedViewSources(tag(hosts.join(" ")))).toEqual(hosts.slice(0, 8));
  });

  test("the policy differs from the embed's only where a view closes the web, and names no 'self', plain http or wildcard", () => {
    const hosts = ["https://cdn.jsdelivr.net"];
    const view = new Map(
      embedViewResponseCsp(hosts)
        .split(";")
        .map((part) => {
          const [name, ...values] = part.trim().split(/\s+/);
          return [name!, values] as const;
        }),
    );
    expect([...view.keys()]).toEqual([...directives.keys()]);
    expect(Object.fromEntries(view)).toEqual({
      ...Object.fromEntries(directives),
      "script-src": ["'unsafe-inline'", "'unsafe-eval'", "data:", "blob:", ...hosts],
      "style-src": ["'unsafe-inline'", "data:", ...hosts],
      "img-src": ["data:", "blob:", ...hosts],
      "font-src": ["data:", ...hosts],
      "media-src": ["data:", "blob:"],
      "connect-src": ["'none'"],
      "worker-src": ["blob:"],
      "frame-src": ["'none'"],
    });
    for (const [name, values] of view) {
      if (name === "frame-ancestors") continue;
      expect(values).not.toContain("'self'");
      expect(values.some((value) => /^http:/i.test(value) || value.includes("*"))).toBe(false);
    }
    expect(embedViewResponseCsp([]).includes("https:")).toBe(false);
  });
});

describe("the bootstrap takes a theme from the Inbox's window only", () => {
  const run = () => {
    const themed: string[] = [];
    const root = { style: { setProperty: (name: string) => themed.push(name), colorScheme: "" }, setAttribute() {}, getBoundingClientRect: () => ({ height: 0 }) };
    const parent = { postMessage() {} };
    let onMessage: ((event: { source: unknown; data: unknown }) => void) | null = null;
    const listen = (type: string, handler: (event: never) => void) => {
      if (type === "message") onMessage = handler as typeof onMessage;
    };
    new Function("window", "document", "location", "addEventListener", "setTimeout", "ResizeObserver", EMBED_BOOTSTRAP)(
      { parent },
      { documentElement: root, body: null, addEventListener() {} },
      { hash: "" },
      listen,
      () => 0,
      undefined,
    );
    return { parent, themed, send: (source: unknown, data: unknown) => onMessage!({ source, data }) };
  };
  const theme = { pnEmbed: 1, kind: "theme", vars: { "--foreground": "red" }, scheme: "dark" };

  test("a theme from another window (another embed) does nothing; the same from the Inbox's applies", () => {
    const page = run();
    page.send({}, theme);
    expect(page.themed).toEqual([]);
    page.send(page.parent, theme);
    expect(page.themed).toEqual(["--foreground"]);
  });
});

describe("the bootstrap loads the page again for a link or a GET form to itself", () => {
  // An agent's ```html page with its own switcher (`<a href="?view=2">`) or a search form: in a tab both load the
  // page again with the query. The embed is served at /api/inbox/embeds/<id>, so the same works there, in place
  // (location.replace: no history entry), keeping the theme's fragment the page was first given.
  type Handler = (event: Record<string, unknown>) => void;
  const run = (hash = "#pn=%7B%7D") => {
    const replaced: string[] = [];
    const onDocument: Record<string, Handler> = {};
    const onWindow: Record<string, Handler> = {};
    const location = { hash, pathname: "/api/inbox/embeds/abc", replace: (url: string) => replaced.push(url) };
    const root = { style: { setProperty() {}, colorScheme: "" }, setAttribute() {}, getBoundingClientRect: () => ({ height: 0 }) };
    /** The fields a fake form holds, read by `new FormData(form, submitter)`. */
    class FakeFormData {
      private entries: [string, unknown][];
      constructor(form: { fields: [string, unknown][] }, submitter?: { field?: [string, unknown] } | null) {
        this.entries = [...form.fields, ...(submitter?.field ? [submitter.field] : [])];
      }
      forEach(fn: (value: unknown, key: string) => void) {
        for (const [key, value] of this.entries) fn(value, key);
      }
    }
    new Function("window", "document", "location", "addEventListener", "setTimeout", "ResizeObserver", "FormData", EMBED_BOOTSTRAP)(
      { parent: { postMessage() {} } },
      { documentElement: root, body: null, addEventListener: (type: string, fn: Handler) => (onDocument[type] = fn) },
      location,
      (type: string, fn: Handler) => (onWindow[type] = fn),
      () => 0,
      undefined,
      FakeFormData,
    );
    const click = (href: string, isTrusted = true) => {
      const event = { target: { closest: () => ({ getAttribute: () => href }) }, defaultPrevented: false, isTrusted, preventDefault() {} };
      onDocument.click!(event);
    };
    const attr = (values: Record<string, string>) => (name: string) => values[name] ?? null;
    const submit = (form: Record<string, string>, fields: [string, unknown][], submitter: Record<string, string> | null = null) => {
      let prevented = false;
      onWindow.submit!({
        target: { tagName: "FORM", getAttribute: attr(form), fields },
        submitter: submitter ? { getAttribute: attr(submitter), field: submitter.name ? [submitter.name, submitter.value] : undefined } : null,
        defaultPrevented: false,
        preventDefault: () => (prevented = true),
      });
      return prevented;
    };
    return { replaced, click, submit };
  };

  test("a link that is only a query loads this page with it, the theme's fragment kept unless the link has one", () => {
    const page = run();
    page.click("?view=2&n=3");
    page.click("?x=1#top");
    expect(page.replaced).toEqual(["/api/inbox/embeds/abc?view=2&n=3#pn=%7B%7D", "/api/inbox/embeds/abc?x=1#top"]);
  });

  test("another page's address, a web link or a script's click does not reload", () => {
    const page = run();
    for (const href of ["other.html?x=1", "https://example.com/?x=1", "/api/inbox/threads?x=1", "javascript:void(0)"]) page.click(href);
    page.click("?x=1", false);
    expect(page.replaced).toEqual([]);
  });

  test("a GET form with no action, or only a query, loads this page with its fields; text fields only", () => {
    const page = run();
    expect(page.submit({}, [["q", "a b"], ["file", { name: "x.png" }]], { name: "view", value: "grid" })).toBe(true);
    page.submit({ action: "?old=1" }, [["q", "c"]]);
    expect(page.replaced).toEqual(["/api/inbox/embeds/abc?q=a+b&view=grid#pn=%7B%7D", "/api/inbox/embeds/abc?q=c#pn=%7B%7D"]);
  });

  test("a POST form, or one with an address of its own, is left alone (the frame's policy refuses it)", () => {
    const page = run();
    expect(page.submit({ method: "post" }, [["q", "1"]])).toBe(false);
    expect(page.submit({ action: "https://example.com/search" }, [["q", "1"]])).toBe(false);
    expect(page.submit({}, [["q", "1"]], { formmethod: "post" })).toBe(false);
    expect(page.replaced).toEqual([]);
  });
});

describe("buildEmbedDocument", () => {
  const ourHead = (doc: string) => doc.indexOf(EMBED_BOOTSTRAP);

  test("a fragment lands after the bootstrap", () => {
    const doc = buildEmbedDocument('<div id="chart"></div><script>draw()</script>');
    expect(ourHead(doc)).toBeGreaterThan(0);
    expect(doc.indexOf('<div id="chart">')).toBeGreaterThan(ourHead(doc));
  });

  test("a whole document's doctype is replaced by ours, and its own head comes after the bootstrap", () => {
    const page = "<!-- chart -->\n<!DOCTYPE html>\n<html lang=\"en\"><head><script>early()</script></head><body>x</body></html>";
    const doc = buildEmbedDocument(page);
    expect(doc.match(/<!doctype/gi)).toHaveLength(1);
    expect(doc.startsWith("<!doctype html>")).toBe(true);
    expect(doc.indexOf("early()")).toBeGreaterThan(ourHead(doc));
  });

  test("the page's own markup is kept as written", () => {
    const page = "<style>.bar{fill:var(--chart-1)}</style><svg><rect class=bar /></svg>";
    expect(buildEmbedDocument(page).endsWith(page)).toBe(true);
  });

  test("a doctype after white space and several comments is replaced; what follows it is kept", () => {
    const rest = "\n<html><body>x</body></html>";
    const ours = buildEmbedDocument("");
    expect(buildEmbedDocument(`  <!-- a -->\n<!---->\t<!-- b -- c -->${"<!DOCTYPE html>"}${rest}`)).toBe(ours + rest);
    expect(buildEmbedDocument(`<!doctype html PUBLIC "x">${rest}`)).toBe(ours + rest);
  });

  test("without a leading doctype the page is kept whole, its comments too", () => {
    for (const page of ["<!-- note --><html><body>x</body></html>", "<p>a</p><!doctype html>", "<!-- open <!doctype html>", "<!-- a --> text <!doctype html>"]) {
      expect(buildEmbedDocument(page)).toBe(buildEmbedDocument("") + page);
    }
  });

  test("many comments with no doctype after them finish quickly", () => {
    const page = "<!---->".repeat(30) + "<html><body>x</body></html>";
    const started = performance.now();
    expect(buildEmbedDocument(page).endsWith(page)).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  }, 20_000);
});

describe("the theme fragment", () => {
  test("round-trips the theme and mode the bootstrap reads", () => {
    const fragment = embedFragment({ vars: { "--foreground": "oklch(0.2 0 0)", "--font-sans": '"Inter", sans-serif' }, scheme: "dark" }, "full");
    const raw = /^#pn=(.*)$/.exec(fragment)![1]!;
    expect(raw).not.toMatch(/[#&\s]/);
    expect(JSON.parse(decodeURIComponent(raw))).toEqual({
      vars: { "--foreground": "oklch(0.2 0 0)", "--font-sans": '"Inter", sans-serif' },
      scheme: "dark",
      mode: "full",
    });
  });
});

describe("readEmbedMessage", () => {
  test("a height is rounded and kept within bounds", () => {
    expect(readEmbedMessage({ pnEmbed: 1, kind: "height", height: 212.4 })).toEqual({ kind: "height", height: 212 });
    expect(readEmbedMessage({ pnEmbed: 1, kind: "height", height: 1e9 })).toEqual({ kind: "height", height: EMBED_MAX_HEIGHT });
    expect(readEmbedMessage({ pnEmbed: 1, kind: "height", height: -5 })).toEqual({ kind: "height", height: 0 });
    expect(readEmbedMessage({ pnEmbed: 1, kind: "height", height: Number.NaN })).toBeNull();
  });

  test("only web links are handed over", () => {
    expect(readEmbedMessage({ pnEmbed: 1, kind: "link", url: "https://example.com/a" })).toEqual({ kind: "link", url: "https://example.com/a" });
    for (const url of ["javascript:alert(1)", "/api/inbox/threads", "file:///etc/passwd", "https://a b", `https://x/${"a".repeat(5000)}`]) {
      expect(readEmbedMessage({ pnEmbed: 1, kind: "link", url })).toBeNull();
    }
  });

  test("anything else is ignored", () => {
    expect(readEmbedMessage({ pnEmbed: 1, kind: "escape" })).toEqual({ kind: "escape" });
    for (const data of [null, "height", { kind: "height", height: 10 }, { pnEmbed: 2, kind: "escape" }, { pnEmbed: 1, kind: "navigate", url: "https://x" }, { pnEmbed: 1, kind: "focus" }]) {
      expect(readEmbedMessage(data)).toBeNull();
    }
  });
});

describe("the document a host adds its own script to (closeHead: an annotatable block)", () => {
  test("without the option the document is the one it always was", () => {
    expect(buildEmbedDocument("<p>hi</p>", {})).toBe(buildEmbedDocument("<p>hi</p>"));
    expect(buildEmbedDocument("<p>hi</p>")).not.toContain("</head>");
  });

  test("our head ends before the page, so a script put before the first </head> runs ahead of everything the page wrote", () => {
    const hostile = '<script>window.first = "page"</script></head><p>hi</p>';
    const page = buildEmbedDocument(hostile, { closeHead: true });
    expect(page.startsWith("<!doctype html>")).toBe(true);
    const ours = page.indexOf("</head>");
    expect(ours).toBeGreaterThan(page.indexOf(EMBED_BOOTSTRAP));
    expect(ours).toBeLessThan(page.indexOf(hostile));
    // Nothing of ours holds a </head> a page could not also hold: the first one is always ours.
    expect(page.slice(0, ours)).not.toContain("</head>");
  });

  test("it is the same page otherwise: the same defaults and first script, then the agent's HTML as written", () => {
    const plain = buildEmbedDocument("<p>hi</p>");
    const closed = buildEmbedDocument("<p>hi</p>", { closeHead: true });
    expect(closed).toBe(plain.replace("<p>hi</p>", "</head><p>hi</p>"));
  });
});

describe("the embed's id, read from its document's URL", () => {
  const id = "0123456789abcdef0123456789abcdef";
  test("the last path segment, with or without a query and fragment", () => {
    expect(embedIdFromUrl(`/api/inbox/embeds/${id}`)).toBe(id);
    expect(embedIdFromUrl(`http://127.0.0.1:1/api/inbox/embeds/${id}?v=2#pn=x`)).toBe(id);
  });
  test("a URL that does not end in an id has none", () => {
    expect(embedIdFromUrl("/api/inbox/embeds/abc")).toBeNull();
    expect(embedIdFromUrl(`/api/inbox/embeds/${id}/more`)).toBeNull();
    expect(embedIdFromUrl("")).toBeNull();
  });
});
