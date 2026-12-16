/**
 * A hosted origin's address, checked (the account sign-in's `PLANNOTATOR_ACCOUNT_URL` and the origins it keeps).
 * Only an origin: `https`, or `http` on this computer (a test server). A sign-in token rides on every call, so a
 * plain-http address anywhere else is never used.
 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** An origin that may be reached, or null: not a URL, not http(s), or plain http to another machine. */
export function normalizeSpacesUrl(input: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname))) return null;
  return `${parsed.protocol}//${parsed.host}`;
}
