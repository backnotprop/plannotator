/**
 * A stand-in for the account service in the relay's tests: Ed25519 keys made
 * for the run (never a real key), relay passes signed with them as
 * `POST /v1/relay-token` mints them, and a local JWKS server on 127.0.0.1 at
 * `/api/auth/jwks` the test can change or turn down.
 */
import { base64urlEncode } from "../src/accounts/keys";
import { PASS_AUDIENCE, PASS_LIFETIME_SECONDS } from "../src/accounts/pass";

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

/** A relay pass's claims exactly as the account service writes them, at `now` (seconds). */
export function passClaims(origin: string, sub: string, sid: string, now = Math.floor(Date.now() / 1000)): Record<string, unknown> {
  return { iss: origin, aud: PASS_AUDIENCE, sub, sid, jti: crypto.randomUUID(), iat: now, exp: now + PASS_LIFETIME_SECONDS };
}

export interface JwksServer {
  origin: string;
  /** Requests for the JWKS so far. */
  hits: () => number;
  /** The keys it lists. */
  serve: (keys: TestKey[]) => void;
  stop: () => void;
}

export function jwksServer(keys: TestKey[] = []): JwksServer {
  let listed = keys;
  let hits = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      if (new URL(req.url).pathname !== "/api/auth/jwks") return new Response("not found", { status: 404 });
      hits += 1;
      return Response.json({ keys: listed.map((key) => key.jwk) });
    },
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    hits: () => hits,
    serve: (next) => void (listed = next),
    stop: () => void server.stop(true),
  };
}
