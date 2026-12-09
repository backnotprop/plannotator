/**
 * The sign-in service's tokens (the relay and sign-in contract, "Person's
 * token" and "Service token"): compact JWTs signed `EdDSA` with an Ed25519 key
 * named by `kid` (src/accounts/keys.ts).
 *
 * Checked in this order, and refused at the first doubt:
 *   401: not a well-formed token; `alg` other than exactly `EdDSA`; no `kid`;
 *        a `crit` header; a `kid` the JWKS does not hold; a bad signature;
 *        `iss` not exactly SIGN_IN_ORIGIN; `aud` not exactly this kind's one
 *        string (a person's token is never a service token, or the reverse);
 *        `exp` passed or `iat` (or `nbf`) ahead, each with CLOCK_SKEW_SECONDS
 *        of clock difference; a life longer than the kind's (15 or 5 minutes);
 *        a claim the kind needs missing or of the wrong type.
 *   403: a good service token whose `sub` is not the user in the path, or
 *        whose `scope` is not the route's.
 *   503: the JWKS could not be read and no key is held for the token, or
 *        the token's `kid` is not held and the JWKS could not be read for it
 *        just now (a key the service has just added: try again).
 * Nothing from a token goes into a log line or an answer: callers get a
 * reason code for their log, never a value.
 */
import { base64urlDecode, KID_MAX, type Keys } from "./keys";

export const CLOCK_SKEW_SECONDS = 60;
export const PERSON_AUDIENCE = "plannotator-relay";
export const SERVICE_AUDIENCE = "plannotator-relay-service";
export const PERSON_LIFETIME_SECONDS = 15 * 60;
export const SERVICE_LIFETIME_SECONDS = 5 * 60;
/** A token is a few hundred characters; past this it is refused before it is read. */
export const TOKEN_MAX_LENGTH = 4096;
/** A user id or a sign-in id (the service's are UUIDs): the only ids the routes take or a token may name. */
export const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const JTI_MAX = 256;

export type Scope = "account:delete" | "device:remove";

export interface Refusal {
  ok: false;
  status: 401 | 403 | 503;
  /** For the log: which check refused, never a value. */
  reason: string;
}

export interface Checking {
  /** SIGN_IN_ORIGIN, checked by `signInOrigin`. */
  origin: string;
  keys: Keys;
  /** Seconds since the epoch. */
  now: number;
}

const unauthorized = (reason: string): Refusal => ({ ok: false, status: 401, reason });
const forbidden = (reason: string): Refusal => ({ ok: false, status: 403, reason });

/** Equal strings, compared in time that does not depend on where they first differ. */
export function same(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function jsonObject(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const isId = (value: unknown): value is string => typeof value === "string" && ACCOUNT_ID.test(value);

/** The checks both kinds share: the signature, then `iss`, `aud`, the times, `sub` and `jti`. */
async function authenticate(token: string, audience: string, lifetime: number, at: Checking): Promise<{ ok: true; claims: Record<string, unknown> & { sub: string } } | Refusal> {
  if (token.length > TOKEN_MAX_LENGTH) return unauthorized("too_long");
  const parts = token.split(".");
  if (parts.length !== 3) return unauthorized("malformed");
  const [head, body, sig] = parts as [string, string, string];
  const headerBytes = base64urlDecode(head);
  const header = headerBytes && jsonObject(headerBytes);
  if (!header) return unauthorized("malformed");
  if (header.alg !== "EdDSA") return unauthorized("alg");
  if ("crit" in header) return unauthorized("crit");
  const kid = header.kid;
  if (typeof kid !== "string" || kid.length === 0 || kid.length > KID_MAX) return unauthorized("kid");
  const signature = base64urlDecode(sig);
  const payload = base64urlDecode(body);
  if (!signature || signature.length !== 64 || !payload) return unauthorized("malformed");

  const found = await at.keys.key(kid);
  if ("missing" in found) return found.missing === "unknown_kid" ? unauthorized("unknown_kid") : { ok: false, status: 503, reason: found.missing === "not_read" ? "kid_not_read" : "keys_unavailable" };
  let good = false;
  try {
    good = await crypto.subtle.verify({ name: "Ed25519" }, found.key, signature, new TextEncoder().encode(`${head}.${body}`));
  } catch {
    good = false;
  }
  if (!good) return unauthorized("signature");

  const claims = jsonObject(payload);
  if (!claims) return unauthorized("malformed");
  if (typeof claims.iss !== "string" || !same(claims.iss, at.origin)) return unauthorized("iss");
  if (typeof claims.aud !== "string" || !same(claims.aud, audience)) return unauthorized("aud");
  const { exp, iat, nbf } = claims;
  if (!isTime(exp) || !isTime(iat)) return unauthorized("times");
  if (at.now >= exp + CLOCK_SKEW_SECONDS) return unauthorized("expired");
  if (iat > at.now + CLOCK_SKEW_SECONDS) return unauthorized("not_yet");
  if (nbf !== undefined && (!isTime(nbf) || nbf > at.now + CLOCK_SKEW_SECONDS)) return unauthorized("not_yet");
  if (exp <= iat || exp - iat > lifetime) return unauthorized("lifetime");
  if (!isId(claims.sub)) return unauthorized("sub");
  if (typeof claims.jti !== "string" || claims.jti.length === 0 || claims.jti.length > JTI_MAX) return unauthorized("jti");
  return { ok: true, claims: claims as Record<string, unknown> & { sub: string } };
}

/**
 * A service token for one route: its `sub` must be the path's user and its
 * `scope` the route's, exactly (one scope per token). `jti` is not remembered:
 * both routes are idempotent, so a replay can only repeat what was done.
 */
export async function verifyServiceToken(token: string, at: Checking, want: { user: string; scope: Scope }): Promise<{ ok: true } | Refusal> {
  const checked = await authenticate(token, SERVICE_AUDIENCE, SERVICE_LIFETIME_SECONDS, at);
  if (!checked.ok) return checked;
  const scope = checked.claims.scope;
  if (typeof scope !== "string") return unauthorized("scope");
  if (!same(checked.claims.sub, want.user)) return forbidden("sub");
  if (!same(scope, want.scope)) return forbidden("scope");
  return { ok: true };
}

/**
 * A person's token, as the phone or computer would present it: the user and
 * the sign-in it names. The caller must still ask that user's Account object
 * whether the account or the sign-in was removed, which it does when it links
 * a mailbox (src/accounts/store.ts). Read from `X-Plannotator-Account` on the
 * three calls that tie (src/accounts/person.ts), and nowhere else.
 */
export async function verifyPersonToken(token: string, at: Checking): Promise<{ ok: true; user: string; signIn: string } | Refusal> {
  const checked = await authenticate(token, PERSON_AUDIENCE, PERSON_LIFETIME_SECONDS, at);
  if (!checked.ok) return checked;
  const sid = checked.claims.sid;
  if (!isId(sid)) return unauthorized("sid");
  return { ok: true, user: checked.claims.sub, signIn: sid };
}
