/**
 * `text` kept to `keep` characters around a "…": a little more of its end, where checks differ (matrix, shard, OS).
 * Its own module: imported from pulls/PullDetails.tsx, the thread menu's Details pulled the PR details, and through them
 * the file viewer, into the window's first load.
 */
export function cutMiddle(text: string, keep: number): string {
  const chars = Array.from(text);
  if (keep >= chars.length) return text;
  const head = Math.ceil(keep * 0.4);
  return `${chars.slice(0, head).join('').trimEnd()}…${chars.slice(chars.length - (keep - head)).join('').trimStart()}`;
}
