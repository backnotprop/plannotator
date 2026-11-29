/**
 * Plannotator Inbox: fetchable icon sets for agents' icons ("Sets" in the face picker). Bun only, like every Inbox
 * route. A fetchable set is described by a small remote manifest; the person's own Inbox downloads its icons into the
 * data folder on one click ("Get"), and from then on serves them like a built-in set, offline too.
 *
 * Which sets can be fetched comes from a pointer file (`PLANNOTATOR_ICON_SETS_URL`; empty or `off`: none). It is read
 * only when a window opens the picker's Sets (never at start, never in the background), and remembered for a while;
 * a failed read is reported (`unreachable`) and Try again reads it at once. The default pointer's sets are known
 * before it is read (inbox-icon-set-known.ts), so Sets lists them from the first moment, and when it cannot be read.
 *
 * One icon alone (`one`, `random`): a set face whose icon this computer does not keep yet (picked on a linked
 * computer, or "A Pokémon" in the picker) is fetched by itself the first time it is drawn or picked, through the same
 * careful GET: the pointer, the set's manifest (remembered, not kept), then that one icon, kept beside a download's.
 * No set.json and no `.getting` is written for it, so nothing more is fetched at start or later until Get.
 *
 *   pointer      { v: 1, sets: [{ id, name, count, manifest: "<url>" }] }
 *   manifest     { v: 1, name, count, icon: "<url with {n} or {n3}>", mirrors?: ["<url pattern>"],
 *                  names?: "<url>" | string[], nameFixes?: { [slug]: name }, start?: 1,
 *                  pixelated?, size?, mono?, zoom?, trim?, licence?, credit? }
 *   names file   a JSON array of names (number order), or { results: [{ name }] }
 *
 *   inbox/icon-sets/<set>/set.json    the manifest as kept (names resolved), written first
 *   inbox/icon-sets/<set>/<n>.<ext>   each icon, sniffed from its bytes (PNG, JPEG, GIF, WebP or SVG), at most 512 KB
 *   inbox/icon-sets/<set>/.getting    there while a download is not finished (a stopped one resumes on the next Get)
 *
 * Safety: http and https only; no redirect or link to a private address (loopback, LAN, link-local, the tailnet's
 * 100.64/10, unique-local IPv6) unless the person's own pointer is on one; at most 3 redirects, each checked; size and
 * count caps on every file; a file that is not one of the five image types is refused and never kept. Icons are served
 * with the uploads' sandboxed headers (inbox-agent-icons.ts) and drawn only as images.
 */

import { lookup } from "node:dns/promises";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import type { InboxIconSet, InboxIconSetIcon, InboxIconSetListing } from "@plannotator/core/inbox-types";
import { sniffImageContentType } from "@plannotator/shared/review-image";
import { AGENT_ICON_MAX_BYTES } from "./inbox-agent-icons";
import { trimPng } from "./inbox-icon-trim";
import { KNOWN_DEFAULT_ICON_SETS } from "./inbox-icon-set-known";

export const INBOX_ICON_SETS_DIR = "icon-sets";
/** The list of fetchable sets plannotator.ai serves (apps/marketing/public/assets/icon-sets/v1/index.json). */
export const INBOX_ICON_SETS_POINTER_DEFAULT = "https://plannotator.ai/assets/icon-sets/v1/index.json";

export const ICON_SET_CAPS = {
  pointerBytes: 64 * 1024,
  manifestBytes: 256 * 1024,
  namesBytes: 2 * 1024 * 1024,
  iconBytes: AGENT_ICON_MAX_BYTES,
  icons: 2000,
  setBytes: 64 * 1024 * 1024,
  redirects: 3,
  timeoutMs: 20_000,
  together: 10,
  /** The waits before trying an unreachable icon again: the link back within about half a minute loses nothing. */
  retryWaitsMs: [2_000, 8_000, 20_000],
} as const;

/** How long a read pointer is believed (a missing one: a shorter while). */
const POINTER_FRESH_MS = 60 * 60 * 1000;
const POINTER_MISSING_MS = 10 * 60 * 1000;
/** How long one icon that could not be fetched by itself is not asked for again (a face drawn many times). */
const ONE_MISSING_MS = 2 * 60 * 1000;
/**
 * How long a draw waits for one icon fetched by itself (the pointer, the manifest, the icon, its mirror, each host's
 * lookup): past it the draw answers as for a missing icon and the fetch finishes on its own, so a stalled link never
 * holds a window's connection (its thread reads queue behind a few of them). The window asks again (useImageRetry).
 */
const ONE_WAIT_MS = 4_000;

const SET_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const EXT: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg" };
const TYPE_OF_EXT = Object.fromEntries(Object.entries(EXT).map(([type, ext]) => [ext, type])) as Readonly<Record<string, string>>;
const ICON_FILE = /^(\d{1,5})\.(png|jpg|gif|webp|svg)$/;

/* ---------- addresses ---------- */

function v4Private(ip: string): boolean {
  const [a = 0, b = 0] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** Whether an IP address is not on the public internet (loopback, LAN, link-local, CGNAT/tailnet, multicast). */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return v4Private(ip);
  if (kind !== 6) return true;
  const low = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(low);
  if (mapped) return v4Private(mapped[1]!);
  if (low === "::" || low === "::1") return true;
  return /^f[cd]/.test(low) || /^fe[89ab]/.test(low) || /^ff/.test(low);
}

export type HostKind = "private" | "public" | "unresolved";
/** A host name's kind: private when any address it resolves to is; unresolved when the lookup fails (the link is down: refused like private, said as the network). */
export async function classifyHost(hostname: string): Promise<HostKind> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return isPrivateAddress(host) ? "private" : "public";
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return "private";
  try {
    const found = await lookup(host, { all: true });
    return found.length === 0 || found.some((entry) => isPrivateAddress(entry.address)) ? "private" : "public";
  } catch {
    return "unresolved";
  }
}

/* ---------- one careful GET ---------- */

export type Got = { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; reason: "bad_url" | "private" | "redirects" | "status" | "too_big" | "network"; status?: number };

export interface FetchPolicy {
  fetch: typeof fetch;
  classify: (hostname: string) => Promise<HostKind>;
  /** Private addresses are allowed only when the person's own pointer is on one. */
  allowPrivate: boolean;
}

/**
 * GET a URL under the policy: http(s) only, each redirect checked again, the body cut off past `max` bytes. The whole
 * GET (connecting, redirects, the body) has one deadline that nothing outlives: on a link that stalls without closing
 * (hotel WiFi), a read that never ends is given up, never waited on.
 */
export async function carefulGet(raw: string, max: number, policy: FetchPolicy, timeoutMs: number = ICON_SET_CAPS.timeoutMs): Promise<Got> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => {
      controller.abort();
      fail(new Error("timed out"));
    }, timeoutMs);
  });
  late.catch(() => {});
  try {
    return await carefulGetBefore(raw, max, policy, controller.signal, late);
  } finally {
    clearTimeout(timer);
  }
}

async function carefulGetBefore(raw: string, max: number, policy: FetchPolicy, signal: AbortSignal, late: Promise<never>): Promise<Got> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "bad_url" };
  }
  for (let hop = 0; hop <= ICON_SET_CAPS.redirects; hop++) {
    if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, reason: "bad_url" };
    if (url.username || url.password) return { ok: false, reason: "bad_url" };
    if (!policy.allowPrivate) {
      const kind = await policy.classify(url.hostname);
      if (kind === "private") return { ok: false, reason: "private" };
      if (kind === "unresolved") return { ok: false, reason: "network" };
    }
    let res: Response;
    try {
      res = await Promise.race([policy.fetch(url, { redirect: "manual", signal, headers: { accept: "*/*" } }), late]);
    } catch {
      return { ok: false, reason: "network" };
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      void res.body?.cancel().catch(() => {});
      try {
        url = new URL(res.headers.get("location")!, url);
      } catch {
        return { ok: false, reason: "bad_url" };
      }
      continue;
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, reason: "status", status: res.status };
    }
    const length = Number(res.headers.get("content-length") ?? "");
    if (Number.isFinite(length) && length > max) {
      void res.body?.cancel().catch(() => {});
      return { ok: false, reason: "too_big" };
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      const reader = res.body?.getReader();
      if (reader) {
        for (;;) {
          const { done, value } = await Promise.race([reader.read(), late]).catch((cause: unknown) => {
            void reader.cancel().catch(() => {});
            throw cause;
          });
          if (done) break;
          total += value.byteLength;
          if (total > max) {
            void reader.cancel().catch(() => {});
            return { ok: false, reason: "too_big" };
          }
          chunks.push(value);
        }
      }
    } catch {
      return { ok: false, reason: "network" };
    }
    const bytes = new Uint8Array(total) as Uint8Array<ArrayBuffer>;
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.byteLength;
    }
    return { ok: true, bytes };
  }
  return { ok: false, reason: "redirects" };
}

/* ---------- the documents ---------- */

interface PointerEntry {
  id: string;
  name: string;
  count: number;
  manifest: string;
}

/** A kept set (set.json): what the window lists, and where its icons come from. */
interface KeptSet {
  v: 1;
  id: string;
  name: string;
  count: number;
  start: number;
  icon: string;
  mirrors: string[];
  pixelated?: boolean;
  size?: number;
  mono?: boolean;
  zoom?: number;
  /** PNGs trimmed to their picture as they arrive (inbox-icon-trim.ts). */
  trim?: true;
  licence?: string;
  credit?: string;
  /** The person's own pointer was on a private address when this set was kept: its icons may be too. */
  local?: true;
  icons: InboxIconSetIcon[];
}

const text = (value: unknown, max: number): string | undefined => (typeof value === "string" && value.trim() && value.length <= max ? value.trim() : undefined);
const isPattern = (value: unknown): value is string => typeof value === "string" && value.length <= 2048 && /\{n3?\}/.test(value);

function readPointer(bytes: Uint8Array, builtIn: ReadonlySet<string>): PointerEntry[] {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return [];
  }
  const file = value as { v?: unknown; sets?: unknown } | null;
  if (!file || file.v !== 1 || !Array.isArray(file.sets)) return [];
  const out: PointerEntry[] = [];
  for (const raw of file.sets.slice(0, 50)) {
    const entry = raw as Record<string, unknown> | null;
    const id = typeof entry?.id === "string" && SET_ID.test(entry.id) && !builtIn.has(entry.id) ? entry.id : null;
    const name = text(entry?.name, 80);
    const manifest = text(entry?.manifest, 2048);
    const count = typeof entry?.count === "number" && Number.isSafeInteger(entry.count) && entry.count > 0 ? Math.min(entry.count, ICON_SET_CAPS.icons) : null;
    if (id && name && manifest && count && !out.some((kept) => kept.id === id)) out.push({ id, name, count, manifest });
  }
  return out;
}

/** "mr-mime" → "Mr mime"; a name with its own capitals or spaces is kept as given. */
function niceName(raw: string): string {
  const name = raw.trim().slice(0, 80);
  if (/[A-Z ]/.test(name)) return name;
  const spaced = name.replace(/[-_]+/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function namesFrom(value: unknown): string[] {
  const list = Array.isArray(value) ? value : Array.isArray((value as { results?: unknown } | null)?.results) ? ((value as { results: unknown[] }).results as unknown[]) : [];
  return list.map((item) => (typeof item === "string" ? item : typeof (item as { name?: unknown } | null)?.name === "string" ? (item as { name: string }).name : ""));
}

/** Where a set's icons come from: a kept set, or a manifest read for one icon alone. */
type IconSource = Pick<KeptSet, "id" | "icon" | "mirrors" | "trim" | "local">;

/** A manifest as read: the kept set but its icons, and its names (a list, a file's address, or none). */
interface ReadManifest {
  set: Omit<KeptSet, "icons">;
  names: string[] | string | null;
  fixes: Record<string, unknown>;
}

function manifestOf(bytes: Uint8Array, entry: PointerEntry, local: boolean): ReadManifest | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || raw.v !== 1 || !isPattern(raw.icon)) return null;
  const count = typeof raw.count === "number" && Number.isSafeInteger(raw.count) && raw.count > 0 ? Math.min(raw.count, ICON_SET_CAPS.icons) : 0;
  if (!count) return null;
  const start = typeof raw.start === "number" && Number.isSafeInteger(raw.start) && raw.start >= 0 && raw.start < 100_000 ? raw.start : 1;
  const names = Array.isArray(raw.names) ? namesFrom(raw.names) : typeof raw.names === "string" ? raw.names : null;
  const fixes = raw.nameFixes && typeof raw.nameFixes === "object" && !Array.isArray(raw.nameFixes) ? (raw.nameFixes as Record<string, unknown>) : {};
  return {
    set: {
      v: 1,
      id: entry.id,
      name: text(raw.name, 80) ?? entry.name,
      count,
      start,
      icon: raw.icon,
      mirrors: Array.isArray(raw.mirrors) ? raw.mirrors.filter(isPattern).slice(0, 4) : [],
      ...(raw.pixelated === true ? { pixelated: true } : {}),
      ...(typeof raw.size === "number" && Number.isSafeInteger(raw.size) && raw.size > 0 && raw.size <= 512 ? { size: raw.size } : {}),
      ...(raw.mono === true ? { mono: true } : {}),
      ...(raw.trim === true ? { trim: true as const } : {}),
      ...(typeof raw.zoom === "number" && raw.zoom > 1 && raw.zoom <= 3 ? { zoom: Math.round(raw.zoom * 100) / 100 } : {}),
      ...(text(raw.licence, 200) ? { licence: text(raw.licence, 200) } : {}),
      ...(text(raw.credit, 400) ? { credit: text(raw.credit, 400) } : {}),
      ...(local ? { local: true as const } : {}),
    },
    names,
    fixes,
  };
}

/** A manifest's icons, named from `names` (numbers where there is none). */
function iconsOf(read: ReadManifest, names: string[]): InboxIconSetIcon[] {
  const { start, count } = read.set;
  const icons: InboxIconSetIcon[] = [];
  for (let i = 0; i < count; i++) {
    const slug = names[i] ?? "";
    const fixed = typeof read.fixes[slug] === "string" ? (read.fixes[slug] as string) : "";
    icons.push({ id: String(start + i), n: start + i, name: fixed ? fixed.slice(0, 80) : slug ? niceName(slug) : `#${start + i}` });
  }
  return icons;
}

/** URL of icon n in a pattern (`{n}`: the number, `{n3}`: padded to three digits). */
export const iconUrl = (pattern: string, n: number) => pattern.replaceAll("{n3}", String(n).padStart(3, "0")).replaceAll("{n}", String(n));

/* ---------- the fetcher ---------- */

type OneIcon = "kept" | "refused" | "unreachable";

/** A random icon of a set, kept here: its face, its name, the set's name; or why there is none. */
export type RandomIcon = { face: string; name: string; set: string } | { unreachable: true } | null;

export interface IconSetFetcher {
  /** The kept sets, and with `remote` the pointer's too (read now, or remembered; `again`: read now even after a failure). */
  list(remote: boolean, again?: boolean): Promise<InboxIconSet[]>;
  /** The pointer's host when its last read failed (the window says it cannot reach it), else null. */
  unreachable(): string | null;
  /** One icon not kept here yet, fetched by itself (the pointer, the manifest, that icon); whether it is here within a few seconds. */
  one(id: string, icon: string): Promise<boolean>;
  /** A random icon of a fetchable set (not `not`), fetched by itself when it is not kept yet. */
  random(id: string, not?: string): Promise<RandomIcon>;
  /** A kept set's icons and which are here. */
  listing(id: string): InboxIconSetListing | null;
  /** One kept icon's bytes and type. */
  read(id: string, icon: string): { type: string; body: Uint8Array<ArrayBuffer> } | null;
  /** Start (or resume) a set's download; answers its state at once. Refused: not a set the pointer offers. */
  get(id: string): Promise<InboxIconSet | null>;
  /** Resume the downloads a stop cut short (the server's start). */
  resume(): void;
  /** Tests: the download under way, if any. */
  running(id: string): Promise<void> | null;
}

export function createIconSetFetcher(options: {
  dir: string;
  pointer: string | null;
  builtIn: ReadonlySet<string>;
  fetch?: typeof fetch;
  classify?: (hostname: string) => Promise<HostKind>;
  now?: () => number;
  /** Tests: shorter waits before an unreachable icon is tried again. */
  retryWaitsMs?: readonly number[];
  /** Tests: a shorter wait for one icon drawn (ONE_WAIT_MS). */
  oneWaitMs?: number;
}): IconSetFetcher {
  const { dir, pointer, builtIn } = options;
  const oneWait = options.oneWaitMs ?? ONE_WAIT_MS;
  const doFetch = options.fetch ?? fetch;
  const classify = options.classify ?? classifyHost;
  const now = options.now ?? Date.now;
  const waits = options.retryWaitsMs ?? ICON_SET_CAPS.retryWaitsMs;
  let offered: { sets: PointerEntry[]; at: number; ok: boolean; private: boolean } | null = null;
  let reading: Promise<void> | null = null;
  const runs = new Map<string, Promise<void>>();
  const failed = new Set<string>();
  /** Failed downloads the link was why (the window says to check the connection only then). */
  const linkDown = new Set<string>();

  const setDir = (id: string) => join(dir, id);
  const keptOf = (id: string): KeptSet | null => {
    if (!SET_ID.test(id) || builtIn.has(id)) return null;
    try {
      const value = JSON.parse(readFileSync(join(setDir(id), "set.json"), "utf8")) as KeptSet;
      return value && value.v === 1 && value.id === id && Array.isArray(value.icons) ? value : null;
    } catch {
      return null;
    }
  };
  const haveOf = (id: string): Map<string, string> => {
    const out = new Map<string, string>();
    let names: string[] = [];
    try {
      names = readdirSync(setDir(id));
    } catch {
      return out;
    }
    for (const name of names) {
      const match = ICON_FILE.exec(name);
      if (match) out.set(String(Number(match[1])), name);
    }
    return out;
  };
  const stateOf = (id: string, kept: KeptSet | null): NonNullable<InboxIconSet["get"]> => {
    const have = kept ? haveOf(id).size : 0;
    if (runs.has(id)) return { state: "getting", have };
    const link = linkDown.has(id) ? { unreachable: true as const } : {};
    if (!kept) return failed.has(id) ? { state: "failed", have: 0, ...link } : { state: "none", have: 0 };
    if (existsSync(join(setDir(id), ".getting")) || failed.has(id)) return { state: "failed", have, ...link };
    return { state: "done", have };
  };
  const summary = (id: string, kept: KeptSet | null, entry?: PointerEntry): InboxIconSet => ({
    id,
    name: kept?.name ?? entry?.name ?? id,
    count: kept?.count ?? entry?.count ?? 0,
    kind: "fetchable",
    ...(kept?.pixelated ? { pixelated: true } : {}),
    ...(kept?.size ? { size: kept.size } : {}),
    ...(kept?.mono ? { mono: true } : {}),
    ...(kept?.zoom ? { zoom: kept.zoom } : {}),
    ...(kept?.credit ? { credit: kept.credit } : {}),
    ...(kept?.licence ? { licence: kept.licence } : {}),
    get: stateOf(id, kept),
  });
  const keptIds = (): string[] => {
    try {
      return readdirSync(dir).filter((name) => SET_ID.test(name) && !builtIn.has(name) && existsSync(join(dir, name, "set.json")));
    } catch {
      return [];
    }
  };

  const readOffered = async (again = false): Promise<void> => {
    if (!pointer) return;
    if (offered && !(again && !offered.ok) && now() - offered.at < (offered.ok ? POINTER_FRESH_MS : POINTER_MISSING_MS)) return;
    if (reading) return reading;
    reading = (async () => {
      let host: URL | null = null;
      try {
        host = new URL(pointer);
      } catch {
        // A pointer that is not a URL offers nothing.
      }
      const own = host ? (await classify(host.hostname)) === "private" : false;
      const got = host ? await carefulGet(pointer, ICON_SET_CAPS.pointerBytes, { fetch: doFetch, classify, allowPrivate: own }) : null;
      offered = got?.ok ? { sets: readPointer(got.bytes, builtIn), at: now(), ok: true, private: own } : { sets: offered?.sets ?? [], at: now(), ok: false, private: own };
    })().finally(() => {
      reading = null;
    });
    return reading;
  };
  const policy = (local = offered?.private ?? false): FetchPolicy => ({ fetch: doFetch, classify, allowPrivate: local });
  /** The sets on offer: the pointer's as read, else (unread, or never read) the default pointer's known ones. */
  const offeredSets = (): readonly PointerEntry[] => (offered && (offered.ok || offered.sets.length) ? offered.sets : pointer === INBOX_ICON_SETS_POINTER_DEFAULT ? KNOWN_DEFAULT_ICON_SETS.filter((set) => !builtIn.has(set.id)) : []);

  let temps = 0;
  const writeAtomic = (file: string, bytes: Uint8Array | string) => {
    const temp = `${file}.${process.pid}.${++temps}.tmp`;
    writeFileSync(temp, bytes, { mode: 0o600 });
    renameSync(temp, file);
  };

  /** A set's manifest, read (no names yet), or null when it cannot be read or is not one. */
  const readManifestOr = async (entry: PointerEntry): Promise<ReadManifest | "unreachable" | null> => {
    const got = await carefulGet(entry.manifest, ICON_SET_CAPS.manifestBytes, policy());
    if (!got.ok) return got.reason === "network" ? "unreachable" : null;
    return manifestOf(got.bytes, entry, offered?.private === true);
  };
  const readManifest = async (entry: PointerEntry): Promise<ReadManifest | null> => {
    const read = await readManifestOr(entry);
    return read === "unreachable" ? null : read;
  };
  /** The manifest's names, fetched when it names a file (none: numbers only). */
  const namesOf = async (read: ReadManifest): Promise<string[]> => {
    if (Array.isArray(read.names)) return read.names;
    if (typeof read.names !== "string") return [];
    const list = await carefulGet(read.names, ICON_SET_CAPS.namesBytes, policy());
    if (!list.ok) return [];
    try {
      return namesFrom(JSON.parse(new TextDecoder().decode(list.bytes)));
    } catch {
      return [];
    }
  };

  /** The set's manifest, read and kept (names resolved) the first time; later runs use the kept copy. */
  const keepManifest = async (entry: PointerEntry): Promise<KeptSet | "unreachable" | null> => {
    const already = keptOf(entry.id);
    if (already) return already;
    const read = await readManifestOr(entry);
    if (!read || read === "unreachable") return read;
    const kept: KeptSet = { ...read.set, icons: iconsOf(read, await namesOf(read)) };
    mkdirSync(setDir(entry.id), { recursive: true, mode: 0o700 });
    writeFileSync(join(setDir(entry.id), ".getting"), "", { mode: 0o600 });
    writeAtomic(join(setDir(entry.id), "set.json"), `${JSON.stringify(kept)}\n`);
    return kept;
  };

  /**
   * One icon from its address, then each mirror's, sniffed, capped and written whole: "kept", "refused" (not one to
   * keep), or "unreachable". `room`: whether the set has room for this many bytes more.
   */
  const keepIcon = async (set: IconSource, n: number, room: (bytes: number) => boolean): Promise<"kept" | "refused" | "unreachable"> => {
    let unreachable = true;
    for (const pattern of [set.icon, ...set.mirrors]) {
      const got = await carefulGet(iconUrl(pattern, n), ICON_SET_CAPS.iconBytes, policy(set.local === true));
      if (!got.ok) {
        // A refusal of the address itself would be the same on a mirror's; a missing file might not be.
        if (got.reason === "too_big") return "refused";
        if (got.reason !== "network") unreachable = false;
        continue;
      }
      const type = sniffImageContentType(got.bytes);
      if (!type || !EXT[type]) return "refused";
      const bytes = set.trim && type === "image/png" ? (trimPng(got.bytes) ?? got.bytes) : got.bytes;
      if (bytes.byteLength > ICON_SET_CAPS.iconBytes || !room(bytes.byteLength)) return "refused";
      mkdirSync(setDir(set.id), { recursive: true, mode: 0o700 });
      writeAtomic(join(setDir(set.id), `${n}.${EXT[type]}`), bytes);
      return "kept";
    }
    return unreachable ? "unreachable" : "refused";
  };

  /** Every icon not yet here, a few at a time; each one sniffed, capped and written whole. Whether all are here, or the link was why not. */
  const fetchIcons = async (kept: KeptSet): Promise<boolean | "unreachable"> => {
    const folder = setDir(kept.id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, ".getting"), "", { mode: 0o600 });
    const have = haveOf(kept.id);
    let bytesKept = 0;
    const todo = kept.icons.filter((icon) => !have.has(icon.id));
    let next = 0;
    let complete = true;
    let over = false;
    const room = (bytes: number) => {
      if (bytesKept + bytes > ICON_SET_CAPS.setBytes) {
        over = true;
        return false;
      }
      bytesKept += bytes;
      return true;
    };
    const attempt = (icon: InboxIconSetIcon) => keepIcon(kept, icon.n, room);
    /** The link stayed down through every wait: the run stops (the set shows how far it got, and Get again). */
    let down = false;
    const one = async (icon: InboxIconSetIcon) => {
      // A link that drops for a moment (hotel WiFi) waits and tries again, rather than running through every icon
      // left in a second and stopping short.
      for (let tries = 0; ; tries++) {
        const result = await attempt(icon);
        if (result === "kept") return;
        if (result === "refused") break;
        if (tries >= waits.length || down) {
          down = true;
          break;
        }
        await new Promise((done) => setTimeout(done, waits[tries]));
      }
      complete = false;
    };
    const worker = async () => {
      while (next < todo.length && !over && !down) await one(todo[next++]!);
    };
    await Promise.all(Array.from({ length: Math.min(ICON_SET_CAPS.together, todo.length) }, worker));
    if (complete && !over) rmSync(join(folder, ".getting"), { force: true });
    return down ? "unreachable" : complete && !over;
  };

  const run = (entry: PointerEntry | null, id: string): Promise<void> => {
    const running = runs.get(id);
    if (running) return running;
    const task = (async () => {
      failed.delete(id);
      linkDown.delete(id);
      const kept = keptOf(id) ?? (entry ? await keepManifest(entry) : null);
      if (!kept || kept === "unreachable") {
        failed.add(id);
        if (kept) linkDown.add(id);
        return;
      }
      const got = await fetchIcons(kept);
      if (got !== true) failed.add(id);
      if (got === "unreachable") linkDown.add(id);
    })()
      .catch(() => {
        failed.add(id);
      })
      .finally(() => {
        runs.delete(id);
      });
    runs.set(id, task);
    return task;
  };

  /* ---------- one icon alone ---------- */

  /** Manifests read for one icon alone, while the pointer is believed (never kept on disk: that is Get's). */
  const sources = new Map<string, { at: number; read: Promise<ReadManifest | null> }>();
  const names = new Map<string, Promise<string[]>>();
  const missed = new Map<string, number>();
  const fetchingOne = new Map<string, Promise<OneIcon>>();
  /** Where a set's icons come from: its kept set, else its manifest read now (the pointer read first when it must be). */
  const sourceOf = async (id: string, again: boolean): Promise<{ read: ReadManifest | null; kept: KeptSet | null; unreachable: boolean }> => {
    const kept = keptOf(id);
    if (kept) return { read: null, kept, unreachable: false };
    await readOffered(again);
    const entry = offeredSets().find((set) => set.id === id);
    if (!entry) return { read: null, kept: null, unreachable: offered?.ok === false };
    let known = sources.get(id);
    if (!known || now() - known.at > POINTER_FRESH_MS) {
      known = { at: now(), read: readManifest(entry) };
      sources.set(id, known);
      // A manifest that could not be read is asked for again next time.
      void known.read.then((read) => {
        if (!read && sources.get(id) === known) sources.delete(id);
      });
    }
    const read = await known.read;
    return { read, kept: null, unreachable: !read };
  };
  const inRange = (set: { start: number; count: number }, n: number) => n >= set.start && n < set.start + set.count;
  const fetchOne = (id: string, n: number): Promise<OneIcon> => {
    const key = `${id}/${n}`;
    const running = fetchingOne.get(key);
    if (running) return running;
    const task = (async (): Promise<OneIcon> => {
      if (haveOf(id).has(String(n))) return "kept";
      const { read, kept, unreachable } = await sourceOf(id, false);
      const set = kept ?? read?.set;
      if (!set) return unreachable ? "unreachable" : "refused";
      if (!inRange(set, n)) return "refused";
      return keepIcon(set, n, () => true);
    })()
      .catch((): OneIcon => "unreachable")
      .then((result) => {
        if (result === "kept") missed.delete(key);
        else missed.set(key, now());
        return result;
      })
      .finally(() => fetchingOne.delete(key));
    fetchingOne.set(key, task);
    return task;
  };

  return {
    unreachable() {
      if (!pointer || offered?.ok !== false) return null;
      try {
        return new URL(pointer).hostname;
      } catch {
        return null;
      }
    },
    async one(id, icon) {
      if (!SET_ID.test(id) || builtIn.has(id) || !/^\d{1,5}$/.test(icon)) return false;
      const n = Number(icon);
      if (haveOf(id).has(String(n))) return true;
      const last = missed.get(`${id}/${n}`);
      if (last !== undefined && now() - last < ONE_MISSING_MS) return false;
      // A set nobody offers (the window's own bundled ones, a face from elsewhere) reads no pointer for it: the default
      // pointer's sets are known before it is read.
      if (!offered && pointer === INBOX_ICON_SETS_POINTER_DEFAULT && !offeredSets().some((set) => set.id === id) && !keptOf(id)) return false;
      // Past the wait, answered as missing; the fetch goes on (shared with the next ask), and only its own failure, not
      // the wait, keeps it from being asked for again for a while.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<boolean>((done) => {
        timer = setTimeout(() => done(false), oneWait);
      });
      try {
        return await Promise.race([fetchOne(id, n).then((got) => got === "kept"), waited]);
      } finally {
        clearTimeout(timer);
      }
    },
    async random(id, not) {
      if (!SET_ID.test(id) || builtIn.has(id)) return null;
      // A press: the pointer is read again when the last read failed.
      const { read, kept, unreachable } = await sourceOf(id, true);
      const set = kept ?? read?.set;
      if (!set) return unreachable ? { unreachable: true } : null;
      const tried = new Set<number>(not && /^\d{1,5}$/.test(not) ? [Number(not)] : []);
      // A number the source does not have (a gap upstream) is passed over for another, a few times.
      for (let tries = 0; tries < 4 && tried.size < set.count; tries++) {
        let n = set.start + Math.floor(Math.random() * set.count);
        while (tried.has(n)) n = set.start + ((n - set.start + 1) % set.count);
        tried.add(n);
        const got = await fetchOne(id, n);
        if (got === "unreachable") return { unreachable: true };
        if (got === "refused") continue;
        let name = kept?.icons.find((icon) => icon.n === n)?.name;
        if (!name && read) {
          let list = names.get(id);
          if (!list) {
            list = namesOf(read);
            names.set(id, list);
          }
          const all = await list;
          if (!all.length) names.delete(id);
          name = iconsOf(read, all).find((icon) => icon.n === n)?.name;
        }
        return { face: `set:${id}/${n}`, name: name ?? `#${n}`, set: set.name };
      }
      return { unreachable: true };
    },
    async list(remote, again = false) {
      if (remote) await readOffered(again);
      const out: InboxIconSet[] = [];
      const seen = new Set<string>();
      for (const entry of offeredSets()) {
        seen.add(entry.id);
        out.push(summary(entry.id, keptOf(entry.id), entry));
      }
      // Sets kept before (the pointer since changed, or not read this time): still here, offline too.
      for (const id of keptIds()) if (!seen.has(id)) out.push(summary(id, keptOf(id)));
      return out;
    },
    listing(id) {
      const kept = keptOf(id);
      if (!kept) return null;
      const have = haveOf(id);
      return { ...summary(id, kept), icons: kept.icons, have: kept.icons.filter((icon) => have.has(icon.id)).map((icon) => icon.id) };
    },
    read(id, icon) {
      if (!SET_ID.test(id) || builtIn.has(id) || !/^\d{1,5}$/.test(icon)) return null;
      const name = haveOf(id).get(String(Number(icon)));
      if (!name) return null;
      try {
        const bytes = readFileSync(join(setDir(id), name));
        // Sniffed again as it leaves: what is served is always one of the five types.
        const type = sniffImageContentType(bytes);
        if (!type || type !== TYPE_OF_EXT[name.split(".")[1]!]) return null;
        return { type, body: new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)) as Uint8Array<ArrayBuffer> };
      } catch {
        return null;
      }
    },
    async get(id) {
      if (!SET_ID.test(id) || builtIn.has(id)) return null;
      const kept = keptOf(id);
      // A press: the pointer is read again when the last read failed.
      if (!kept) await readOffered(true);
      const entry = offeredSets().find((set) => set.id === id) ?? null;
      if (!kept && !entry) return null;
      void run(entry, id);
      return summary(id, keptOf(id), entry ?? undefined);
    },
    resume() {
      for (const id of keptIds()) if (existsSync(join(setDir(id), ".getting"))) void run(null, id);
    },
    running: (id) => runs.get(id) ?? null,
  };
}

/** The pointer's address: `PLANNOTATOR_ICON_SETS_URL` when set (empty or `off`: none), else the default. */
export function iconSetsPointer(env: Record<string, string | undefined> = process.env): string | null {
  const given = env.PLANNOTATOR_ICON_SETS_URL;
  if (given === undefined) return INBOX_ICON_SETS_POINTER_DEFAULT;
  const value = given.trim();
  return value === "" || value.toLowerCase() === "off" ? null : value;
}
