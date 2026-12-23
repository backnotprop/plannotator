/**
 * A small request body, read with a hard cap: refused from its Content-Length
 * before any byte is read, and otherwise read through a reader that stops and
 * cancels as soon as the count passes the cap, so a body with no length (a
 * chunked one) is never held whole. For the usage counters' routes
 * (`/api/usage-count`, `/api/inbox/usage/count`, `/api/inbox/usage`).
 */
export async function readCappedText(req: Request, max: number): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (!(declared <= max)) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size).toString("utf-8");
}
