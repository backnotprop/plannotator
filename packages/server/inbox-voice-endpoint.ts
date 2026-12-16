/**
 * Voice's own server (#3932): any OpenAI-compatible speech-to-text server the person names in Settings → Voice
 * (config.json `inboxVoice.serverUrl`; `apiUrl` from before is read the same), its base URL (`http://127.0.0.1:8000/v1`;
 * the full `…/audio/transcriptions` is taken too, and a bare `http://127.0.0.1:8000` means its `/v1`), and
 * `inboxVoice.apiModel` (config only).
 *
 * The rules, so audio and a key go only where the person said:
 *  - http or https to any host (plain http to another computer is the person's choice: Settings says it goes
 *    unencrypted). No user name or password, query or fragment. Anything else is refused, never replaced by OpenAI:
 *    voice is then not ready.
 *  - The own server's key is its own file, kept with the address it was pasted for, and goes only there. The OpenAI
 *    key and `OPENAI_API_KEY` go only to OpenAI (inbox-voice.ts).
 *  - A server on this computer or the private network is reached directly, never through a proxy from the environment
 *    (Bun sends plain http through HTTP_PROXY, loopback included); another host may use the person's proxy.
 *  - At most `VOICE_ANSWER_MAX_BYTES` of an answer is read; past that it is no transcript.
 */
export type VoiceAddressProblem = "unparsed" | "credentials" | "extra";
export type VoiceAddress = { ok: true; base: string; url: string } | { ok: false; problem: VoiceAddressProblem };
export type VoiceEndpoint = { kind: "none" } | { kind: "custom"; base: string; url: string } | { kind: "invalid" };

/** What is wrong with an address, in the few words Settings shows under the field. */
export const VOICE_ADDRESS_PROBLEM: Record<VoiceAddressProblem, string> = {
  unparsed: "That isn’t a web address.",
  credentials: "Leave out the user name and password. A key goes in Key.",
  extra: "Leave out the part after ? or #.",
};

const TRANSCRIPTIONS = "/audio/transcriptions";
const warned = new Set<string>();

export function onThisComputer(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
}

/** This computer, or an address only the local or private network reaches (RFC 1918, link-local, CGNAT, ULA, `.local`). */
export function onPrivateNetwork(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (onThisComputer(hostname) || host === "::1" || host.endsWith(".local") || host.endsWith(".localhost")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  return host.includes(":") && /^(f[cd]|fe[89ab])/.test(host);
}

/** The most of an answer read: a transcript is far smaller, and a bigger answer is never held in memory. */
export const VOICE_ANSWER_MAX_BYTES = 5 * 1024 * 1024;

/** The answer's body as text, or null past `max` bytes (the rest is never read) or when it breaks off. */
export async function readCappedText(response: Response, max = VOICE_ANSWER_MAX_BYTES): Promise<string | null> {
  try {
    if (Number(response.headers.get("content-length")) > max) {
      await response.body?.cancel();
      return null;
    }
    if (!response.body) return "";
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return new TextDecoder().decode(Buffer.concat(chunks));
  } catch {
    return null;
  }
}

export function checkVoiceAddress(raw: string): VoiceAddress {
  const text = raw.trim();
  const parsed = text.length <= 2048 && URL.canParse(text) ? new URL(text) : null;
  if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) return { ok: false, problem: "unparsed" };
  if (parsed.username || parsed.password) return { ok: false, problem: "credentials" };
  if (parsed.search || parsed.hash || text.includes("?") || text.includes("#")) return { ok: false, problem: "extra" };
  const path = parsed.pathname.replace(/\/+$/, "");
  // An address with no path is the server itself: OpenAI-compatible servers answer under /v1.
  const base = `${parsed.origin}${path.endsWith(TRANSCRIPTIONS) ? path.slice(0, -TRANSCRIPTIONS.length) : path || "/v1"}`;
  return { ok: true, base, url: `${base}${TRANSCRIPTIONS}` };
}

/** The saved address: none, the person's server, or one these rules refuse (stderr says why once, never the address itself). */
export function resolveVoiceEndpoint(raw: unknown): VoiceEndpoint {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) return { kind: "none" };
  const checked = checkVoiceAddress(typeof raw === "string" ? raw : "");
  if (checked.ok) return { kind: "custom", base: checked.base, url: checked.url };
  // Never the address itself: it may carry a key in its user info, path or query. Scheme, host and port at most.
  const parsed = typeof raw === "string" && URL.canParse(raw.trim()) ? new URL(raw.trim()) : null;
  const shown = parsed ? `${parsed.protocol}//${parsed.host}` : "";
  if (!warned.has(shown)) {
    warned.add(shown);
    process.stderr.write(`[plannotator] Warning: voice's server address${shown ? ` (${shown})` : ""} is not used: ${VOICE_ADDRESS_PROBLEM[checked.problem]} Fix it in Settings → Voice.\n`);
  }
  return { kind: "invalid" };
}

/** The model the own server is asked for: `inboxVoice.apiModel` when it is 1 to 200 visible characters, else `fallback`. */
export function resolveVoiceModel(raw: unknown, fallback: string): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  return /^[\x21-\x7e]{1,200}$/.test(text) ? text : fallback;
}
