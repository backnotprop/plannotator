/**
 * Web Push from this computer to a browser's push service (Apple, Google, Mozilla, Microsoft): one POST to the address
 * the browser gave (RFC 8030), its text encrypted for that browser alone (RFC 8291 over RFC 8188 `aes128gcm`), signed
 * with this computer's own key (RFC 8292). The service sees the address, the time, the size (always the same), the
 * topic and this computer's IP address; never the words.
 */
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type KeyObject } from "node:crypto";

export interface WebPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** This computer's P-256 signing key, as a private JWK. */
export type WebPushKey = { kty: "EC"; crv: "P-256"; x: string; y: string; d: string };

const PUSH_HOSTS = [".push.apple.com", ".googleapis.com", ".google.com", ".services.mozilla.com", ".notify.windows.com"];
const RECORD_SIZE = 4096;
/** Every text is padded to this, so its length says nothing of the words. */
export const WEB_PUSH_TEXT_BYTES = 3000;
const TOKEN_LIVES_S = 12 * 60 * 60;
/** Apple: a token is not to be made anew more than once an hour. */
const TOKEN_KEPT_S = 6 * 60 * 60;

const bytes = (text: string) => Buffer.from(text, "base64url");

export function newWebPushKey(): WebPushKey {
  const { x, y, d } = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ format: "jwk" });
  return { kty: "EC", crv: "P-256", x: x!, y: y!, d: d! };
}

/** What the page subscribes with (`applicationServerKey`). */
export function webPushPublicKey(key: WebPushKey): string {
  return Buffer.concat([Buffer.from([4]), bytes(key.x), bytes(key.y)]).toString("base64url");
}

/** A page's subscription, or null: only the browser makers' push services are ever posted to. */
export function parseWebPushSubscription(value: unknown): WebPushSubscription | null {
  const { endpoint, keys } = (value ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== "string" || endpoint.length > 2000 || typeof keys?.p256dh !== "string" || typeof keys.auth !== "string") return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password || !PUSH_HOSTS.some((host) => url.hostname.endsWith(host))) return null;
  const point = bytes(keys.p256dh);
  if (point.length !== 65 || point[0] !== 4 || bytes(keys.auth).length !== 16) return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/** RFC 8291's body. `salt` and `local` are given only by the test that replays the RFC's example. */
export function encryptWebPush(text: Buffer, { p256dh, auth }: WebPushSubscription["keys"], salt = randomBytes(16), local?: Buffer): Buffer {
  const ecdh = createECDH("prime256v1");
  if (local) ecdh.setPrivateKey(local);
  else ecdh.generateKeys();
  const mine = ecdh.getPublicKey();
  const theirs = bytes(p256dh);
  const secret = hkdfSync("sha256", ecdh.computeSecret(theirs), bytes(auth), Buffer.concat([Buffer.from("WebPush: info\0"), theirs, mine]), 32);
  const derive = (info: string, length: number) => Buffer.from(hkdfSync("sha256", Buffer.from(secret), salt, `Content-Encoding: ${info}\0`, length));
  const cipher = createCipheriv("aes-128-gcm", derive("aes128gcm", 16), derive("nonce", 12));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, size, Buffer.from([mine.length]), mine, cipher.update(text), cipher.final(), cipher.getAuthTag()]);
}

/** The text, RFC 8188's end mark and zeros up to the fixed size. */
export function padWebPushText(text: string): Buffer {
  const said = Buffer.from(text);
  if (said.length >= WEB_PUSH_TEXT_BYTES) throw new Error("web push text too long");
  return Buffer.concat([said, Buffer.from([2])], WEB_PUSH_TEXT_BYTES);
}

export function createWebPushSender(key: WebPushKey, options: { fetch?: typeof fetch; now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const publicKey = webPushPublicKey(key);
  let signer: KeyObject | null = null;
  const tokens = new Map<string, { at: number; token: string }>();
  const tokenFor = (audience: string): string => {
    const at = Math.floor(now() / 1000);
    const held = tokens.get(audience);
    if (held && at >= held.at && at - held.at < TOKEN_KEPT_S) return held.token;
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    // `sub` names the product, never the person.
    const head = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: audience, exp: at + TOKEN_LIVES_S, sub: "https://plannotator.ai" })}`;
    signer ??= createPrivateKey({ key, format: "jwk" });
    const token = `${head}.${sign("sha256", Buffer.from(head), { key: signer, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
    tokens.set(audience, { at, token });
    return token;
  };
  return {
    publicKey,
    /** The service's HTTP status. Throws when it could not be reached, or did not answer in 20 s. */
    async send(to: WebPushSubscription, text: string, topic: string, ttlSeconds: number): Promise<number> {
      const response = await (options.fetch ?? fetch)(to.endpoint, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
        headers: {
          Authorization: `vapid t=${tokenFor(new URL(to.endpoint).origin)}, k=${publicKey}`,
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: String(ttlSeconds),
          Topic: topic,
          Urgency: "high",
        },
        body: new Uint8Array(encryptWebPush(padWebPushText(text), to.keys)),
      });
      void response.body?.cancel().catch(() => {});
      return response.status;
    },
  };
}
