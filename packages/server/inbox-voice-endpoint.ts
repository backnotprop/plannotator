/**
 * Voice's `api` engine through any OpenAI-compatible server (#3932): config.json `inboxVoice.apiUrl`, its base URL
 * (`http://127.0.0.1:8000/v1`; the full `…/audio/transcriptions` is taken too, and a bare `http://127.0.0.1:8000` means
 * its `/v1`), and `inboxVoice.apiModel`. Config only, no Settings control.
 *
 * The rules, so audio and a key go only where the person said:
 *  - https to any host; plain http only to this computer (`localhost`, 127.0.0.0/8, `[::1]`). No
 *    credentials, query or fragment. Anything else is refused, never replaced by OpenAI's address: voice is then not
 *    ready, and stderr says why once.
 *  - The key: a key pasted in Settings → Voice is kept with the address set when it was pasted, and goes only there.
 *    `OPENAI_API_KEY` goes only to OpenAI. So an OpenAI key never reaches a custom address, and a custom server's key
 *    never reaches OpenAI. A custom address with no key of its own is posted to with no key (a local server needs none).
 */
export type VoiceEndpoint = { kind: "openai" } | { kind: "custom"; base: string; url: string } | { kind: "invalid" };

const TRANSCRIPTIONS = "/audio/transcriptions";
/** What an address must be, in the words the warning and a refused key paste use. */
export const VOICE_ADDRESS_RULE = "it must be https, or http to this computer (localhost, 127.0.0.1, [::1]), with no credentials, query or fragment.";
const warned = new Set<string>();

export function onThisComputer(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
}

/** Where the `api` engine posts: OpenAI (unset), the person's server, or nowhere (an address these rules refuse). */
export function resolveVoiceEndpoint(raw: unknown): VoiceEndpoint {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return { kind: "openai" };
  const text = typeof raw === "string" ? raw.trim() : "";
  const parsed = text.length <= 2048 && URL.canParse(text) ? new URL(text) : null;
  const allowed =
    parsed &&
    !parsed.username &&
    !parsed.password &&
    !parsed.search &&
    !parsed.hash &&
    (parsed.protocol === "https:" || (parsed.protocol === "http:" && onThisComputer(parsed.hostname)));
  if (parsed && allowed) {
    const path = parsed.pathname.replace(/\/+$/, "");
    // An address with no path is the server itself: OpenAI-compatible servers answer under /v1.
    const base = `${parsed.origin}${path.endsWith(TRANSCRIPTIONS) ? path.slice(0, -TRANSCRIPTIONS.length) : path || "/v1"}`;
    return { kind: "custom", base, url: `${base}${TRANSCRIPTIONS}` };
  }
  // Never the address itself: it may carry a key in its user info, path or query. Scheme, host and port at most.
  const shown = parsed ? `${parsed.protocol}//${parsed.host}` : "";
  if (!warned.has(shown)) {
    warned.add(shown);
    process.stderr.write(`[plannotator] Warning: voice's inboxVoice.apiUrl${shown ? ` (${shown})` : ""} is not used: ${VOICE_ADDRESS_RULE} Voice through the API is off until it is fixed.\n`);
  }
  return { kind: "invalid" };
}

/** The model the `api` engine names: `inboxVoice.apiModel` when it is 1 to 200 visible characters, else `fallback`. */
export function resolveVoiceModel(raw: unknown, fallback: string): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  return /^[\x21-\x7e]{1,200}$/.test(text) ? text : fallback;
}
