/**
 * What the agent reads above words that waited for hours (its session was not running, its computer was away): when
 * they were written, so it never takes an old message for news. 2026-12-25: two came 6 and 44 hours late and were
 * acted on as new.
 */
export const INBOX_LATE_MS = 2 * 60 * 60_000;

export function inboxLateLine(writtenAt: string, now: number): string | null {
  const at = Date.parse(writtenAt);
  if (!(now - at >= INBOX_LATE_MS)) return null;
  const hours = Math.floor((now - at) / 3_600_000);
  const ago = hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`;
  return `This was written ${ago} ago, at ${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC, and reaches you only now. Things may have changed since: check how they stand before you act on it.`;
}
