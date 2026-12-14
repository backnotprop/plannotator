/**
 * The account service's public keys: Ed25519 keys for `EdDSA`, each with a
 * `kid`, published as a JWKS at `<ACCOUNT_ORIGIN>/api/auth/jwks` (the same
 * keys sign its relay passes, src/accounts/pass.ts).
 *
 * The keys are kept in this Worker isolate's memory (module scope: what a
 * Worker keeps between requests). A pass whose `kid` is not held, or keys
 * older than JWKS_FRESH_MS, read the set again, at most once a minute whatever
 * asks; a request that may not read it then answers from what is held. Keys
 * older than JWKS_STALE_MAX_MS are never used. Every read is https (http only
 * to a loopback host, for the proof under `wrangler dev`), follows no
 * redirect, and is cut off at JWKS_TIMEOUT_MS and JWKS_MAX_BYTES. Only
 * Ed25519 public keys are taken: `kty: "OKP"`, `crv: "Ed25519"`, `alg` absent
 * or `EdDSA`, `use` absent or `sig`, no private part; a `kid` that appears
 * twice is not used.
 *
 * Carried over from the closed PR #4818, with the JWKS path of today's
 * account service.
 */
import { LOOPBACK } from "../origin";

export const JWKS_PATH = "/api/auth/jwks";
/** At most one read of the JWKS a minute (in one isolate), whatever asks for it. */
export const JWKS_REFETCH_MS = 60_000;
/** Held keys older than this are read again before use, when a read is allowed: a key the service withdrew stops working within this. */
export const JWKS_FRESH_MS = 10 * 60_000;
/** Held keys older than this are not used at all; the routes answer 503 until the JWKS is read again. */
export const JWKS_STALE_MAX_MS = 60 * 60_000;
export const JWKS_TIMEOUT_MS = 5_000;
export const JWKS_MAX_BYTES = 64 * 1024;
export const JWKS_MAX_KEYS = 20;
export const KID_MAX = 256;

/**
 * `ACCOUNT_ORIGIN` when it is exactly an origin (no path, no trailing slash,
 * no credentials, no default port written out): `https:`, or `http:` to a
 * loopback host for the proof. Anything else: null, and a pass answers 503.
 */
export function accountOrigin(value: string | undefined): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== value) return null;
  if (url.protocol === "https:") return value;
  return url.protocol === "http:" && LOOPBACK.has(url.hostname) ? value : null;
}

const B64URL = /^[A-Za-z0-9_-]*$/;

export function base64urlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Unpadded base64url in its one canonical spelling, or null. */
export function base64urlDecode(text: string): Uint8Array | null {
  if (!B64URL.test(text) || text.length % 4 === 1) return null;
  let binary: string;
  try {
    binary = atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4));
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return base64urlEncode(bytes) === text ? bytes : null;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The 32 bytes of an Ed25519 public key, or null. */
function ed25519Public(jwk: Record<string, unknown>): Uint8Array | null {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519") return null;
  if (typeof jwk.kid !== "string" || jwk.kid.length === 0 || jwk.kid.length > KID_MAX) return null;
  if (jwk.alg !== undefined && jwk.alg !== "EdDSA") return null;
  if (jwk.use !== undefined && jwk.use !== "sig") return null;
  if (jwk.key_ops !== undefined && !(Array.isArray(jwk.key_ops) && jwk.key_ops.includes("verify"))) return null;
  if ("d" in jwk || typeof jwk.x !== "string") return null;
  const x = base64urlDecode(jwk.x);
  return x && x.length === 32 ? x : null;
}

/**
 * The usable keys of a JWKS document by `kid`; null when it is not a JWKS at
 * all. Either, or a set with no usable key, leaves the held keys as they are
 * (KeySet). Past JWKS_MAX_KEYS entries only the first are read, and a set
 * with a usable key still replaces the held one: a key the service withdrew
 * is never kept because the document grew.
 */
export async function usableKeys(doc: unknown): Promise<Map<string, CryptoKey> | null> {
  if (!isObject(doc) || !Array.isArray(doc.keys)) return null;
  const count = new Map<string, number>();
  for (const jwk of doc.keys) if (isObject(jwk) && typeof jwk.kid === "string") count.set(jwk.kid, (count.get(jwk.kid) ?? 0) + 1);
  const keys = new Map<string, CryptoKey>();
  for (const jwk of doc.keys.slice(0, JWKS_MAX_KEYS)) {
    if (!isObject(jwk)) continue;
    const raw = ed25519Public(jwk);
    const kid = jwk.kid as string;
    if (!raw || count.get(kid) !== 1) continue;
    try {
      keys.set(kid, await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]));
    } catch {
      // Not a point on the curve: not a key.
    }
  }
  return keys;
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

async function cappedText(res: Response, signal: AbortSignal): Promise<string | null> {
  const length = Number(res.headers.get("content-length"));
  if (Number.isFinite(length) && length > JWKS_MAX_BYTES) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const aborted = new Promise<never>((_, fail) => {
    if (signal.aborted) fail(new Error("timed out"));
    signal.addEventListener("abort", () => fail(new Error("timed out")), { once: true });
  });
  aborted.catch(() => {});
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      total += value.byteLength;
      if (total > JWKS_MAX_BYTES) return null;
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    if (total > JWKS_MAX_BYTES || signal.aborted) reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(out);
}

/** One read of the JWKS: the usable keys, or null for any failure (unreachable, not 200, a redirect, too slow, too large, not a JWKS). */
export async function readJwks(url: string, fetcher: Fetcher): Promise<Map<string, CryptoKey> | null> {
  const signal = AbortSignal.timeout(JWKS_TIMEOUT_MS);
  try {
    const res = await fetcher(url, { method: "GET", redirect: "manual", headers: { Accept: "application/json" }, signal });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const text = await cappedText(res, signal);
    return text === null ? null : await usableKeys(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * `unknown_kid`: a read made for this lookup found no such key (401).
 * `not_read`: the key is not held and the JWKS could not be read for it just
 * now (inside the minute after another read, or the read failed), so a key
 * the service has just added may be there: try again (503).
 * `unavailable`: no keys held, or none read in the last hour (503).
 */
export type KeyLookup = { key: CryptoKey } | { missing: "unknown_kid" | "not_read" | "unavailable" };

export interface Keys {
  key(kid: string): Promise<KeyLookup>;
}

/** The keys of one JWKS address, held in memory, read again as the header says. */
export class KeySet implements Keys {
  private keys = new Map<string, CryptoKey>();
  /** The last good read, and the last read tried (good or not). */
  private readAt: number | null = null;
  private triedAt: number | null = null;

  constructor(
    private readonly url: string,
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
    private readonly clock: () => number = Date.now,
  ) {}

  async key(kid: string): Promise<KeyLookup> {
    const now = this.clock();
    const fresh = this.readAt !== null && now - this.readAt >= 0 && now - this.readAt < JWKS_FRESH_MS;
    let readForThis = false;
    if (!(fresh && this.keys.has(kid)) && this.mayRead(now)) {
      this.triedAt = now;
      const read = await readJwks(this.url, this.fetcher);
      // A set with no usable key is a failed read: the held keys stay (and age out within the hour).
      if (read && read.size > 0) {
        this.keys = read;
        this.readAt = this.clock();
        readForThis = true;
      }
    }
    const age = this.readAt === null ? null : this.clock() - this.readAt;
    if (age === null || age < 0 || age >= JWKS_STALE_MAX_MS) return { missing: "unavailable" };
    const key = this.keys.get(kid);
    if (key) return { key };
    return readForThis ? { missing: "unknown_kid" } : { missing: "not_read" };
  }

  private mayRead(now: number): boolean {
    return this.triedAt === null || now < this.triedAt || now - this.triedAt >= JWKS_REFETCH_MS;
  }
}

const shared = new Map<string, KeySet>();

/** The isolate's one key set for an origin, kept between requests. */
export function keysFor(origin: string): KeySet {
  let set = shared.get(origin);
  if (!set) {
    set = new KeySet(`${origin}${JWKS_PATH}`);
    shared.set(origin, set);
  }
  return set;
}
