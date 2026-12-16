/**
 * Plannotator Inbox: a trusted app framing the window (#3299, config.json
 * `inboxFrameAncestors` and `inboxFrameAncestorsRemote`, read once at start).
 *
 * Unset or empty, every answer is as it always was: the window sends
 * `X-Frame-Options: DENY` and `frame-ancestors 'none'`, and the documents the
 * window frames itself (attached pages, html fences, the tour's mock) send
 * `frame-ancestors 'self'`. With origins listed, on the window's own port only
 * (never the tailnet listener, never a request the device door handed in),
 * the window drops `X-Frame-Options` (it cannot name a list) and sends
 * `frame-ancestors <list>`, and those documents send `'self' <list>`, because
 * frame-ancestors is checked against every ancestor up to the top.
 *
 * Framing grants nothing else: the frame's requests come from the window's
 * own origin, and a request from the host page itself still meets the write
 * and read guards (`Origin` and `Sec-Fetch-Site`) as any other site does.
 *
 * `inboxFrameAncestors` keeps exact origins of an app on this computer: `http(s)` on
 * `localhost`, a `.localhost` name or 127/8, with a port or without one (the
 * scheme's default port only), or an app scheme with a host (`app://hermes`,
 * `tauri://localhost`). A wildcard, `'self'`, `file:`, a scheme alone, a path,
 * an IPv6 literal, or any other host is dropped with one stderr line.
 * `inboxFrameAncestorsRemote` separately opts in to exact HTTPS origins with
 * DNS hosts. Neither list can carry a wildcard or add a directive.
 */
import { isLocalhostHostname, isLoopbackHostname } from "@plannotator/shared/loopback-host";
import { isIP } from "node:net";

/** No listed framers: every answer as it always was. */
export const NO_FRAME_ANCESTORS: readonly string[] = Object.freeze([]);

/** Schemes that name no app of the person's own, or that any page could stand behind. */
const REFUSED_SCHEMES = new Set([
  "about",
  "blob",
  "chrome",
  "chrome-extension",
  "data",
  "devtools",
  "file",
  "filesystem",
  "http",
  "https",
  "javascript",
  "moz-extension",
  "safari-web-extension",
  "view-source",
  "ws",
  "wss",
]);

const LABEL = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";
const DNS_HOST = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`);
/** `scheme://host[:port]`, nothing after: parsed by hand, since `new URL("app://x").origin` is "null". */
const APP_ORIGIN = new RegExp(`^([a-z][a-z0-9+.-]*)://${LABEL}(?:\\.${LABEL})*(?::(\\d{1,5}))?$`);

/** One entry as the policy will name it, or null when it is not an exact origin of an app on this computer. */
export function inboxFrameAncestor(entry: unknown): string | null {
  if (typeof entry !== "string") return null;
  const value = entry.trim().toLowerCase();
  if (value === "" || value.includes("*")) return null;
  if (value.startsWith("http://") || value.startsWith("https://")) {
    if (!URL.canParse(value)) return null;
    const url = new URL(value);
    // `origin` drops a path, query and credentials, so equality means the entry was exactly one origin. Written
    // without a port, or with the scheme's own, it is named without one: in CSP that is the default port only
    // (`http://tauri.localhost`, Tauri on Windows), never "any port".
    const defaultPort = url.protocol === "https:" ? "443" : "80";
    if (value !== url.origin && value !== `${url.origin}:${defaultPort}`) return null;
    // A bracketed IPv6 literal is no CSP host-source: the browser would drop it from the policy without a word.
    if (url.hostname.startsWith("[")) return null;
    return isLoopbackHostname(url.hostname) || isLocalhostHostname(url.hostname) ? url.origin : null;
  }
  const app = APP_ORIGIN.exec(value);
  if (!app || REFUSED_SCHEMES.has(app[1]!)) return null;
  if (app[2] !== undefined && (Number(app[2]) < 1 || Number(app[2]) > 65535)) return null;
  return value;
}

/**
 * config.json `inboxFrameAncestors`, then `inboxFrameAncestorsRemote`, kept
 * entries only, each once, in order. `warn` hears one line per dropped entry.
 */
export function resolveInboxFrameAncestors(value: unknown, warn: (line: string) => void = () => {}, remote?: unknown): readonly string[] {
  const kept = [...resolveFrameAncestors(value, "inboxFrameAncestors", inboxFrameAncestor, warn)];
  for (const origin of resolveFrameAncestors(remote, "inboxFrameAncestorsRemote", inboxFrameAncestorRemote, warn)) {
    if (!kept.includes(origin)) kept.push(origin);
  }
  return kept.length === 0 ? NO_FRAME_ANCESTORS : Object.freeze(kept);
}

/** One exact HTTPS origin with a DNS host, never an IP literal. */
export function inboxFrameAncestorRemote(entry: unknown): string | null {
  if (typeof entry !== "string") return null;
  const value = entry.trim().toLowerCase();
  if (!value.startsWith("https://") || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (value !== url.origin && value !== `${url.origin}:443`) return null;
  if (isIP(url.hostname) !== 0 || !DNS_HOST.test(url.hostname)) return null;
  if (url.hostname.length > 253 || url.hostname.split(".").some((label) => label.length > 63)) return null;
  return url.origin;
}

function resolveFrameAncestors(value: unknown, key: string, validate: (entry: unknown) => string | null, warn: (line: string) => void): readonly string[] {
  if (value === undefined || value === null) return NO_FRAME_ANCESTORS;
  if (!Array.isArray(value)) {
    const result = key === "inboxFrameAncestors" ? "so nothing may frame the Inbox" : "so no origins from it are used";
    warn(`Inbox: config.json ${key} is not a list of origins, ${result}.\n`);
    return NO_FRAME_ANCESTORS;
  }
  const kept: string[] = [];
  for (const entry of value) {
    const origin = validate(entry);
    if (origin === null) {
      const shown = JSON.stringify(typeof entry === "string" ? entry.slice(0, 120) : entry) ?? String(entry);
      const hint = key === "inboxFrameAncestors" ? 'List exact origins of an app on this computer, such as app://myapp or http://localhost:5173' : 'List exact HTTPS origins with a DNS host name, such as https://example.com';
      warn(`Inbox: config.json ${key}: ${shown} is not used. ${hint}\n`);
      continue;
    }
    if (!kept.includes(origin)) kept.push(origin);
  }
  return kept.length === 0 ? NO_FRAME_ANCESTORS : Object.freeze(kept);
}

/**
 * `csp` with the listed framers added to its `frame-ancestors`: `'none'` is
 * replaced by the list, any other sources (`'self'`) keep their place in
 * front of it. No framers, or no such directive: `csp` as it is.
 */
export function withFrameAncestors(csp: string, framers: readonly string[]): string {
  if (framers.length === 0) return csp;
  return csp.replace(/(^|;\s*)frame-ancestors ([^;]*)/, (_, lead: string, sources: string) => {
    const kept = sources.trim() === "'none'" ? "" : `${sources.trim()} `;
    return `${lead}frame-ancestors ${kept}${framers.join(" ")}`;
  });
}

/** The window page's headers for these framers: without them, `headers` as they are; with them, no `X-Frame-Options`. */
export function framedWindowHeaders(headers: Readonly<Record<string, string>>, framers: readonly string[]): Record<string, string> {
  if (framers.length === 0) return { ...headers };
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === "x-frame-options") continue;
    out[name] = name.toLowerCase() === "content-security-policy" ? withFrameAncestors(value, framers) : value;
  }
  return out;
}
