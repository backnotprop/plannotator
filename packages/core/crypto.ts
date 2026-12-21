/**
 * AES-256-GCM encryption for zero-knowledge paste storage.
 *
 * Uses Web Crypto API — works in browsers, Bun, and edge runtimes.
 * The key never leaves the client; it lives in the URL fragment.
 */

/**
 * Encrypt a compressed base64url string with a fresh AES-256-GCM key.
 *
 * Returns { ciphertext, key } where:
 * - ciphertext: base64url-encoded (12-byte IV prepended to GCM output)
 * - key: base64url-encoded 256-bit key for the URL fragment
 */
export async function encrypt(
  compressedData: string
): Promise<{ ciphertext: string; key: string }> {
  const cryptoKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt']
  );

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(compressedData);

  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    plaintext
  );

  // Prepend IV to ciphertext (IV || ciphertext+tag)
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(encrypted), iv.length);

  const rawKey = await crypto.subtle.exportKey('raw', cryptoKey);

  return {
    ciphertext: bytesToBase64url(combined),
    key: bytesToBase64url(new Uint8Array(rawKey)),
  };
}

/**
 * Decrypt a ciphertext string using a base64url-encoded AES-256-GCM key.
 *
 * Expects ciphertext format: base64url(IV || encrypted+tag)
 * Returns the original compressed base64url string.
 */
export async function decrypt(
  ciphertext: string,
  key: string
): Promise<string> {
  const combined = base64urlToBytes(ciphertext);
  const rawKey = base64urlToBytes(key);

  const iv = combined.slice(0, 12);
  const encrypted = combined.slice(12);

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    rawKey.buffer as ArrayBuffer,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    encrypted
  );

  return new TextDecoder().decode(decrypted);
}

/** The key `encryptWithKey` imported last: a phone's catch-up seals every line under one key. */
let lastSealKey: { key: string; cryptoKey: Promise<CryptoKey> } | null = null;

/**
 * The Inbox relay's envelope (adr/implementation/inbox-mobile.md, section 4):
 * the same byte layout as `encrypt`, `base64url(IV || ciphertext || tag)`
 * with a fresh 12-byte IV, under a key the caller holds (base64url, 32 bytes).
 * The plaintext is UTF-8 text, JSON in practice.
 */
export async function encryptWithKey(plaintext: string | Uint8Array, key: string): Promise<string> {
  if (lastSealKey?.key !== key) {
    lastSealKey = { key, cryptoKey: crypto.subtle.importKey('raw', base64urlToBytes(key).buffer as ArrayBuffer, { name: 'AES-GCM', length: 256 }, false, ['encrypt']) };
  }
  const cryptoKey = await lastSealKey.cryptoKey;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = typeof plaintext === 'string' ? new TextEncoder().encode(plaintext) : plaintext;
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, bytes as Uint8Array<ArrayBuffer>);
  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(encrypted), iv.length);
  return bytesToBase64url(combined);
}

/** Open an envelope from `encryptWithKey` (or `encrypt`): the same layout, so the same reader. Throws on a wrong key or a changed byte. */
export function decryptWithKey(envelope: string, key: string): Promise<string> {
  return decrypt(envelope, key);
}

const RELAY_KEY_INFO = 'plannotator-inbox relay key v1';
const RELAY_AUTH_INFO = 'plannotator-inbox relay auth v1';
const RELAY_UP_INFO = 'plannotator-inbox relay up v1';
const RELAY_COLLAPSE_INFO = 'plannotator-inbox relay collapse v1';

/**
 * The values a pairing secret gives one phone at the relay (section 4,
 * "Keys"), each HKDF-SHA256 over the secret with the device id as salt:
 * `key`, the AES-256-GCM key of every envelope the Inbox sends the phone
 * (down items and pushes); `upKey`, the key of every command the phone sends
 * up, so the relay cannot reflect one direction's envelope into the other;
 * `collapseKey`, the HMAC key of the push's collapse id (the Inbox's alone:
 * a MAC under the envelope key would reuse one key for two jobs); and `relaySecret`, the phone's bearer at the relay (which keeps only the
 * SHA-256 of that string). All base64url without padding.
 */
export async function deriveRelayKeys(pairingSecret: string, deviceId: string): Promise<{ key: string; upKey: string; collapseKey: string; relaySecret: string }> {
  const ikm = await crypto.subtle.importKey('raw', base64urlToBytes(pairingSecret).buffer as ArrayBuffer, 'HKDF', false, ['deriveBits']);
  const salt = new TextEncoder().encode(deviceId);
  const derive = async (info: string) =>
    bytesToBase64url(
      new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: new TextEncoder().encode(info) }, ikm, 256))
    );
  return { key: await derive(RELAY_KEY_INFO), upKey: await derive(RELAY_UP_INFO), collapseKey: await derive(RELAY_COLLAPSE_INFO), relaySecret: await derive(RELAY_AUTH_INFO) };
}

const RELAY_SIGNAL_INFO = 'plannotator-inbox relay signal v1';

export async function deriveRelaySignalToken(pairingSecret: string, deviceId: string): Promise<string> {
  const ikm = await crypto.subtle.importKey('raw', base64urlToBytes(pairingSecret).buffer as ArrayBuffer, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(deviceId), info: new TextEncoder().encode(RELAY_SIGNAL_INFO) }, ikm, 256);
  return bytesToBase64url(new Uint8Array(bits));
}

// --- Helpers ---

/** Bun and Node's Buffer where there is one (the Inbox server); a browser takes the loops below. */
const NodeBuffer = (globalThis as { Buffer?: { from(data: ArrayBufferLike | string, offsetOrEncoding?: number | string, length?: number): Uint8Array & { toString(encoding: string): string } } }).Buffer;

function bytesToBase64url(bytes: Uint8Array): string {
  if (NodeBuffer) return NodeBuffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url');
  // Loop to avoid RangeError on large payloads (same approach as compress.ts)
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

function base64urlToBytes(b64: string): Uint8Array {
  if (NodeBuffer) return new Uint8Array(NodeBuffer.from(b64, 'base64url'));
  const base64 = b64.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64);
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}
