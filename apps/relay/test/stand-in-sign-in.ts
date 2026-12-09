/**
 * A stand-in for the sign-in service in the relay's tests: Ed25519 keys made
 * for the run (never a real key), tokens signed with them, and a local JWKS
 * server on 127.0.0.1 the test can change, turn down or point elsewhere.
 */
import { base64urlEncode } from "../src/accounts/keys";
import { PERSON_AUDIENCE, PERSON_LIFETIME_SECONDS, SERVICE_AUDIENCE, SERVICE_LIFETIME_SECONDS } from "../src/accounts/token";

export interface TestKey {
  kid: string;
  privateKey: CryptoKey;
  /** The public key as the JWKS lists it. */
  jwk: Record<string, unknown>;
}

export async function makeKey(kid: string): Promise<TestKey> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const { kty, crv, x } = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { kid, privateKey: pair.privateKey, jwk: { kty, crv, x, kid, alg: "EdDSA" } };
}

const part = (value: unknown) => base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));

/** A compact JWT: `header` and `claims` as given (the test decides every field), signed with `key`. */
export async function signToken(key: TestKey, claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "EdDSA", kid: key.kid }): Promise<string> {
  const head = part(header);
  const body = part(claims);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key.privateKey, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${base64urlEncode(signature)}`;
}

const random = () => crypto.randomUUID();

/** A service token's claims as the contract writes them, at `now` (seconds). */
export function serviceClaims(origin: string, user: string, scope: string, now = Math.floor(Date.now() / 1000)): Record<string, unknown> {
  return { iss: origin, aud: SERVICE_AUDIENCE, sub: user, scope, jti: random(), iat: now, exp: now + SERVICE_LIFETIME_SECONDS };
}

/** A person's token's claims as the contract writes them, at `now` (seconds). */
export function personClaims(origin: string, user: string, sid: string, now = Math.floor(Date.now() / 1000)): Record<string, unknown> {
  return { iss: origin, aud: PERSON_AUDIENCE, sub: user, sid, jti: random(), iat: now, exp: now + PERSON_LIFETIME_SECONDS };
}

export interface JwksServer {
  origin: string;
  /** Requests for the JWKS so far. */
  hits: () => number;
  /** The keys it lists. */
  serve: (keys: TestKey[]) => void;
  /** Answer every request with this instead (a status, or a redirect to a URL). */
  fail: (answer: { status: number; location?: string } | null) => void;
  stop: () => void;
}

export function jwksServer(keys: TestKey[] = []): JwksServer {
  let listed = keys;
  let failing: { status: number; location?: string } | null = null;
  let hits = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname !== "/.well-known/jwks.json") return new Response("not found", { status: 404 });
      hits += 1;
      if (failing) return new Response(null, { status: failing.status, headers: failing.location ? { Location: failing.location } : {} });
      return Response.json({ keys: listed.map((key) => key.jwk) });
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    hits: () => hits,
    serve: (next) => void (listed = next),
    fail: (answer) => void (failing = answer),
    stop: () => void server.stop(true),
  };
}
