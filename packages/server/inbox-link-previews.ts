/**
 * Preview cards for links alone on their line in a message (docs/agent-guides/inbox-messages.md, "Link cards"): the
 * page's title, site name, picture and icon, fetched here and served from the Inbox's own origin (the window's CSP
 * never loads a remote image).
 *
 * - Only public pages: https, no user name or password, a DNS name (never an IP literal, `localhost`, a one-label,
 *   `.local`, `.internal` or `.home.arpa` name) whose every address is public (TLS checks the name, so a name that
 *   resolves elsewhere between the check and the fetch fails there). Each redirect is checked again, at most 5.
 * - A picture is fetched only as one a fetched page named (`og:image`, `twitter:image`, its icon or `/favicon.ico`),
 *   never at an address the window gives: this is no open proxy. Pictures are sniffed; never SVG.
 * - One deadline per fetch (5 s); a page is read up to 512 KB (its head is at the top), a picture up to 2 MB.
 * - Cached in memory: pages a day (a miss an hour), at most 500, the oldest dropped first; pictures at most 40 MB
 *   in all, the least recently served dropped first. One fetch at a time per address. A restart starts empty.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { sniffImageContentType } from "@plannotator/shared/review-image";
import { isPublicName } from "./inbox-card-favicons";

export interface LinkPreview {
  /** The page's address after redirects. */
  url: string;
  title: string | null;
  site: string | null;
  image: boolean;
  icon: boolean;
}

export type LinkPreviewMiss = "bad_url" | "not_public" | "redirects" | "status" | "not_html" | "not_image" | "too_big" | "timeout" | "unavailable";
export type LinkPreviewResult = { ok: true; preview: LinkPreview } | { ok: false; miss: LinkPreviewMiss };
export type LinkPictureResult = { ok: true; type: string; body: Uint8Array<ArrayBuffer> } | { ok: false; miss: LinkPreviewMiss };

export interface LinkPreviewOptions {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  lookup?: (hostname: string) => Promise<string[]>;
  now?: () => number;
  timeoutMs?: number;
  maxPages?: number;
  pictureBytes?: number;
}

export interface LinkPreviews {
  get(url: string): Promise<LinkPreviewResult>;
  picture(url: string, part: "image" | "icon"): Promise<LinkPictureResult>;
}

const TIMEOUT_MS = 5000;
const PAGE_MAX_BYTES = 512 * 1024;
const PICTURE_MAX_BYTES = 2 * 1024 * 1024;
const PICTURES_MAX_BYTES = 40 * 1024 * 1024;
const MAX_PAGES = 500;
const HIT_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 60 * 60 * 1000;
const MAX_REDIRECTS = 5;
const SERVED_TYPES = new Set(["image/x-icon", "image/png", "image/gif", "image/jpeg", "image/webp", "image/bmp", "image/avif"]);
const USER_AGENT = "Mozilla/5.0 (compatible; Plannotator)";

interface Page {
  result: LinkPreviewResult;
  image: string | null;
  icon: string | null;
}

type Got = { ok: true; url: URL; type: string; charset: string | null; body: Uint8Array<ArrayBuffer> } | { ok: false; miss: LinkPreviewMiss };

/** A link the window may ask about: https, no credentials, at most 2048 characters. */
export function previewableUrl(raw: string): URL | null {
  if (raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  url.hash = "";
  return url;
}

export function createLinkPreviews(options: LinkPreviewOptions = {}): LinkPreviews {
  const fetchImpl = options.fetch ?? ((url, init) => fetch(url, init));
  const lookup = options.lookup ?? (async (hostname: string) => (await dnsLookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address));
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  const maxPages = options.maxPages ?? MAX_PAGES;
  const pictureBudget = options.pictureBytes ?? PICTURES_MAX_BYTES;
  const pages = new Map<string, { at: number; page: Page }>();
  const pagesLoading = new Map<string, Promise<Page>>();
  const pictures = new Map<string, LinkPictureResult & { ok: true }>();
  const picturesLoading = new Map<string, Promise<LinkPictureResult>>();
  let pictureBytes = 0;

  async function careful(start: URL, accept: string, max: number, keepPartial: boolean): Promise<Got> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const aborted = new Promise<never>((_resolve, reject) => controller.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true }));
    aborted.catch(() => {});
    const deadline = <T,>(work: Promise<T>): Promise<T> => Promise.race([work, aborted]);
    try {
      let url = start;
      for (let hop = 0; ; hop++) {
        if (url.protocol !== "https:" || url.username || url.password) return { ok: false, miss: "bad_url" };
        if (!(await deadline(isPublicName(url.hostname, lookup)))) return { ok: false, miss: "not_public" };
        const response = await deadline(
          fetchImpl(url.href, { method: "GET", redirect: "manual", credentials: "omit", headers: { accept, "user-agent": USER_AGENT }, signal: controller.signal }),
        );
        if (response.status >= 300 && response.status < 400) {
          await response.body?.cancel().catch(() => {});
          const location = response.headers.get("location");
          if (!location || !URL.canParse(location, url)) return { ok: false, miss: "status" };
          if (hop + 1 > MAX_REDIRECTS) return { ok: false, miss: "redirects" };
          url = new URL(location, url);
          continue;
        }
        if (response.status !== 200) {
          await response.body?.cancel().catch(() => {});
          return { ok: false, miss: "status" };
        }
        const [type = "", ...params] = (response.headers.get("content-type") ?? "").split(";").map((part) => part.trim().toLowerCase());
        const charset = params.find((p) => p.startsWith("charset="))?.slice(8).replace(/"/g, "") ?? null;
        const length = Number(response.headers.get("content-length"));
        if (!keepPartial && Number.isFinite(length) && length > max) {
          await response.body?.cancel().catch(() => {});
          return { ok: false, miss: "too_big" };
        }
        const body = await readUpTo(response, max, keepPartial, deadline);
        if (!body) return { ok: false, miss: "too_big" };
        return { ok: true, url, type, charset, body };
      }
    } catch {
      return { ok: false, miss: controller.signal.aborted ? "timeout" : "unavailable" };
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadPage(url: URL): Promise<Page> {
    const got = await careful(url, "text/html,application/xhtml+xml", PAGE_MAX_BYTES, true);
    if (!got.ok) return { result: got, image: null, icon: null };
    if (got.type && got.type !== "text/html" && got.type !== "application/xhtml+xml") return { result: { ok: false, miss: "not_html" }, image: null, icon: null };
    const head = readHead(decodeHtml(got.body, got.charset), got.url);
    return {
      result: { ok: true, preview: { url: got.url.href, title: head.title, site: head.site, image: head.image !== null, icon: true } },
      image: head.image,
      icon: head.icon ?? new URL("/favicon.ico", got.url).href,
    };
  }

  async function page(raw: string): Promise<Page> {
    const url = previewableUrl(raw);
    if (!url) return { result: { ok: false, miss: "bad_url" }, image: null, icon: null };
    const key = url.href;
    const cached = pages.get(key);
    if (cached && now() - cached.at < (cached.page.result.ok ? HIT_TTL_MS : MISS_TTL_MS)) return cached.page;
    const pending = pagesLoading.get(key);
    if (pending) return pending;
    const run = loadPage(url)
      .then((loaded) => {
        pages.delete(key);
        pages.set(key, { at: now(), page: loaded });
        while (pages.size > maxPages) pages.delete(pages.keys().next().value!);
        return loaded;
      })
      .finally(() => pagesLoading.delete(key));
    pagesLoading.set(key, run);
    return run;
  }

  async function loadPicture(address: string): Promise<LinkPictureResult> {
    const url = previewableUrl(address);
    if (!url) return { ok: false, miss: "bad_url" };
    const got = await careful(url, "image/*", PICTURE_MAX_BYTES, false);
    if (!got.ok) return got;
    const type = sniffImageContentType(got.body);
    if (!type || !SERVED_TYPES.has(type)) return { ok: false, miss: "not_image" };
    return { ok: true, type, body: got.body };
  }

  return {
    async get(url) {
      return (await page(url)).result;
    },
    async picture(url, part) {
      const named = await page(url);
      const address = part === "image" ? named.image : named.icon;
      if (!address) return { ok: false, miss: "not_image" };
      const kept = pictures.get(address);
      if (kept) {
        pictures.delete(address);
        pictures.set(address, kept);
        return kept;
      }
      const pending = picturesLoading.get(address);
      if (pending) return pending;
      const run = loadPicture(address)
        .then((got) => {
          if (got.ok && got.body.byteLength <= pictureBudget) {
            pictures.set(address, got);
            pictureBytes += got.body.byteLength;
            while (pictureBytes > pictureBudget) {
              const [oldest, dropped] = pictures.entries().next().value!;
              pictures.delete(oldest);
              pictureBytes -= dropped.body.byteLength;
            }
          }
          return got;
        })
        .finally(() => picturesLoading.delete(address));
      picturesLoading.set(address, run);
      return run;
    },
  };
}

async function readUpTo(response: Response, max: number, keepPartial: boolean, deadline: <T>(work: Promise<T>) => Promise<T>): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let chunk: Awaited<ReturnType<typeof reader.read>>;
    try {
      chunk = await deadline(reader.read());
    } catch (error) {
      reader.cancel().catch(() => {});
      throw error;
    }
    if (chunk.done) break;
    const room = max - size;
    if (chunk.value.byteLength > room) {
      await reader.cancel().catch(() => {});
      if (!keepPartial) return null;
      chunks.push(chunk.value.subarray(0, room));
      size = max;
      break;
    }
    chunks.push(chunk.value);
    size += chunk.value.byteLength;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

function decodeHtml(body: Uint8Array, charset: string | null): string {
  const declared = charset ?? /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(new TextDecoder("latin1").decode(body.subarray(0, 2048)))?.[1] ?? "utf-8";
  try {
    return new TextDecoder(declared).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", middot: "·" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, name, , double, single, bare] of tag.matchAll(/([^\s=<>/"']+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    out.set(name!.toLowerCase(), decodeEntities(double ?? single ?? bare ?? ""));
  }
  return out;
}

const clean = (text: string | undefined, max: number): string | null => {
  const words = text?.replace(/\s+/g, " ").trim();
  return words ? words.slice(0, max) : null;
};

function absolute(href: string | undefined, base: URL): string | null {
  if (!href || !URL.canParse(href.trim(), base)) return null;
  const url = new URL(href.trim(), base);
  return url.protocol === "https:" ? url.href : null;
}

/** The title, site name, picture and icon a page's head names. */
export function readHead(html: string, base: URL): { title: string | null; site: string | null; image: string | null; icon: string | null } {
  const end = html.search(/<\/head>|<body[\s>]/i);
  const head = end > 0 ? html.slice(0, end) : html;
  const meta = new Map<string, string>();
  for (const [tag] of head.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    const key = (attrs.get("property") ?? attrs.get("name"))?.toLowerCase();
    const content = attrs.get("content");
    if (key && content !== undefined && !meta.has(key)) meta.set(key, content);
  }
  let icon: string | null = null;
  let touch: string | null = null;
  for (const [tag] of head.matchAll(/<link\b[^>]*>/gi)) {
    const attrs = attributes(tag);
    const rel = (attrs.get("rel") ?? "").toLowerCase().split(/\s+/);
    if (/\.svg(\?|$)/i.test(attrs.get("href") ?? "") || attrs.get("type") === "image/svg+xml") continue;
    if (!touch && rel.includes("apple-touch-icon")) touch = absolute(attrs.get("href"), base);
    else if (!icon && rel.includes("icon")) icon = absolute(attrs.get("href"), base);
  }
  const titleTag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1];
  return {
    title: clean(meta.get("og:title") ?? meta.get("twitter:title") ?? (titleTag === undefined ? undefined : decodeEntities(titleTag)), 300),
    site: clean(meta.get("og:site_name"), 100),
    image: absolute(meta.get("og:image") ?? meta.get("og:image:secure_url") ?? meta.get("og:image:url") ?? meta.get("twitter:image") ?? meta.get("twitter:image:src"), base),
    icon: touch ?? icon,
  };
}
