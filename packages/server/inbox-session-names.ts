import { cleanInboxSessionLabel } from "./inbox-sessions";

const PEER_NAMES_MAX = 500;

/**
 * A peer's names are cleaned as a poll's label is: they reach this window as display text. A peer sends them oldest
 * first, its live sessions last, so the last ones are kept, in the order sent.
 */
export function inboxPeerSessionNames(value: unknown): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const kept: [string, string][] = [];
  for (const [session, name] of Object.entries(value as Record<string, unknown>).reverse()) {
    const clean = cleanInboxSessionLabel(name);
    if (!session || !clean) continue;
    kept.push([session, clean]);
    if (kept.length >= PEER_NAMES_MAX) break;
  }
  for (const [session, clean] of kept.reverse()) out[session] = clean;
  return out;
}
