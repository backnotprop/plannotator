const NARROW_LINE = 45;
const NEAR_LINES = 14;

/** Whether a message's files, with their own count above them, stand close under its head in a narrow thread: a short text and nothing tall in it. */
export function filesNear(body: string): boolean {
  if (/^\s*(?::::|```|~~~|\||<)|!\[/m.test(body)) return false;
  const lines = body.trim().split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / NARROW_LINE)), 0);
  return lines <= NEAR_LINES;
}
