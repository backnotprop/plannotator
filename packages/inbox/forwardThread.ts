/** The thread a message belongs to, for another machine's messages (learned from its thread reads: api.ts). */
export const threadOfMessage = new Map<string, string>();

/**
 * The thread a forwarded write is about, named to this Inbox in `X-Plannotator-Thread` (kept on the outbox entry, never
 * sent on), so a held answer shows even where that thread cannot open. `about`: the message a write on no thread
 * route is about (a picture's or a film's own comment row: heldRowComment.ts).
 */
export function threadHeader(path: string, about?: string): Record<string, string> {
  const match = /^\/api\/inbox\/m\/ibx_[^/]+\/(messages|threads)\/([^/?]+)/.exec(path);
  const id = match ? decodeURIComponent(match[2]!) : about;
  if (!id) return {};
  const thread = match?.[1] === 'threads' ? id : threadOfMessage.get(id);
  return thread ? { 'X-Plannotator-Thread': thread } : {};
}
