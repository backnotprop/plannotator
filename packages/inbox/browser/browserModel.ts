/** What the address field's words open: a full address as is, `localhost:3000` over http, a host over https. */
export function addressOf(typed: string): string | null {
  const words = typed.trim();
  if (!words || /\s/.test(words)) return null;
  if (/^https?:\/\//i.test(words)) return URL.canParse(words) ? words : null;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(words);
  const url = `${local ? 'http' : 'https'}://${words}`;
  if (!URL.canParse(url)) return null;
  return local || new URL(url).hostname.includes('.') ? url : null;
}

const PAD = 16;

/** The part of the page a note's picture shows: its element with a margin, kept inside the view; none when it is out of view. */
export function cropOf(rect: { x: number; y: number; w: number; h: number; vw: number; vh: number } | undefined) {
  if (!rect || rect.w <= 0 || rect.h <= 0) return undefined;
  const x = Math.max(0, Math.floor(rect.x - PAD));
  const y = Math.max(0, Math.floor(rect.y - PAD));
  const width = Math.min(rect.vw, Math.ceil(rect.x + rect.w + PAD)) - x;
  const height = Math.min(rect.vh, Math.ceil(rect.y + rect.h + PAD)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

// The page each thread's browser was last on, for this window: reopening the browser goes back to it.
const kept = new Map<string, string>();
const KEPT_MAX = 50;

export const lastAddress = (threadId: string): string | undefined => kept.get(threadId);

export function keepAddress(threadId: string, url: string) {
  kept.delete(threadId);
  kept.set(threadId, url);
  if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value!);
}
