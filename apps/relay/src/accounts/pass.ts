/**
 * The relay pass: what the account service's `POST /v1/relay-token` hands a
 * signed-in computer, and what its Inbox shows the relay in
 * `X-Plannotator-Account` to tie its mailbox to the account. A compact JWT
 * signed `EdDSA` with an Ed25519 key named by `kid` (src/accounts/keys.ts),
 * claims `iss` (the account origin), `aud` "plannotator-relay", `sub` (usr_…),
 * `sid` (the computer), `jti`, `iat`, `exp` = `iat` + 900.
 *
 * Checked in this order, and refused at the first doubt:
 *   401: not a well-formed pass; `alg` other than exactly `EdDSA`; a `typ`
 *        other than absent or "JWT" (an `at+jwt` access token is never a
 *        pass); no `kid`; a `crit` header; a `kid` the JWKS does not hold; a
 *        bad signature; `iss` not exactly ACCOUNT_ORIGIN; `aud` not exactly
 *        the one string "plannotator-relay" (so a token minted for another
 *        audience, such as the account service's door token, whose `aud` is
 *        the relay's origin, is never a pass); a `scope` or `azp` claim (an
 *        access token's); `exp` passed or `iat` (or `nbf`) ahead, each with
 *        CLOCK_SKEW_SECONDS of clock difference; a life longer than 15
 *        minutes; `sub` not a `usr_` id; `sid` or `jti` missing.
 *   503: the JWKS could not be read and no key is held for the pass, or the
 *        pass's `kid` is not held and the JWKS could not be read for it just
 *        now (a key the service has just added: try again).
 * Nothing from a pass goes into a log line or an answer: callers get a
 * reason code for their log, never a value.
 *
 * Carried over from the closed PR #4818 ("person's token"), without its
 * service tokens, which today's account service does not issue.
 */
import { base64urlDecode, KID_MAX, type Keys } from "./keys";

export const CLOCK_SKEW_SECONDS = 60;
export const PASS_AUDIENCE = "plannotator-relay";
export const PASS_LIFETIME_SECONDS = 15 * 60;
/** A pass is a few hundred characters; past this it is refused before it is read. */
export const PASS_MAX_LENGTH = 4096;
/** The account service's user ids: `usr_` and 32 hex today; a little room for its format to grow. */
export const USER_ID = /^usr_[A-Za-z0-9_-]{1,124}$/;
/** A computer's sign-in id (a UUID today). */
export const SIGN_IN_ID = /^[A-Za-z0-9_-]{1,128}$/;
const JTI_MAX = 256;

export interface Person {
  /** The account, `usr_…`. */
  sub: string;
  /** The signed-in computer the pass was issued to. */
  sid: string;
}

export interface PassRefusal {
  ok: false;
  status: 401 | 503;
  /** For the log: which check refused, never a value. */
  reason: string;
}

export interface Checking {
  /** ACCOUNT_ORIGIN, checked by `accountOrigin`. */
  origin: string;
  keys: Keys;
  /** Seconds since the epoch. */
  now: number;
}

const refused = (reason: string): PassRefusal => ({ ok: false, status: 401, reason });

/** Equal strings, compared in time that does not depend on where they first differ. */
function same(a: string, b: string): boolean {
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

export async function verifyPass(token: string, at: Checking): Promise<({ ok: true } & Person) | PassRefusal> {
  if (token.length > PASS_MAX_LENGTH) return refused("too_long");
  const parts = token.split(".");
  if (parts.length !== 3) return refused("malformed");
  const [head, body, sig] = parts as [string, string, string];
  const headerBytes = base64urlDecode(head);
  const header = headerBytes && jsonObject(headerBytes);
  if (!header) return refused("malformed");
  if (header.alg !== "EdDSA") return refused("alg");
  // An access token (`at+jwt`, RFC 9068) or any other typed token is never a pass.
  if (header.typ !== undefined && header.typ !== "JWT") return refused("typ");
  if ("crit" in header) return refused("crit");
  const kid = header.kid;
  if (typeof kid !== "string" || kid.length === 0 || kid.length > KID_MAX) return refused("kid");
  const signature = base64urlDecode(sig);
  const payload = base64urlDecode(body);
  if (!signature || signature.length !== 64 || !payload) return refused("malformed");

  const found = await at.keys.key(kid);
  if ("missing" in found) return found.missing === "unknown_kid" ? refused("unknown_kid") : { ok: false, status: 503, reason: found.missing === "not_read" ? "kid_not_read" : "keys_unavailable" };
  let good = false;
  try {
    good = await crypto.subtle.verify({ name: "Ed25519" }, found.key, signature, new TextEncoder().encode(`${head}.${body}`));
  } catch {
    good = false;
  }
  if (!good) return refused("signature");

  const claims = jsonObject(payload);
  if (!claims) return refused("malformed");
  if (typeof claims.iss !== "string" || !same(claims.iss, at.origin)) return refused("iss");
  if (typeof claims.aud !== "string" || !same(claims.aud, PASS_AUDIENCE)) return refused("aud");
  if ("scope" in claims || "azp" in claims) return refused("scope");
  const { exp, iat, nbf } = claims;
  if (!isTime(exp) || !isTime(iat)) return refused("times");
  if (at.now >= exp + CLOCK_SKEW_SECONDS) return refused("expired");
  if (iat > at.now + CLOCK_SKEW_SECONDS) return refused("not_yet");
  if (nbf !== undefined && (!isTime(nbf) || nbf > at.now + CLOCK_SKEW_SECONDS)) return refused("not_yet");
  if (exp <= iat || exp - iat > PASS_LIFETIME_SECONDS) return refused("lifetime");
  if (typeof claims.sub !== "string" || !USER_ID.test(claims.sub)) return refused("sub");
  if (typeof claims.sid !== "string" || !SIGN_IN_ID.test(claims.sid)) return refused("sid");
  if (typeof claims.jti !== "string" || claims.jti.length === 0 || claims.jti.length > JTI_MAX) return refused("jti");
  return { ok: true, sub: claims.sub, sid: claims.sid };
}
