/** The server sends a reaction this long after it was made (INBOX_SET_ASIDE_DELAY_MS, packages/server/inbox.ts), whatever this window does. */
const SENT_AFTER_MS = 10_000;
/** For the Undo's own way to the server. */
const ON_ITS_WAY_MS = 500;

const ends = new Map<string, number>();

/**
 * When the Undo of a reaction made now stops working. Asked before the write goes, so it is never later than the
 * server's own end. Another emoji inside the window (`changes`) is sent when the first one would have been.
 */
export function ackUndoEnds(messageId: string, changes: boolean, now = Date.now()): number {
  for (const [id, end] of ends) if (end <= now) ends.delete(id);
  const end = (changes ? ends.get(messageId) : undefined) ?? now + SENT_AFTER_MS - ON_ITS_WAY_MS;
  ends.set(messageId, end);
  return end;
}
