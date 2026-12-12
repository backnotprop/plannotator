/**
 * How far a linked machine's answer is read. A leaf module (no imports) so the pure merged reads
 * (inbox-decisions-merged.ts, inbox-artifacts-merged.ts) can use it without importing inbox-peer-link.ts, which
 * imports them. inbox-peer-link.ts re-exports both names.
 */

/**
 * The most a far read's answer may be, decoded (its list, or a window of whole messages, is far under it). A door may
 * send it compressed, so the bytes on the wire say nothing of its size: it is read no further than this.
 */
export const FAR_READ_MAX_BYTES = 16 * 1024 * 1024;

/** A far answer's body as text, reading no further than `maxBytes`: past that it cancels the stream and answers null. */
export async function readCapped(response: Response, maxBytes: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.length;
    if (size > maxBytes) {
      // Not awaited: a clone's cancel settles only once its twin is cancelled too.
      void reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
}
